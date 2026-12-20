"""The HTTP API, through FastAPI's TestClient: real Postgres, a fake clock, and a
fake mailer that keeps sent emails in a list (test_mailpit.py covers real SMTP).

The client talks to https://fledge.test and sends a matching Origin header, like
a browser on the Fledge website would.
"""

import logging
import random
import re
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select

from fledge import auth, db
from fledge.companies import Company, sync_companies
from fledge.subscribers import SubscriberInput, add_subscriber, invite
from fledge.web import AGE_BLOCK_COOKIE, LINK_SENT, SESSION_COOKIE, create_app

T0 = datetime(2026, 11, 27, 12, 0, tzinfo=UTC)
MIN = timedelta(minutes=1)
SITE = "https://fledge.test"
ADULT_YEAR = 2000


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now


class FakeMailer:
    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []
        self.error: Exception | None = None

    def send(self, message: EmailMessage) -> None:
        if self.error:
            raise self.error
        self.sent.append(message)


class Site:
    def __init__(self, engine: Engine) -> None:
        self.engine = engine
        self.clock = Clock()
        self.mailer = FakeMailer()
        app = create_app(engine, self.mailer, "alerts@fledge.test", SITE, clock=self.clock)
        self.client = TestClient(app, base_url=SITE, headers={"Origin": SITE})
        with engine.begin() as conn:
            sync_companies(
                conn,
                [
                    Company("Stripe", "greenhouse", "stripe", True),
                    Company("Figma", "greenhouse", "figma", False),
                ],
                T0,
                random.Random(0),
            )

    def invite(self, email: str = "kid@example.com") -> None:
        with self.engine.begin() as conn:
            invite(conn, email)

    def request_link(self, email: str = "kid@example.com", **kw: Any) -> Any:
        return self.client.post("/api/auth/request-link", json={"email": email}, **kw)

    def last_link_token(self) -> str:
        body = self.mailer.sent[-1].get_body(("plain",))
        assert body is not None
        match = re.search(r"https://fledge\.test/sign-in#token=([\w-]+)", body.get_content())
        assert match, "no sign-in link in the email"
        return match.group(1)

    def sign_in(self, token: str) -> Any:
        return self.client.post("/api/auth/sign-in", json={"token": token})

    def signed_in(
        self, email: str = "kid@example.com", birth_year: int | None = ADULT_YEAR
    ) -> None:
        """Invite, request a link, use it, and (by default) pass the age question."""
        self.invite(email)
        assert self.request_link(email).status_code == 202
        assert self.sign_in(self.last_link_token()).status_code == 200
        if birth_year is not None:
            assert self.answer_age(birth_year).status_code == 200

    def answer_age(self, year: int) -> Any:
        return self.client.post("/api/auth/age", json={"birth_year": year})

    def count(self, table: Any) -> int:
        with self.engine.connect() as conn:
            return int(conn.scalar(select(func.count()).select_from(table)) or 0)

    def subscriber(self, email: str = "kid@example.com") -> Any:
        s = db.subscribers
        with self.engine.connect() as conn:
            return conn.execute(select(s).where(s.c.email == email)).first()


@pytest.fixture
def site(engine: Engine) -> Site:
    return Site(engine)


# --- The happy path ---------------------------------------------------------------


