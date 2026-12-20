"""The website: the HTTP API (FastAPI) and the built React pages.
DECISIONS.md 2026-11-27 and 2026-12-20.

    python -m fledge.web        # http://localhost:8000/docs lists every endpoint

Endpoints are plain `def` functions: FastAPI runs them in a pool of threads, so
the synchronous database code in auth.py works unchanged. Each request opens
its own short transaction (`with engine.begin()`), commits it, and only then
builds the response.

Protection against other websites (CSRF):
  - the session cookie is SameSite=Lax, so browsers don't attach it to POSTs
    that another site starts;
  - every request that changes something must carry an Origin header equal to
    PUBLIC_BASE_URL (browsers set Origin themselves; page scripts can't fake it);
  - bodies are JSON, which a plain HTML form on another site can't send.
The one exception is the one-click unsubscribe POST that mail providers send
(RFC 8058): it has no cookie and no Origin, and the token in its URL is what
authorizes it.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict
from sqlalchemy import Engine, create_engine

from fledge import auth, config
from fledge.alerts import unsubscribe_page_url
from fledge.mailer import Mailer, mailer_from_settings, sender_address
from fledge.subscribers import SubscriberError

log = logging.getLogger("fledge.web")

SESSION_COOKIE = "fledge_session"
AGE_BLOCK_COOKIE = "fledge_age_block"
AGE_BLOCK_LIFETIME = timedelta(days=365)

LINK_SENT = "If this address is invited, a sign-in link is on its way. It expires in 15 minutes."
TOO_YOUNG = "Sorry, you need to be 13 or older to use Fledge."


@dataclass
class Settings:
    engine: Engine
    mailer: Mailer
    sender: str  # the From address
    base_url: str  # PUBLIC_BASE_URL, no trailing slash
    clock: Callable[[], datetime]
    hash_ip: auth.IpHasher

    @property
    def origin(self) -> str:
        parts = urlsplit(self.base_url)
        return f"{parts.scheme}://{parts.netloc}"


# --- Request and response bodies ------------------------------------------------


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")  # unknown fields are an error, not ignored


class LinkRequest(Body):
    email: str


class SignInRequest(Body):
    token: str


class AgeAnswer(Body):
    birth_year: int


class SettingsPatch(Body):
    alerts_on: bool | None = None
    all_companies: bool | None = None
    companies: list[str] | None = None
    hide_advanced_degrees: bool | None = None
    include_unclear_location: bool | None = None


class Message(BaseModel):
    message: str


class SignedIn(BaseModel):
    age_ok: bool


class Me(BaseModel):
    email: str
    age_ok: bool
    alerts_on: bool
    all_companies: bool
    companies: list[str]
    hide_advanced_degrees: bool
    include_unclear_location: bool


class Company(BaseModel):
    token: str
    name: str


class AlertsState(BaseModel):
    alerts_on: bool


# --- Dependencies (run before an endpoint; can reject the request) ---------------


def settings(request: Request) -> Settings:
    result: Settings = request.app.state.fledge
    return result


Cfg = Annotated[Settings, Depends(settings)]


def same_origin(request: Request, cfg: Cfg) -> None:
    if request.headers.get("origin") != cfg.origin:
        raise HTTPException(403, "Request refused: it didn't come from the Fledge website.")


def current_session(request: Request, cfg: Cfg) -> auth.Session:
    token = request.cookies.get(SESSION_COOKIE)
    session = None
    if token:
        with cfg.engine.begin() as conn:
            session = auth.session_for(conn, token, cfg.clock())
    if session is None:
        raise HTTPException(401, "Not signed in.")
    return session


SignedInSession = Annotated[auth.Session, Depends(current_session)]


def age_checked(session: SignedInSession) -> auth.Session:
    if not session.age_ok:
        raise HTTPException(403, "age_check_required")
    return session


AgeCheckedSession = Annotated[auth.Session, Depends(age_checked)]
SameOrigin = [Depends(same_origin)]


# --- Cookies --------------------------------------------------------------------


def _set_cookie(response: Response, name: str, value: str, lifetime: timedelta) -> None:
    # HttpOnly: page scripts can't read it. Secure: only sent over HTTPS
    # (browsers make an exception for http://localhost). SameSite=Lax: not sent
    # on cross-site POSTs.
    response.set_cookie(
        name,
        value,
        max_age=int(lifetime.total_seconds()),
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/", secure=True, httponly=True, samesite="lax")


# --- Endpoints ------------------------------------------------------------------

router = APIRouter(prefix="/api")


@router.post("/auth/request-link", status_code=202, dependencies=SameOrigin)
def request_link(
    body: LinkRequest, request: Request, background: BackgroundTasks, cfg: Cfg
) -> Message:
    # Behind a proxy (Caddy) this must be the visitor's IP, not the proxy's:
    # uvicorn fills it from X-Forwarded-For only for trusted proxy addresses.
    ip = request.client.host if request.client else "unknown"
    try:
        with cfg.engine.begin() as conn:
            link = auth.request_link(
                conn,
                body.email,
                cfg.hash_ip(ip),
                cfg.clock(),
                age_blocked=AGE_BLOCK_COOKIE in request.cookies,
            )
    except SubscriberError:
        raise HTTPException(422, "That doesn't look like an email address.") from None
    except auth.TooManyRequests:
        raise HTTPException(429, "Too many requests. Please try again in an hour.") from None
    if link is not None:
        # Sent after the response goes out, so invited and uninvited addresses
        # get an equally fast answer (a slow one would give invites away).
        background.add_task(_send_signin_email, cfg, link)
    return Message(message=LINK_SENT)


def _send_signin_email(cfg: Settings, link: auth.LinkToSend) -> None:
    try:
        cfg.mailer.send(auth.signin_message(link, cfg.sender, cfg.base_url))
    except Exception as exc:
        # Only the type: smtplib error texts can contain the email address.
        log.error(
            "sign-in email to subscriber %s failed: %s", link.subscriber_id, type(exc).__name__
        )


@router.post("/auth/sign-in", dependencies=SameOrigin)
def sign_in(body: SignInRequest, response: Response, cfg: Cfg) -> SignedIn:
    now = cfg.clock()
    try:
        with cfg.engine.begin() as conn:
            token = auth.sign_in(conn, body.token, now)
            session = auth.session_for(conn, token, now)
    except auth.InvalidLink:
        raise HTTPException(
            400, "This sign-in link is invalid, already used, or expired. Request a new one."
        ) from None
    assert session is not None
    _set_cookie(response, SESSION_COOKIE, token, auth.SESSION_LIFETIME)
    return SignedIn(age_ok=session.age_ok)


@router.post("/auth/age", dependencies=SameOrigin, responses={403: {"model": Message}})
def answer_age(body: AgeAnswer, session: SignedInSession, cfg: Cfg) -> Response:
    now = cfg.clock()
    if not 1900 <= body.birth_year <= now.year:
        raise HTTPException(422, "Choose a birth year from the list.")
    with cfg.engine.begin() as conn:
        allowed = session.age_ok or auth.answer_age(
            conn, session.subscriber_id, body.birth_year, now
        )
        account = auth.load_account(conn, session.subscriber_id) if allowed else None
    if account is None:
        response = JSONResponse({"detail": TOO_YOUNG}, status_code=403)
        _clear_session_cookie(response)
        # Stops this browser from immediately retrying with another year.
        _set_cookie(response, AGE_BLOCK_COOKIE, "1", AGE_BLOCK_LIFETIME)
        return response
    return JSONResponse(_me(account).model_dump())


@router.post("/auth/sign-out", status_code=204, dependencies=SameOrigin)
def sign_out(request: Request, cfg: Cfg) -> Response:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        with cfg.engine.begin() as conn:
            auth.sign_out(conn, token)
    response = Response(status_code=204)
    _clear_session_cookie(response)
    return response


@router.get("/me")
def me(session: SignedInSession, cfg: Cfg) -> Me:
    with cfg.engine.begin() as conn:
        return _me(auth.load_account(conn, session.subscriber_id))


@router.patch("/me/settings", dependencies=SameOrigin)
def update_settings(body: SettingsPatch, session: AgeCheckedSession, cfg: Cfg) -> Me:
    change = auth.SettingsChange(
        alerts_on=body.alerts_on,
        all_companies=body.all_companies,
        companies=None if body.companies is None else tuple(body.companies),
        hide_advanced_degrees=body.hide_advanced_degrees,
        include_unclear_location=body.include_unclear_location,
    )
    try:
        with cfg.engine.begin() as conn:
            auth.update_settings(conn, session.subscriber_id, change)
            account = auth.load_account(conn, session.subscriber_id)
    except SubscriberError as exc:
        raise HTTPException(422, str(exc)) from None
    return _me(account)


@router.delete("/me", status_code=204, dependencies=SameOrigin)
def delete_me(session: SignedInSession, cfg: Cfg) -> Response:
    with cfg.engine.begin() as conn:
        auth.delete_account(conn, session.subscriber_id)
    response = Response(status_code=204)
    _clear_session_cookie(response)
    return response


@router.get("/companies")
def companies(cfg: Cfg) -> list[Company]:
    with cfg.engine.begin() as conn:
        return [Company(token=c.token, name=c.name) for c in auth.list_companies(conn)]


# No Origin check: mail providers send this POST from their own servers.
@router.post("/unsubscribe/{token}")
def unsubscribe(token: str, cfg: Cfg) -> AlertsState:
    return _set_alerts_by_token(cfg, token, on=False)


# Some mail apps open the List-Unsubscribe link as a page instead of POSTing to
# it. Show the page with the button; opening a link alone never changes anything.
@router.get("/unsubscribe/{token}")
def open_unsubscribe_page(token: str, cfg: Cfg) -> RedirectResponse:
    # quote: the token comes from the address, so don't let it add its own URL parts.
    page = unsubscribe_page_url(cfg.base_url, quote(token, safe=""))
    return RedirectResponse(page, status_code=303)


@router.post("/unsubscribe/{token}/undo", dependencies=SameOrigin)
def undo_unsubscribe(token: str, cfg: Cfg) -> AlertsState:
    return _set_alerts_by_token(cfg, token, on=True)


def _set_alerts_by_token(cfg: Settings, token: str, on: bool) -> AlertsState:
    with cfg.engine.begin() as conn:
        found = auth.set_alerts_by_unsubscribe_token(conn, token, on)
    if not found:
        raise HTTPException(404, "This unsubscribe link isn't valid.")
    return AlertsState(alerts_on=on)


def _me(account: auth.Account) -> Me:
    return Me(
        email=account.email,
        age_ok=account.age_ok,
        alerts_on=account.alerts_on,
        all_companies=account.all_companies,
        companies=list(account.companies),
        hide_advanced_degrees=account.hide_advanced_degrees,
        include_unclear_location=account.include_unclear_location,
    )


# --- The pages --------------------------------------------------------------------

# Where `npm run build` puts the React app.
BUILT_PAGES = Path(__file__).resolve().parents[2] / "frontend" / "dist"

# Must match the switch in frontend/src/App.tsx.
PAGE_PATHS = {"", "sign-in", "welcome", "settings", "unsubscribe"}

PAGE_HEADERS = {
    # The browser runs only scripts, styles and fonts from our own site, and
    # other sites can't show our pages in a frame (to trick people into clicking).
    "Content-Security-Policy": (
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
        "img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; "
        "frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    # Ask for a fresh copy each time: after a deploy it names new asset files.
    "Cache-Control": "no-cache",
}


def add_pages(app: FastAPI, built: Path) -> None:
    """Serve the React app. Every page is the same index.html; the script in it
    looks at the address and draws the right screen."""
    app.mount("/assets", StaticFiles(directory=built / "assets"))

    @app.get("/favicon.svg", include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(built / "favicon.svg")

    # Added last, so it only gets addresses nothing else claimed.
    @app.get("/{path:path}", include_in_schema=False)
    def page(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "Not Found")
        status = 200 if path in PAGE_PATHS else 404  # the script shows "doesn't exist"
        return FileResponse(built / "index.html", status_code=status, headers=PAGE_HEADERS)


# --- The app ----------------------------------------------------------------------


def create_app(
    engine: Engine,
    mailer: Mailer,
    sender: str,
    base_url: str,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    hash_ip: auth.IpHasher | None = None,
    pages: Path | None = None,
) -> FastAPI:
    app = FastAPI(title="Fledge API", version="0.1.0")
    app.state.fledge = Settings(
        engine, mailer, sender, base_url.rstrip("/"), clock, hash_ip or auth.IpHasher()
    )
    app.include_router(router)
    if pages is not None:
        add_pages(app, pages)
    return app


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO)
    pages = BUILT_PAGES if (BUILT_PAGES / "index.html").is_file() else None
    if pages is None:
        log.warning("serving the API only: no built pages (run `npm run build` in frontend/)")
    app = create_app(
        create_engine(config.database_url()),
        mailer_from_settings(),
        sender_address(),
        config.public_base_url(),
        pages=pages,
    )
    # 127.0.0.1 only: reachable from this computer, not the network.
    uvicorn.run(app, host="127.0.0.1", port=8000)


if __name__ == "__main__":
    main()
