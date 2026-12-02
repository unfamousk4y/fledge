"""Accounts: sign-in by email link, sessions, rate limits, the age gate, settings.

DECISIONS.md 2026-11-27. Everything here is a plain function of a database
connection and the current time; web.py turns HTTP requests into these calls.

Tokens (sign-in links and sessions) come from `secrets.token_urlsafe(32)`:
256 bits from the operating system's cryptographic random generator, so they
can't be guessed. The database only ever stores `sha256(token)`. A sign-in
checks a token by hashing it and looking the hash up, so a copy of the
database (a leaked backup, say) contains nothing that lets anyone sign in.
"""

import hashlib
import hmac
import secrets
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from email.message import EmailMessage
from email.utils import make_msgid
from html import escape

from sqlalchemy import Connection, delete, func, insert, select, update

from fledge import db
from fledge.subscribers import SubscriberError, board_ids_for, normalize_email, set_companies

LOGIN_LINK_LIFETIME = timedelta(minutes=15)
SESSION_LIFETIME = timedelta(days=30)

LINKS_PER_EMAIL_PER_HOUR = 3
REQUESTS_PER_IP_PER_HOUR = 10
SIGNIN_EMAILS_PER_DAY = 150  # leaves most of Gmail's ~500/day for alerts
KEEP_REQUESTS = timedelta(days=1)

MIN_AGE = 13


# --- Tokens -------------------------------------------------------------------


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


class IpHasher:
    """Turns an IP address into an HMAC: a hash mixed with a secret key.

    A plain sha256 of an IPv4 address could be reversed by hashing all ~4
    billion addresses. With a random key that only exists in this process's
    memory, it can't. The cost: rate-limit counts start over when the API
    restarts, which is fine for limits measured in hours.
    """

    def __init__(self, key: bytes | None = None) -> None:
        self._key = key or secrets.token_bytes(32)

    def __call__(self, ip: str) -> bytes:
        return hmac.new(self._key, ip.encode(), hashlib.sha256).digest()


# --- Requesting a sign-in link -------------------------------------------------


class TooManyRequests(Exception):
    """This IP asked for too many links in the last hour."""


@dataclass(frozen=True)
class LinkToSend:
    subscriber_id: int
    email: str
    token: str


def request_link(
    conn: Connection, raw_email: str, ip_hash: bytes, now: datetime, age_blocked: bool
) -> LinkToSend | None:
    """Record the request and, if allowed, create a sign-in link to email.

    Returns None whenever no email should go out (not invited, age-blocked
    browser, a limit reached). The caller must answer the same way in every
    case, so nobody can learn whether an address is invited.
    Raises SubscriberError for a malformed address and TooManyRequests when
    this IP is over its limit (neither reveals anything about the address).
    """
    email = normalize_email(raw_email)
    r = db.signin_requests
    conn.execute(delete(r).where(r.c.at < now - KEEP_REQUESTS))
    _delete_expired(conn, now)

    hour_ago = now - timedelta(hours=1)
    from_ip = conn.scalar(
        select(func.count()).select_from(r).where(r.c.ip_hash == ip_hash, r.c.at > hour_ago)
    )
    if (from_ip or 0) >= REQUESTS_PER_IP_PER_HOUR:
        raise TooManyRequests

    subscriber_id = conn.scalar(select(db.subscribers.c.id).where(db.subscribers.c.email == email))
    send = (
        subscriber_id is not None
        and not age_blocked
        and _under_email_limits(conn, subscriber_id, now)
    )
    conn.execute(
        insert(r).values(at=now, ip_hash=ip_hash, subscriber_id=subscriber_id, emailed=send)
    )
    if not send:
        return None
    assert subscriber_id is not None
    token = new_token()
    conn.execute(
        insert(db.login_tokens).values(
            subscriber_id=subscriber_id,
            token_hash=hash_token(token),
            created_at=now,
            expires_at=now + LOGIN_LINK_LIFETIME,
        )
    )
    return LinkToSend(int(subscriber_id), email, token)