def test_invite_sign_in_age_check_and_settings(site: Site) -> None:
    site.invite()
    assert site.subscriber().alerts_on is False  # invited: no alerts before the age check

    reply = site.request_link()
    assert (reply.status_code, reply.json()) == (202, {"message": LINK_SENT})
    [email] = site.mailer.sent
    assert email["To"] == "kid@example.com"
    assert email["Subject"] == "Your Fledge sign-in link"

    signed_in = site.sign_in(site.last_link_token())
    assert (signed_in.status_code, signed_in.json()) == (200, {"age_ok": False})
    cookie = signed_in.headers["set-cookie"]
    for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=2592000"):
        assert flag in cookie

    me = site.client.get("/api/me").json()
    assert (me["age_ok"], me["alerts_on"]) == (False, False)

    after_age = site.answer_age(ADULT_YEAR)
    assert after_age.status_code == 200
    assert (after_age.json()["age_ok"], after_age.json()["alerts_on"]) == (True, True)

    changed = site.client.patch(
        "/api/me/settings",
        json={"all_companies": False, "companies": ["stripe"], "hide_advanced_degrees": False},
    )
    assert changed.status_code == 200
    assert changed.json() == {
        "email": "kid@example.com",
        "age_ok": True,
        "alerts_on": True,
        "all_companies": False,
        "companies": ["stripe"],
        "hide_advanced_degrees": False,
        "include_unclear_location": True,
    }


def test_tokens_are_stored_only_as_hashes(site: Site) -> None:
    site.signed_in()
    token = site.client.cookies[SESSION_COOKIE]
    with site.engine.connect() as conn:
        stored = conn.scalars(select(db.sessions.c.token_hash)).one()
    assert stored == auth.hash_token(token) and token.encode() not in stored


def test_companies_list(site: Site) -> None:
    assert site.client.get("/api/companies").json() == [
        {"token": "figma", "name": "Figma"},
        {"token": "stripe", "name": "Stripe"},
    ]


# --- Requesting a link --------------------------------------------------------------


def test_uninvited_address_gets_the_same_answer_and_no_email(site: Site) -> None:
    site.invite("kid@example.com")
    invited, uninvited = site.request_link("kid@example.com"), site.request_link("who@example.com")
    assert invited.status_code == uninvited.status_code == 202
    assert invited.json() == uninvited.json()
    assert [m["To"] for m in site.mailer.sent] == ["kid@example.com"]


def test_address_is_normalized_and_malformed_ones_are_rejected(site: Site) -> None:
    site.invite("kid@example.com")
    assert site.request_link("  Kid@Example.COM ").status_code == 202
    assert len(site.mailer.sent) == 1
    assert site.request_link("not an email").status_code == 422


def test_three_links_per_address_per_hour(site: Site) -> None:
    site.invite()
    for _ in range(4):
        assert site.request_link().status_code == 202  # the reply never changes...
    assert len(site.mailer.sent) == 3  # ...but the 4th sends nothing
    site.clock.now += 61 * MIN
    site.request_link()
    assert len(site.mailer.sent) == 4


def test_ten_requests_per_ip_per_hour(site: Site) -> None:
    for i in range(10):
        assert site.request_link(f"person{i}@example.com").status_code == 202
    assert site.request_link("one-more@example.com").status_code == 429
    site.clock.now += 61 * MIN
    assert site.request_link("one-more@example.com").status_code == 202


def test_daily_cap_on_sign_in_emails(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "SIGNIN_EMAILS_PER_DAY", 2)
    for name in ("a", "b", "c"):
        site.invite(f"{name}@example.com")
        site.request_link(f"{name}@example.com")
    assert [m["To"] for m in site.mailer.sent] == ["a@example.com", "b@example.com"]


def test_rate_limit_rows_keep_no_raw_ip_and_expire_after_a_day(site: Site) -> None:
    site.request_link("who@example.com")
    with site.engine.connect() as conn:
        [ip_hash] = conn.scalars(select(db.signin_requests.c.ip_hash)).all()
    assert b"testclient" not in ip_hash  # TestClient's fake client address
    site.clock.now += timedelta(days=1, minutes=1)
    site.request_link("who@example.com")  # each request cleans up old rows
    assert site.count(db.signin_requests) == 1


def test_failed_sign_in_email_still_gets_the_normal_answer(
    site: Site, caplog: pytest.LogCaptureFixture
) -> None:
    site.invite()
    site.mailer.error = OSError("550 kid@example.com: mailbox unavailable")
    with caplog.at_level(logging.ERROR, logger="fledge.web"):
        reply = site.request_link()
    assert (reply.status_code, reply.json()) == (202, {"message": LINK_SENT})
    assert "sign-in email to subscriber" in caplog.text
    assert "kid@example.com" not in caplog.text  # no addresses in logs


