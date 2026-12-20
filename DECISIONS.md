# Decisions

Settled choices for Fledge and why we made them. Add a dated entry when a decision changes instead of silently editing the old one.

## 2026-11-15: Project kickoff

**Product.** Fledge ("The early bird gets the offer.") watches companies' public hiring feeds. It alerts students the moment a US tech internship or new-grad role drops, estimates how long the role will stay open (the Closing Clock), helps them reach someone at the company in one click, and later shows how well they fit (the Fit Radar).

**Why this problem.** The founder is an internship seeker and feels this pain right now. We rejected these alternatives: gaming/Discord (not a pain the founder has lived, and no admin access), tutoring queues (no group at school to adopt it), money tools (saturated, and they overlap SpendSense).

| Area | Decision | Reason |
|---|---|---|
| Users | Students and early-career job seekers, 13+, US tech internships and new-grad roles | The founder's own search; a focused set of a few hundred companies |
| Budget / time | $0/month. ~10 weeks × 10 hrs for v1; Fit Radar in weeks 11–14 | Student budget; realistic scope |
| Stack | FastAPI (Python) backend, React + TypeScript (Vite) frontend, Postgres | The hard work happens in the founder's strongest language; React/TS is the most in-demand frontend skill |
| Hosting | Oracle Cloud Always Free VM running Docker Compose (API, worker, Postgres, Caddy for HTTPS); frontend on a free static host | Minute-level alerts need a process that never sleeps; free app hosts sleep |
| Repo | Public from day 1, MIT license, secrets only in env vars | A visible build history; forces good secret handling |
| Domain | None for now. **Ask again at launch prep (week 10).** | Keeps the budget at $0 until it matters |
| Data sources | Public ATS job-board feeds only (e.g. Greenhouse, Lever, Ashby). No LinkedIn or Indeed scraping. Check each feed's terms before using it | Legal and ethical; reliable structured data |
| Backfill | Use the commit history of GitHub community internship lists **only if the license permits**, with credit | Cold start for predictions, without legal risk |
| Poll rate | Every 5 min if anyone watches the company, otherwise every 30 min | Fast where it matters, light load on companies' servers |
| Closed rule | A posting is closed when it is missing from **≥2 successful checks ≥30 min apart**. Errors and empty responses count as "unknown", never as "closed" | A flaky feed must not create fake closures or fake "new" alerts |
| Closing Clock | Hidden for a company until it has ≥10 past closures, with the reason shown. Until then, fall back to a clearly labeled industry-wide estimate | Honest predictions build credibility |
| Reposts | Alert again, labeled "Repost of a role from <date>", using near-duplicate detection | A reposted role is still a real chance to apply, and the label is useful intel |
| Alerts | Email first (weeks 4–5), then browser push. The first alert sends instantly; a burst within 10 min is grouped into one message | Speed without spam; stays inside free email limits |
| Sign-in | Google sign-in + email magic link through an established library (Authlib). No passwords stored | Security handled by well-tested code |
| Age gate | Ask birth year, block under 13, store only a `13+` flag | Avoids COPPA (US law requiring parental consent under 13); minimal data |
| Deletion | Hard-delete a user's data immediately; backups age out within 7 days | A simple, honest privacy promise |
| Connect | 1-click pre-filtered LinkedIn alumni/company search links (opened in the user's own browser) + template message drafts. No contact uploads, no stored third-party data | Low friction, legal, no privacy liability |
| Fit Radar | Runs in the browser (transformers.js). The resume is never uploaded | No sensitive data on our server |
| Name | **Fledge**. No "worm" in the name (engineers read it as malware). Check name and handle availability before launch | A fledgling is a young bird leaving the nest, like a student going after a first job |

## 2026-11-16: Role scope and Greenhouse crawler

| Area | Decision | Reason |
|---|---|---|
| Role scope | Early-career roles in software, data, ML/AI, security, infra/IT, hardware. Not PM, design, sales | Clear technical roles that are classifiable accurately in v1 |
| Degree level | Include PhD/Master's-only internships, tagged with a badge users can filter on | Undergrads aren't spammed and no data is thrown away |
| Greenhouse API | Public `boards-api.greenhouse.io/v1/boards/{token}/jobs`, no auth. Docs (checked 2026-11-16) state no rate limits, caching rules or third-party terms | Documented public data |
| Polite polling | Conditional requests with `ETag` / `If-None-Match` (verified: unchanged board → `304`, no body). Poll the list *without* `content`; fetch a job's full description only when it first appears | The full list can be 1.6 MB per poll; a 304 costs almost nothing |
| Detector input | Pass **every** posting ID on the board to the detector, not just early-career ones. Filter only when alerting or displaying | Otherwise a company's last intern role closing makes the filtered list empty, which reads as "unknown" forever |
| 304 handling | A `304` is a successful check whose IDs equal the last successful check's | Time keeps passing, so a missing posting can still be confirmed closed |
| Fixtures | Tests use synthetic JSON shaped like the real API, not copies of companies' postings | No third-party content republished in a public repo |

## 2026-11-17: Persistence

| Area | Decision | Reason |
|---|---|---|
| DB access | SQLAlchemy 2.x **Core** (not the ORM) + Alembic migrations | SQL stays visible and explainable; migrations are versioned |
| Driver | psycopg 3 (`psycopg[binary]`; no compiling on Windows) | Standard driver; works sync and async; speed isn't the bottleneck |
| Dependencies | Approved: `sqlalchemy`, `alembic`, `psycopg[binary]` | Nothing installed already covers DB access |
| Detector state | Stored as columns on `postings` (`status`, `missing_since`); history in `posting_events` | Loading state is one query; events feed the Closing Clock |
| Crash safety | One transaction per check: run record, postings, events and states commit together or not at all | No half-saved state or duplicate events; the next check redoes the work |
| Downtime | After a restart, postings that appeared while the worker was down **do** alert, with honest latency | Better late than missed; the latency metric stays truthful |
| Retention | Check records (`crawl_runs`) kept 30 days; postings and events kept forever | Recent success-rate metric without ~20M rows/year; the Clock needs full history |
| Test database | Real Postgres in Docker (docker-compose locally, service container in CI). No SQLite | Tests run against the same engine as production |
| Scope of this piece | DB + one-board crawler saving/loading state, with a restart test. Multi-board worker is the next piece | One reviewable step |

## 2026-11-18: Multi-board worker

| Area | Decision | Reason |
|---|---|---|
| Company list | `companies.csv` in the repo (name, ATS, board token, priority), loaded into `boards` by a `sync` command | Reviewable in PRs; board tokens are public |
| Scheduling | `next_check_at` per board in Postgres; the loop checks boards that are due | Survives restarts, can be queried, supports tiers |
| Poll tiers (pre-users) | 30 min by default; ~25 `priority` companies every 5 min. Watches will also set 5 min later | ~17k requests/day, mostly cheap 304s; speed where it matters |
| Concurrency | One asyncio process, at most ~10 checks in flight (semaphore) | Simple, fits a free VM, polite to Greenhouse |
| Jitter | Random offset on each board's schedule | No burst of 200 requests after a restart |
| Sync DB in async worker | Saves run in a thread (`asyncio.to_thread`); `db.py` stays sync | Fetches keep going during saves; no churn in tested code |
| Dead boards | 404 for 24 h straight → `broken`, checked daily, shown in a status command; recovers by itself | No wasted requests; history is kept |
| Failures / 429 | Per-board exponential backoff (2× per consecutive failure, max 1 h), honor `Retry-After`, reset on success | Ignoring "slow down" gets crawlers blocked |
| Bugs in one board | Caught per board: logged with traceback, recorded as a failed run, backed off; other boards continue | One bad company can't stop alerts for everyone |
| Single worker | Postgres advisory lock; a second worker exits with a message | Two workers could send every alert twice |
| Scope of this piece | Worker, CSV + `sync`, scheduling, failure handling, lock, status command, **48** verified Greenhouse companies (all live boards from 50 probed on 2026-11-18; the 24 with current early-career roles are `priority`). `fledge.crawl` stays as a one-board debug tool. Growing to 200 is a separate step | One reviewable step |

## 2026-11-24: Email alerts

| Area | Decision | Reason |
|---|---|---|
| Sending (pre-launch) | A dedicated Gmail account for Fledge, over SMTP (`smtp.gmail.com:587`, STARTTLS) with an app password in `.env`. Founder creates the account and app password. At launch, move to Resend or Brevo with our own domain | Sending to other people through Resend or Brevo needs an authenticated domain (checked 2026-11-24); Gmail signs its own mail, costs $0, and ~500/day covers the beta. Python's `smtplib` needs no new dependency |
| Recipients (this piece) | `subscribers` table managed by command line; only people who asked for alerts. Sign-in fills the same table later | Builds the hard part (delivery) first |
| Subscriber choices | All companies or a chosen list (a list also counts as a "watch" for the 5-min tier); hide PhD/Master's-only roles (default on); include unclear locations (default on) | Matches the role scope and degree tagging decisions |
| Delivery guarantee | **At least once.** An `outbox` row (unique per subscriber + posting) is written in the same transaction as the check; a sender loop sends and marks rows sent. A crash right after the mail server accepts can repeat one email | "Exactly once" is impossible over SMTP; losing alerts is worse than a rare duplicate |
| Burst grouping | Per subscriber: no email in the last 10 min → send now; otherwise hold and send one combined email 10 min after their last one | First alert is instant; bursts don't spam |
| Send failures | Retry after 1, 5, 15, 60 min, then hourly; after 24 h mark failed and show in `worker status`. Authentication errors stop sending with one clear error | Recovers from blips without piling up forever |
| Reopened postings | No alert yet; repost detection and labels come in weeks 6–7 | Raw reopens would double-alert flaky postings |
| Unsubscribe | Each email says "Reply STOP to unsubscribe"; founder removes them by command. **Launch blocker:** a real one-click unsubscribe link once the web API exists | No web server yet |
| Email format | Plain text + simple HTML in one message; no tracking pixels or link tracking | Readable everywhere; respects privacy |
| Testing | Mailpit (fake mail server with a web inbox) in docker compose for development and tests; one live Gmail test to the founder's own address | Proves real, valid emails without spamming anyone |

## 2026-11-27: Sign-up and web app

| Area | Decision | Reason |
|---|---|---|
| PR split | (1) Backend API: magic-link sign-in, sessions, one-click unsubscribe, settings endpoints. (2) React UI. (3) Google sign-in | Each PR stays reviewable; the unsubscribe launch blocker is cleared first; Google needs an OAuth client the founder creates |
| Hosting (**changes 2026-11-15**) | FastAPI serves the built React files from the same address as the API, behind one Caddy. No separate static host | Two addresses make the login cookie a third-party cookie, which browsers increasingly block |
| Sessions | Random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; only its hash is stored in Postgres; 30-day lifetime | Page scripts can't read it; sessions can be revoked (e.g. on account deletion) |
| Magic link | The link opens a page with a "Sign in" button that completes sign-in; opening the link alone does nothing | Email security scanners open links and would use up a one-time link |
| Magic-link tokens | Python's `secrets` + `hashlib` (standard library); single-use, 15-minute expiry, only the hash stored. Authlib arrives with Google sign-in | Tested standard-library crypto, small enough to explain line by line; Authlib doesn't cover magic links |
| Abuse limits | Per email address: 3 links/hour. Per IP: 10/hour. All sign-in emails: 150/day. Counts kept in Postgres | Protects strangers' inboxes and keeps most of Gmail's ~500/day for alerts |
| Beta access | Invite only: `subscribers invite EMAIL` adds an address to the allowlist | Recruiting 10 users; protects the quota; no public launch needed |
| Unsubscribe | Turns email alerts off and keeps the account; the confirmation page offers undo and "Delete my account". Emails carry RFC 8058 one-click headers (`List-Unsubscribe` + `List-Unsubscribe-Post`) | Scanners can trigger the link, so the action must be undoable; deletion stays deliberate |
| Age gate | Neutral birth-year dropdown on first sign-in. Under 13: block, delete the pending invite and login tokens, set a cookie that prevents retrying with another year. Store only `age_ok = true` | Follows the FTC's COPPA guidance for neutral age screens |
| Unsubscribe link | A random per-subscriber token stored on the subscriber row and included in the link. Replaced if a link leaks | No secret key to manage; revocable; the worst a stolen token does is turn alerts off (undoable) |
| CSRF | `SameSite=Lax` cookie + every state-changing request must send an `Origin` header matching `PUBLIC_BASE_URL` + JSON-only bodies. Exception: the RFC 8058 one-click unsubscribe POST, which carries no cookie and is authorized by its token | Blocks cross-site requests in modern browsers without extra token plumbing |
| Uninvited sign-in requests | Always reply "If this address is invited, a link is on its way"; send nothing to uninvited addresses | No account enumeration (checking whether someone uses Fledge) |
| Rate-limit data | Store a hash of the IP, never the raw IP; delete counts after 1 day | Limits still work with less personal data |
| Account deletion | After a confirmation step, delete immediately: subscriber, sessions, login tokens, chosen companies, outbox rows; clear the cookie. No goodbye email | Matches the hard-delete promise; the confirmation step guards against accidents |
| Settings API (PR 1) | Alerts on/off, all companies or a chosen list, hide PhD/Master's-only roles, include unclear locations, plus the list of companies to pick from. No postings feed yet | What sign-up needs; a feed is a separate feature |
| Existing subscribers | They are already accounts (same table); answer the age question on first sign-in; their alerts keep working meanwhile | Nothing breaks; no one redoes sign-up |
| Dependencies | Approved: `fastapi`, `uvicorn`. Tests use FastAPI's TestClient (built on httpx, which is already installed). Frontend packages are approved separately in PR 2 | Nothing installed can serve web requests |

## 2026-12-20: Web pages (PR 2)

| Area | Decision | Reason |
|---|---|---|
| Build and serving | Code in `frontend/`; Vite builds `frontend/dist` (not committed) and FastAPI serves it. In development, Vite's server on `localhost:5173` forwards `/api` to FastAPI, with `PUBLIC_BASE_URL=http://localhost:5173` | Instant page updates while developing, and the Origin check still passes |
| Core packages | `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`. No component kit | The minimum for React + TypeScript; five small pages don't need a kit |
| TypeScript and linting | TypeScript 6.0.3 + ESLint 10 with `typescript-eslint` and `eslint-plugin-react-hooks` | `typescript-eslint` supports only versions below 6.1, so TypeScript 7 would mean no hooks linting |
| Navigation and API calls | No router or data library: a small path switch and a typed `fetch` wrapper in `api.ts` | About five pages; every line is readable |
| Styling | One plain CSS file with CSS variables | No new tools, easy to review |
| Visual direction | Playful: rounded shapes, bright colors, a bird illustration. Text and controls must still meet WCAG AA contrast | Founder's choice; suits the name and a student audience |
| Dark mode | Follows the device setting | Expected by users; the palette lives in CSS variables |
| Company picker | "All companies" switch (on by default); turning it off shows a searchable checkbox list | Most people want everything; search makes 48 items manageable |
| Tests | Component tests (`vitest`, Testing Library, `user-event`, `jsdom`) plus browser tests now (Playwright with axe, an automatic accessibility checker) | Founder's choice: prove the full flow in a real browser from the start |
| Age-gate boundary year | Keep birth year only; `this year - 13` counts as too young | Errs on the safe side; the page stays one question |
| Unsubscribe link in emails | Every alert email gets a visible "Unsubscribe" link to our page; opening the old API link as a page redirects there. The one-click POST for mail providers stays | Clears the launch blocker for every mail app; until now a person opening the link got an error |
| Unsubscribe page | Shows a "Turn off alerts" button, then a confirmation with Undo | Email scanners open links and some run page scripts |
| Deleting from the unsubscribe page | Links to settings; deleting requires being signed in | A forwarded email must never be enough to delete an account |
| Saving settings | One "Save" button, disabled while no company is chosen, with a "Saved" message | The API rejects an empty company list, which people pass through when switching from "All" to a list |
| Browser test backend | The real API, Postgres and Mailpit, with a separate `fledge_e2e` database | Tests the real flow without touching development data or clashing with the backend tests |
| Browsers tested | Chromium (phone and desktop sizes), Firefox and WebKit (Safari's engine) | Founder's choice: wider coverage for a longer CI run |
| Font and bird | Nunito, served from our own site (`@fontsource-variable/nunito`); a simple bird drawn as SVG | Same look on every device, no requests to Google |
| Supporting packages | `@types/react`, `@types/react-dom`, `@types/node`, `@eslint/js`, `globals`, `@testing-library/jest-dom` | Needed by the approved tools; none run in the visitor's browser |
| CI | A frontend job (lint, type check, tests, build) and a browser-test job (Postgres, Mailpit, all three engines) | Same standard as the backend |
| HTTPS in browser tests | The test site runs on `https://localhost:8443` with a certificate made for each run | Safari's engine drops `Secure` cookies on `http://localhost` (checked 2026-12-20); the cookie must stay `Secure` |
| Firefox tests | CI only. Playwright's Firefox doesn't start on the founder's Windows PC ("mozglue" can't be loaded, cause unknown) | Linux CI still covers it |
| Page security headers | Content Security Policy: scripts, styles, fonts and requests from our own site only; no framing | Limits the damage if someone ever manages to inject HTML |

## Open items
- [x] Install Python 3.13 and Docker Desktop (2026-11-15). Docker Desktop must be opened once to start its engine.
- [x] Enable the Windows "Virtual Machine Platform" feature so Docker's engine can start (done 2026-11-17).
- [ ] Before writing each crawler, check that ATS's job-board API terms.
- [ ] Check the licenses of the GitHub internship lists before any backfill.
- [x] Pick an email provider after checking current free-tier limits (2026-11-24: Gmail SMTP for beta, Resend/Brevo + domain at launch).
- [x] Create the dedicated Fledge Gmail account, turn on 2-Step Verification, create an app password and put it in `.env` (founder; first real alert delivered to the inbox 2026-11-26). Still to check: delivery to a different address.
- [x] **Launch blocker:** one-click unsubscribe link in every email (2026-12-20: one-click header plus a visible link to the unsubscribe page).
- [ ] At deploy: uvicorn must trust Caddy's `X-Forwarded-For` (`--forwarded-allow-ips` set to Caddy's address), or every visitor shares Caddy's IP and the per-IP sign-in limit blocks everyone.
- [x] Decide on the age-gate boundary year (2026-12-20: keep birth year only): we ask birth year only, so someone born `this year − 13` is treated as too young (they may still be 12). Asking the month for that one year would let them in.
- [ ] Create the Oracle Cloud account (founder; needs a card for identity verification).
- [ ] Domain decision at launch prep.
