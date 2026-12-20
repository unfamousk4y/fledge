# Fledge

> The early bird gets the offer.

Fledge watches tech companies' public hiring feeds and tells you the moment an internship or new-grad role drops. It also estimates how long the role is likely to stay open and helps you reach someone at the company in one click.

**Status:** early build. A worker watches 48 companies' Greenhouse boards (priority companies every 5 minutes, the rest every 30), detects new, missing, closed and reopened postings, saves everything to Postgres, and emails subscribers about new early-career roles within seconds (bursts are grouped into one email). A small website handles invite-only sign-in (emailed one-time links), alert settings, account deletion and one-click unsubscribe. See [DECISIONS.md](DECISIONS.md).

## Development
Requires Python 3.12+, Node 22.12+ and Docker.

```bash
cp .env.example .env            # then replace change-me with your own password
docker compose up -d            # Postgres 18 on localhost:5432 (also creates fledge_test)
                                # + Mailpit, a fake inbox for emails: http://localhost:8025

cd backend
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"   # macOS/Linux: .venv/bin/python
.venv/Scripts/alembic upgrade head                 # create/update the tables
.venv/Scripts/python -m pytest                     # tests (database tests use fledge_test)
.venv/Scripts/ruff check . && .venv/Scripts/ruff format --check .   # lint + format
.venv/Scripts/mypy                                 # strict type check
```

Try it. The company list is [backend/data/companies.csv](backend/data/companies.csv) (`priority=yes` means every 5 minutes):

```bash
.venv/Scripts/python -m fledge.worker sync     # load companies.csv into the database
.venv/Scripts/python -m fledge.worker run      # check every company on its schedule (Ctrl+C to stop)
.venv/Scripts/python -m fledge.worker status   # one line per company: last check, failures, next check
```

Email alerts and accounts (the beta is invite-only; `add` starts alerts at once, so use it only for people who asked):

```bash
.venv/Scripts/python -m fledge.subscribers invite friend@example.com   # may sign in; alerts start after the age question
.venv/Scripts/python -m fledge.subscribers add you@example.com [--companies stripe,figma]
.venv/Scripts/python -m fledge.subscribers list
.venv/Scripts/python -m fledge.subscribers remove you@example.com
.venv/Scripts/python -m fledge.alerts test you@example.com   # one sample email
```

By default emails go to Mailpit, not real inboxes. See `.env.example` for real sending.

The website (sign-in, settings, unsubscribe). FastAPI serves both the API and the built React pages:

```bash
cd frontend && npm ci && npm run build && cd ../backend
.venv/Scripts/python -m fledge.web   # http://localhost:8000 (API list: /docs)
```

Use `localhost`, not `127.0.0.1`, in the browser: requests that change something must come from `PUBLIC_BASE_URL`.

To work on the pages, set `PUBLIC_BASE_URL=http://localhost:5173`, start `fledge.web` as above, and in `frontend/`:

```bash
npm run dev         # http://localhost:5173, updates as you edit; passes /api on to FastAPI
npm run lint && npm run typecheck && npm test
npx playwright install chromium webkit   # once; add firefox on macOS/Linux
npm run e2e         # the whole site in real browsers (own database: fledge_e2e; email goes to Mailpit)
```

`run` prints new, missing, closed and reopened postings, plus an `ALERT` line for each new early-career role, and emails matching subscribers. Stop it and start it again: it continues from the database. Only one worker can run per database. For debugging a single board: `python -m fledge.crawl figma --interval 300`.

CI runs the same checks, plus the browser tests in Chromium, Firefox and WebKit, on every push and pull request.

## Planned features
- **Drop alerts.** Email (and later browser push) within minutes of a posting appearing on a company's own hiring feed.
- **Closing Clock.** "Roles like this here usually close in ~9 days," estimated from each posting's observed history.
- **Connect.** One-click alumni/company search links and a ready-to-edit outreach message.
- **Fit Radar** (later). Ranks open roles against your resume, entirely in your browser.

## Architecture
```
ATS feeds ──> worker (crawler + change detector + alert sender) ──> Postgres
                                                                     │
React app <── FastAPI (auth, settings, unsubscribe) <────────────────┘
(served by FastAPI from the same address, behind Caddy)
                     └── email / web push
```

## License
MIT. See [LICENSE](LICENSE).