# --- Using a link -----------------------------------------------------------------


def test_a_link_works_once(site: Site) -> None:
    site.invite()
    site.request_link()
    token = site.last_link_token()
    assert site.sign_in(token).status_code == 200
    assert site.sign_in(token).status_code == 400


def test_a_link_expires_after_15_minutes(site: Site) -> None:
    site.invite()
    site.request_link()
    site.clock.now += 15 * MIN + timedelta(seconds=1)
    assert site.sign_in(site.last_link_token()).status_code == 400


def test_made_up_links_are_rejected(site: Site) -> None:
    assert site.sign_in(auth.new_token()).status_code == 400
    assert SESSION_COOKIE not in site.client.cookies


# --- Sessions -----------------------------------------------------------------------


def test_signed_out_requests_are_refused(site: Site) -> None:
    assert site.client.get("/api/me").status_code == 401
    site.client.cookies.set(SESSION_COOKIE, "made-up", domain="fledge.test")
    assert site.client.get("/api/me").status_code == 401


def test_sessions_expire_after_30_days(site: Site) -> None:
    site.signed_in()
    site.clock.now += timedelta(days=30, seconds=1)
    assert site.client.get("/api/me").status_code == 401


def test_sign_out_ends_the_session_on_the_server(site: Site) -> None:
    site.signed_in()
    token = site.client.cookies[SESSION_COOKIE]
    assert site.client.post("/api/auth/sign-out").status_code == 204
    assert SESSION_COOKIE not in site.client.cookies
    site.client.cookies.set(SESSION_COOKIE, token, domain="fledge.test")  # a stolen copy
    assert site.client.get("/api/me").status_code == 401


# --- Other websites (CSRF) ----------------------------------------------------------


@pytest.mark.parametrize("origin", [None, "https://evil.example", "http://fledge.test"])
def test_changes_from_other_origins_are_refused(site: Site, origin: str | None) -> None:
    site.signed_in()
    headers = {"Origin": origin} if origin else {}
    if origin is None:
        site.client.headers.pop("Origin")
    reply = site.client.patch("/api/me/settings", json={"alerts_on": False}, headers=headers)
    assert reply.status_code == 403
    assert site.subscriber().alerts_on is True


def test_bodies_must_be_json(site: Site) -> None:
    site.signed_in()
    reply = site.client.patch(
        "/api/me/settings",
        content='{"alerts_on": false}',
        headers={"Content-Type": "text/plain"},  # what a form on another site can send
    )
    assert reply.status_code == 422
    assert site.subscriber().alerts_on is True


# --- Age gate -----------------------------------------------------------------------


def test_under_13_deletes_the_account_and_blocks_retrying(site: Site) -> None:
    site.signed_in(birth_year=None)
    reply = site.answer_age(T0.year - 13)  # might still be 12: treated as too young
    assert reply.status_code == 403
    assert "13 or older" in reply.json()["detail"]
    assert site.subscriber() is None
    assert site.count(db.sessions) == site.count(db.login_tokens) == 0
    assert SESSION_COOKIE not in site.client.cookies
    assert AGE_BLOCK_COOKIE in site.client.cookies

    site.invite()  # even if invited again, this browser gets no link
    site.request_link()
    assert len(site.mailer.sent) == 1  # only the first one


def test_14th_birthday_year_passes(site: Site) -> None:
    site.signed_in(birth_year=None)
    assert site.answer_age(T0.year - 14).status_code == 200


def test_settings_need_the_age_question_first(site: Site) -> None:
    site.signed_in(birth_year=None)
    reply = site.client.patch("/api/me/settings", json={"alerts_on": True})
    assert (reply.status_code, reply.json()["detail"]) == (403, "age_check_required")


