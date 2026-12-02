"""auth.py rules on their own, without HTTP (test_web.py covers them through the API)."""

from datetime import UTC, datetime

from sqlalchemy import Engine, select

from fledge import auth, db
from fledge.subscribers import invite

NOW = datetime(2026, 11, 27, 12, 0, tzinfo=UTC)


def test_age_cutoff_by_birth_year() -> None:
    assert auth.old_enough(2012, 2026)  # at least 14 by the end of 2026
    assert not auth.old_enough(2013, 2026)  # 12 or 13: could still be 12
    assert not auth.old_enough(2026, 2026)


def test_ip_hash_is_keyed() -> None:
    a, b = auth.IpHasher(), auth.IpHasher()
    assert a("203.0.113.7") == a("203.0.113.7")  # stable within one process
    assert a("203.0.113.7") != b("203.0.113.7")  # unguessable without the key


def test_tokens_are_long_and_unique() -> None:
    tokens = {auth.new_token() for _ in range(100)}
    assert len(tokens) == 100 and all(len(t) >= 43 for t in tokens)  # 32 bytes, base64


def test_only_the_first_age_answer_turns_alerts_on(engine: Engine) -> None:
    with engine.begin() as conn:
        invite(conn, "kid@example.com")
        subscriber_id = conn.scalar(select(db.subscribers.c.id))
        assert subscriber_id is not None
        assert auth.answer_age(conn, subscriber_id, 2000, NOW)
        auth.set_alerts(conn, subscriber_id, on=False)
        assert auth.answer_age(conn, subscriber_id, 2000, NOW)
        account = auth.load_account(conn, subscriber_id)
    assert (account.age_ok, account.alerts_on) == (True, False)
