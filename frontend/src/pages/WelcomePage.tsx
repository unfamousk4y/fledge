import { type FormEvent, useEffect, useRef, useState } from "react";
import { answerAge, getMe, hasStatus, messageFrom } from "../api";
import { type GoTo, SESSION_ENDED } from "../App";
import { Bird } from "../components/Bird";
import { LoadFailed } from "../components/LoadFailed";
import { Page } from "../components/Page";

type Status =
  | { name: "loading" }
  | { name: "load-failed"; message: string }
  | { name: "asking"; error?: string }
  | { name: "sending" }
  | { name: "refused"; message: string };

const TITLE = "One quick question.";
const THIS_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: THIS_YEAR - 1900 + 1 }, (_, i) => THIS_YEAR - i);

/** The age question, asked once. The wording stays neutral: it must not hint
 * which answer lets someone in (DECISIONS.md 2026-11-27, age gate). */
export function WelcomePage({ goTo }: { goTo: GoTo }) {
  const [status, setStatus] = useState<Status>({ name: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [year, setYear] = useState("");
  const yearSelect = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    let left = false; // the page was left before the answer arrived
    getMe().then(
      (me) => {
        if (left) return;
        if (me.age_ok) goTo("/settings");
        else setStatus({ name: "asking" });
      },
      (error: unknown) => {
        if (left) return;
        if (hasStatus(error, 401)) goTo("/", "Sign in to continue.");
        else setStatus({ name: "load-failed", message: messageFrom(error) });
      },
    );
    return () => {
      left = true;
    };
  }, [goTo, attempt]);

  function retry() {
    setStatus({ name: "loading" });
    setAttempt(attempt + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (status.name === "sending") return;
    if (!year) {
      fail("Choose a year.");
      return;
    }
    setStatus({ name: "sending" });
    try {
      await answerAge(Number(year));
      goTo("/settings", "You're in. Check your alert settings below.");
    } catch (error) {
      if (hasStatus(error, 403)) setStatus({ name: "refused", message: messageFrom(error) });
      else if (hasStatus(error, 401)) goTo("/", SESSION_ENDED);
      else fail(messageFrom(error));
    }
  }

  function fail(message: string) {
    setStatus({ name: "asking", error: message });
    yearSelect.current?.focus();
  }

  if (status.name === "refused") {
    return (
      <Page title="That's all for now.">
        <div className="panel">
          <p>{status.message}</p>
          <p>We've deleted your account, including your email address.</p>
        </div>
      </Page>
    );
  }
  if (status.name === "loading") {
    return (
      <Page title={TITLE}>
        <p role="status">Loading…</p>
      </Page>
    );
  }
  if (status.name === "load-failed") {
    return (
      <Page title={TITLE}>
        <LoadFailed message={status.message} onRetry={retry} />
      </Page>
    );
  }

  const sending = status.name === "sending";
  const error = status.name === "asking" ? status.error : undefined;
  return (
    <Page title={TITLE}>
      <p className="lead">We ask everyone this once, and we don't store the year.</p>
      <form onSubmit={submit} noValidate>
        <div className="perch">
          <label htmlFor="year">What year were you born?</label>
          <Bird />
        </div>
        <select
          ref={yearSelect}
          id="year"
          value={year}
          onChange={(event) => setYear(event.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "year-error" : undefined}
        >
          <option value="">Choose a year</option>
          {YEARS.map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
        <p id="year-error" className="error" role="alert">
          {error}
        </p>
        <button type="submit" className="button" aria-disabled={sending}>
          {sending ? "Checking…" : "Continue"}
        </button>
      </form>
    </Page>
  );
}