@pytest.mark.parametrize("year", [1899, T0.year + 1])
def test_impossible_birth_years_are_rejected(site: Site, year: int) -> None:
    site.signed_in(birth_year=None)
    assert site.answer_age(year).status_code == 422
    assert site.subscriber() is not None


def test_answering_again_does_not_turn_alerts_back_on(site: Site) -> None:
    site.signed_in()
    site.client.patch("/api/me/settings", json={"alerts_on": False})
    assert site.answer_age(ADULT_YEAR).json()["alerts_on"] is False
    assert site.answer_age(T0.year).status_code == 200  # already checked: ignored
    assert site.subscriber() is not None


def test_existing_subscribers_keep_alerts_until_they_sign_in(site: Site) -> None:
    with site.engine.begin() as conn:
        add_subscriber(conn, SubscriberInput("old@example.com"))
    assert (
        site.subscriber("old@example.com").alerts_on,
        site.subscriber("old@example.com").age_ok,
    ) == (True, False)
    site.request_link("old@example.com")
    assert site.sign_in(site.last_link_token()).json() == {"age_ok": False}


# --- Settings -----------------------------------------------------------------------


def test_unknown_company_changes_nothing(site: Site) -> None:
    site.signed_in()
    reply = site.client.patch(
        "/api/me/settings", json={"all_companies": False, "companies": ["stripe", "nope"]}
    )
    assert reply.status_code == 422 and "nope" in reply.json()["detail"]
    me = site.client.get("/api/me").json()
    assert (me["all_companies"], me["companies"]) == (True, [])


def test_choosing_no_companies_is_refused(site: Site) -> None:
    site.signed_in()
    reply = site.client.patch("/api/me/settings", json={"all_companies": False})
    assert reply.status_code == 422
    assert site.client.get("/api/me").json()["all_companies"] is True


def test_unknown_settings_fields_are_refused(site: Site) -> None:
    site.signed_in()
    assert site.client.patch("/api/me/settings", json={"age_ok": True}).status_code == 422


# --- Alerts off, unsubscribe, delete ------------------------------------------------


def queue_one_alert(site: Site) -> None:
    """Puts one pending alert in the outbox for every subscriber with alerts on."""
    with site.engine.begin() as conn:
        board_id = conn.scalar(select(db.boards.c.id).where(db.boards.c.token == "stripe"))
        assert board_id is not None
        posting_id = conn.scalar(
            db.postings.insert()
            .values(
                board_id=board_id,
                external_id="1",
                title="Software Engineer Intern",
                location="New York, NY",
                url="https://example.com/1",
                first_seen_at=T0,
                status="open",
            )
            .returning(db.postings.c.id)
        )
        for subscriber_id in conn.scalars(
            select(db.subscribers.c.id).where(db.subscribers.c.alerts_on)
        ):
            conn.execute(
                db.outbox.insert().values(
                    subscriber_id=subscriber_id,
                    posting_id=posting_id,
                    created_at=T0,
                    status="pending",
                    next_attempt_at=T0,
                )
            )


def test_one_click_unsubscribe_from_a_mail_provider(site: Site) -> None:
    site.signed_in()
    queue_one_alert(site)
    token = site.subscriber().unsubscribe_token
    site.client.headers.pop("Origin")  # Gmail's servers send no Origin and no cookie
    site.client.cookies.clear()
    url = f"/api/unsubscribe/{token}"
    form_type = {"Content-Type": "application/x-www-form-urlencoded"}
    for _ in range(2):  # pressing it twice is fine
        reply = site.client.post(url, content="List-Unsubscribe=One-Click", headers=form_type)
        assert (reply.status_code, reply.json()) == (200, {"alerts_on": False})
    assert site.subscriber().alerts_on is False
    assert site.count(db.outbox) == 0  # queued alerts dropped too