def _under_email_limits(conn: Connection, subscriber_id: int, now: datetime) -> bool:
    r = db.signin_requests
    for_address = conn.scalar(
        select(func.count())
        .select_from(r)
        .where(r.c.subscriber_id == subscriber_id, r.c.emailed, r.c.at > now - timedelta(hours=1))
    )
    today = conn.scalar(
        select(func.count()).select_from(r).where(r.c.emailed, r.c.at > now - KEEP_REQUESTS)
    )
    return (for_address or 0) < LINKS_PER_EMAIL_PER_HOUR and (today or 0) < SIGNIN_EMAILS_PER_DAY


def _delete_expired(conn: Connection, now: datetime) -> None:
    conn.execute(delete(db.login_tokens).where(db.login_tokens.c.expires_at < now))
    conn.execute(delete(db.sessions).where(db.sessions.c.expires_at < now))


def signin_url(base_url: str, token: str) -> str:
    # The token goes after '#': browsers never send that part to a server, so it
    # can't end up in server logs or in the Referer header of the next page.
    return f"{base_url}/sign-in#token={token}"


def signin_message(link: LinkToSend, sender: str, base_url: str) -> EmailMessage:
    url = signin_url(base_url, link.token)
    message = EmailMessage()
    message["Subject"] = "Your Fledge sign-in link"
    message["From"] = f"Fledge <{sender}>"
    message["To"] = link.email
    message["Message-ID"] = make_msgid(domain=sender.rsplit("@", 1)[-1])
    note = (
        "It works once and expires in 15 minutes. If you didn't ask for it, ignore "
        "this email: nobody can sign in without opening the link."
    )
    message.set_content(f"Open this link, then press Sign in:\n\n{url}\n\n{note}\n")
    message.add_alternative(
        "<!doctype html><html><body>"
        f'<p><a href="{escape(url, quote=True)}">Sign in to Fledge</a></p>'
        f'<p style="color:#666;font-size:12px">{escape(note)}</p>'
        "</body></html>",
        subtype="html",
    )
    return message


# --- Signing in, sessions -----------------------------------------------------


class InvalidLink(Exception):
    """Unknown, already used, or expired sign-in link."""


def sign_in(conn: Connection, token: str, now: datetime) -> str:
    """Use a sign-in link once and start a session. Returns the new session token."""
    lt = db.login_tokens
    # One UPDATE both checks and uses the link. If two requests race with the
    # same link, Postgres locks the row: the first sets used_at, the second
    # then finds used_at set and matches nothing.
    subscriber_id = conn.scalar(
        update(lt)
        .where(lt.c.token_hash == hash_token(token), lt.c.used_at.is_(None), lt.c.expires_at > now)
        .values(used_at=now)
        .returning(lt.c.subscriber_id)
    )
    if subscriber_id is None:
        raise InvalidLink
    session = new_token()
    conn.execute(
        insert(db.sessions).values(
            subscriber_id=subscriber_id,
            token_hash=hash_token(session),
            created_at=now,
            expires_at=now + SESSION_LIFETIME,
        )
    )
    return session


@dataclass(frozen=True)
class Session:
    subscriber_id: int
    age_ok: bool


def session_for(conn: Connection, token: str, now: datetime) -> Session | None:
    s, ss = db.subscribers, db.sessions
    row = conn.execute(
        select(s.c.id, s.c.age_ok)
        .join(ss, ss.c.subscriber_id == s.c.id)
        .where(ss.c.token_hash == hash_token(token), ss.c.expires_at > now)
    ).first()
    return Session(row.id, row.age_ok) if row else None


def sign_out(conn: Connection, token: str) -> None:
    conn.execute(delete(db.sessions).where(db.sessions.c.token_hash == hash_token(token)))


# --- Age gate -----------------------------------------------------------------


def old_enough(birth_year: int, this_year: int) -> bool:
    """Only the year is asked, so someone born `this_year - 13` may still be 12.
    We treat that year as too young: the law cares about anyone under 13."""
    return this_year - birth_year > MIN_AGE


def answer_age(conn: Connection, subscriber_id: int, birth_year: int, now: datetime) -> bool:
    """Returns True if the account may continue. Too young: the account and
    everything attached to it are deleted (sessions, links, alerts), and the
    caller blocks this browser from trying again."""
    s = db.subscribers
    if not old_enough(birth_year, now.year):
        conn.execute(delete(s).where(s.c.id == subscriber_id))
        return False
    # Only the first answer turns alerts on; answering again changes nothing.
    conn.execute(
        update(s)
        .where(s.c.id == subscriber_id, s.c.age_ok.is_(False))
        .values(age_ok=True, alerts_on=True)
    )
    return True


