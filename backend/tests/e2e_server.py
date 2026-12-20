"""The real website for the browser tests in frontend/e2e (Playwright starts this).

    python tests/e2e_server.py        # https://localhost:8443

Real API, real built pages, real Postgres. Differences from `python -m fledge.web`:
  - its own database, fledge_e2e, wiped and rebuilt at every start;
  - email always goes to the local Mailpit, whatever .env says;
  - HTTPS with a throwaway certificate: Safari's engine ignores `Secure`
    cookies on http://localhost, and the cookie must stay `Secure`;
  - extra /e2e/... endpoints that set up what the founder does by command line.
"""

import os
import random
import shutil
import subprocess
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from sqlalchemy import Engine, create_engine, delete, make_url, select, text

from fledge import alerts, config, db
from fledge.companies import load_companies, sync_companies
from fledge.mailer import SmtpMailer
from fledge.subscribers import invite
from fledge.web import BUILT_PAGES, create_app

BACKEND = Path(__file__).resolve().parents[1]
DATABASE = "fledge_e2e"
PORT = 8443
BASE_URL = f"https://localhost:{PORT}"
SENDER = "alerts@fledge.localhost"


def fresh_database() -> Engine:
    """Same server and login as the test database, but always named fledge_e2e,
    so wiping it can't touch anything else."""
    server = make_url(config.test_database_url())
    admin = create_engine(server, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        exists = text("SELECT 1 FROM pg_database WHERE datname = :name")
        if not conn.scalar(exists, {"name": DATABASE}):
            conn.execute(text(f"CREATE DATABASE {DATABASE}"))
    admin.dispose()

    engine = create_engine(server.set(database=DATABASE))
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
        cfg = Config(str(BACKEND / "alembic.ini"))
        cfg.attributes["connection"] = conn
        cfg.attributes["configure_logger"] = False
        command.upgrade(cfg, "head")
        sync_companies(conn, load_companies(), datetime.now(UTC), random.Random())
    return engine


def add_setup_endpoints(app: FastAPI, engine: Engine, mailer: SmtpMailer) -> None:
    @app.post("/e2e/invite/{email}")
    def invite_someone(email: str) -> None:
        with engine.begin() as conn:
            invite(conn, email)
            # All tests share one IP address, so together they'd reach the real
            # limit of 10 sign-in requests an hour. Forget the earlier ones.
            conn.execute(delete(db.signin_requests))

    @app.post("/e2e/send-alert/{email}")
    def send_alert(email: str) -> None:
        s = db.subscribers
        with engine.begin() as conn:
            token = conn.scalar(select(s.c.unsubscribe_token).where(s.c.email == email))
        sample = alerts.sample_batch(email, datetime.now(UTC))
        batch = alerts.Batch(sample.subscriber_id, email, sample.alerts, str(token))
        mailer.send(alerts.build_message(batch, SENDER, BASE_URL))


def make_certificate(folder: Path) -> tuple[Path, Path]:
    # Git for Windows includes openssl but doesn't always put it on PATH.
    git_copy = Path(os.environ.get("PROGRAMFILES", "")) / "Git/usr/bin/openssl.exe"
    openssl = shutil.which("openssl") or (str(git_copy) if git_copy.is_file() else None)
    if openssl is None:
        sys.exit("The browser tests need `openssl` to make a local HTTPS certificate.")
    key, cert = folder / "key.pem", folder / "cert.pem"
    subprocess.run(
        [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"]
        + ["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"]
        + ["-keyout", str(key), "-out", str(cert)],
        check=True,
        capture_output=True,
    )
    return key, cert


def main() -> None:
    if not (BUILT_PAGES / "index.html").is_file():
        sys.exit("No built pages. Run `npm run build` in frontend/ first.")
    engine = fresh_database()
    mailer = SmtpMailer(host="127.0.0.1", port=1025, starttls=False)
    app = create_app(engine, mailer, SENDER, BASE_URL, pages=BUILT_PAGES)
    add_setup_endpoints(app, engine, mailer)
    with tempfile.TemporaryDirectory() as folder:
        key, cert = make_certificate(Path(folder))
        uvicorn.run(
            app,
            host="127.0.0.1",
            port=PORT,
            ssl_keyfile=str(key),
            ssl_certfile=str(cert),
            log_level="warning",
        )


if __name__ == "__main__":
    main()