def test_unsubscribe_undo_and_unknown_tokens(site: Site) -> None:
    site.signed_in()
    token = site.subscriber().unsubscribe_token
    site.client.post(f"/api/unsubscribe/{token}")
    assert site.client.post(f"/api/unsubscribe/{token}/undo").json() == {"alerts_on": True}
    assert site.subscriber().alerts_on is True
    assert site.client.post("/api/unsubscribe/not-a-token").status_code == 404
    evil = site.client.post(
        f"/api/unsubscribe/{token}/undo", headers={"Origin": "https://evil.example"}
    )
    assert evil.status_code == 403


def test_turning_alerts_off_drops_queued_alerts(site: Site) -> None:
    # (That no *new* alerts are queued is tested in test_alerts.py.)
    site.signed_in()
    queue_one_alert(site)
    site.client.patch("/api/me/settings", json={"alerts_on": False})
    assert site.count(db.outbox) == 0


def test_delete_account_removes_everything(site: Site) -> None:
    site.signed_in()
    site.client.patch("/api/me/settings", json={"all_companies": False, "companies": ["stripe"]})
    queue_one_alert(site)
    assert site.client.delete("/api/me").status_code == 204
    assert SESSION_COOKIE not in site.client.cookies
    for table in (
        db.subscribers,
        db.sessions,
        db.login_tokens,
        db.subscriber_boards,
        db.outbox,
        db.signin_requests,
    ):
        assert site.count(table) == 0, table.name
    assert site.client.get("/api/me").status_code == 401


def test_opening_the_one_click_link_shows_the_page_and_changes_nothing(site: Site) -> None:
    site.signed_in()
    token = site.subscriber().unsubscribe_token
    reply = site.client.get(f"/api/unsubscribe/{token}", follow_redirects=False)
    assert reply.status_code == 303
    assert reply.headers["location"] == f"{SITE}/unsubscribe#token={token}"
    assert site.subscriber().alerts_on is True

    odd = site.client.get("/api/unsubscribe/a%26b%23c", follow_redirects=False)
    assert odd.headers["location"] == f"{SITE}/unsubscribe#token=a%26b%23c"


# --- The built pages ----------------------------------------------------------------


@pytest.fixture
def pages(engine: Engine, tmp_path: Path) -> TestClient:
    """The app serving a stand-in for frontend/dist, next to a file it must not serve."""
    (tmp_path / "secret.txt").write_text("secret")
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<title>Fledge</title>")
    (dist / "favicon.svg").write_text("<svg/>")
    (dist / "assets" / "index-abc.js").write_text("run()")
    app = create_app(engine, FakeMailer(), "alerts@fledge.test", SITE, pages=dist)
    return TestClient(app, base_url=SITE)


@pytest.mark.parametrize("path", ["/", "/sign-in", "/welcome", "/settings", "/unsubscribe"])
def test_every_page_is_the_app_with_security_headers(pages: TestClient, path: str) -> None:
    reply = pages.get(path)
    assert (reply.status_code, reply.text) == (200, "<title>Fledge</title>")
    policy = reply.headers["content-security-policy"]
    assert "default-src 'none'" in policy and "script-src 'self';" in policy
    assert "frame-ancestors 'none'" in policy and "unsafe" not in policy
    assert reply.headers["cache-control"] == "no-cache"


def test_assets_unknown_pages_and_unknown_api_addresses(pages: TestClient) -> None:
    script = pages.get("/assets/index-abc.js")
    assert script.text == "run()" and "javascript" in script.headers["content-type"]
    assert pages.get("/favicon.svg").headers["content-type"] == "image/svg+xml"

    unknown = pages.get("/nope")
    assert (unknown.status_code, unknown.text) == (404, "<title>Fledge</title>")
    api = pages.get("/api/nope")
    assert (api.status_code, api.json()) == (404, {"detail": "Not Found"})
    assert pages.get("/api/me").status_code == 401  # the API still answers


@pytest.mark.parametrize("path", ["/assets/%2e%2e/%2e%2e/secret.txt", "/%2e%2e/secret.txt"])
def test_files_outside_the_build_are_never_served(pages: TestClient, path: str) -> None:
    reply = pages.get(path)
    assert reply.status_code == 404
    assert reply.text != "secret"