# --- Account and settings -----------------------------------------------------


@dataclass(frozen=True)
class Account:
    email: str
    age_ok: bool
    alerts_on: bool
    all_companies: bool
    companies: tuple[str, ...]  # board tokens, used when all_companies is False
    hide_advanced_degrees: bool
    include_unclear_location: bool


def load_account(conn: Connection, subscriber_id: int) -> Account:
    s, sb, b = db.subscribers, db.subscriber_boards, db.boards
    row = conn.execute(select(s).where(s.c.id == subscriber_id)).one()
    tokens = conn.scalars(
        select(b.c.token)
        .join(sb, sb.c.board_id == b.c.id)
        .where(sb.c.subscriber_id == subscriber_id)
        .order_by(b.c.token)
    ).all()
    return Account(
        email=row.email,
        age_ok=row.age_ok,
        alerts_on=row.alerts_on,
        all_companies=row.all_companies,
        companies=tuple(tokens),
        hide_advanced_degrees=row.hide_advanced_degrees,
        include_unclear_location=row.include_unclear_location,
    )


@dataclass(frozen=True)
class SettingsChange:
    """None means "leave as is"."""

    alerts_on: bool | None = None
    all_companies: bool | None = None
    companies: tuple[str, ...] | None = None
    hide_advanced_degrees: bool | None = None
    include_unclear_location: bool | None = None


def update_settings(conn: Connection, subscriber_id: int, change: SettingsChange) -> None:
    """Raises SubscriberError for unknown companies or an empty company choice."""
    s = db.subscribers
    if change.companies is not None:
        board_ids = board_ids_for(conn, change.companies) if change.companies else {}
        set_companies(conn, subscriber_id, board_ids.values())
    values = {
        name: value
        for name, value in [
            ("all_companies", change.all_companies),
            ("hide_advanced_degrees", change.hide_advanced_degrees),
            ("include_unclear_location", change.include_unclear_location),
        ]
        if value is not None
    }
    if values:
        conn.execute(update(s).where(s.c.id == subscriber_id).values(**values))
    if change.alerts_on is not None:
        set_alerts(conn, subscriber_id, change.alerts_on)

    account = load_account(conn, subscriber_id)
    if not account.all_companies and not account.companies:
        # The caller's transaction rolls back, so nothing above is kept.
        raise SubscriberError("choose at least one company, or all companies")


def set_alerts(conn: Connection, subscriber_id: int, on: bool) -> None:
    s, o = db.subscribers, db.outbox
    conn.execute(update(s).where(s.c.id == subscriber_id).values(alerts_on=on))
    if not on:
        # Alerts already queued would still go out; drop them. (One email the
        # sender has already picked up can still arrive.)
        conn.execute(delete(o).where(o.c.subscriber_id == subscriber_id, o.c.status == "pending"))


def set_alerts_by_unsubscribe_token(conn: Connection, token: str, on: bool) -> bool:
    """For links in emails (no sign-in). Returns False for an unknown token."""
    s = db.subscribers
    subscriber_id = conn.scalar(select(s.c.id).where(s.c.unsubscribe_token == token))
    if subscriber_id is None:
        return False
    set_alerts(conn, subscriber_id, on)
    return True


def delete_account(conn: Connection, subscriber_id: int) -> None:
    """Hard delete. ON DELETE CASCADE removes sessions, sign-in links, chosen
    companies, queued alerts and rate-limit rows in the same statement."""
    conn.execute(delete(db.subscribers).where(db.subscribers.c.id == subscriber_id))


@dataclass(frozen=True)
class CompanyChoice:
    token: str
    name: str


def list_companies(conn: Connection) -> Sequence[CompanyChoice]:
    b = db.boards
    name = func.coalesce(b.c.name, b.c.token)
    rows = conn.execute(select(b.c.token, name.label("name")).where(b.c.active).order_by(name))
    return [CompanyChoice(row.token, row.name) for row in rows]
