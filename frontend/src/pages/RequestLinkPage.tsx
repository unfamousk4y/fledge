import { type FormEvent, useRef, useState } from "react";
import { messageFrom, requestLink } from "../api";
import { Bird } from "../components/Bird";
import { Notice } from "../components/Notice";
import { Page } from "../components/Page";

type Status =
  | { name: "ready" }
  | { name: "sending" }
  | { name: "failed"; message: string }
  | { name: "sent"; message: string };

export function RequestLinkPage({ notice }: { notice?: string | undefined }) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>({ name: "ready" });
  const emailInput = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault(); // stay on this page instead of the browser's own form submit
    if (status.name === "sending") return;
    const address = email.trim();
    if (!address) {
      fail("Enter your email address.");
      return;
    }
    setStatus({ name: "sending" });
    try {
      setStatus({ name: "sent", message: await requestLink(address) });
    } catch (error) {
      fail(messageFrom(error));
    }
  }

  function fail(message: string) {
    setStatus({ name: "failed", message });
    emailInput.current?.focus();
  }

  if (status.name === "sent") {
    return (
      <Page title="Check your inbox.">
        <div className="perch">
          <Bird withLetter />
        </div>
        <div className="panel">
          <p>{status.message}</p>
          <button
            type="button"
            className="link-button"
            onClick={() => setStatus({ name: "ready" })}
          >
            Use a different address
          </button>
        </div>
      </Page>
    );
  }

  const failed = status.name === "failed";
  const sending = status.name === "sending";
  return (
    <Page title="The early bird gets the offer.">
      <Notice text={notice} />
      <p className="lead">
        Fledge watches company job boards and emails you when a US tech internship or new-grad role
        opens.
      </p>
      <form onSubmit={submit} noValidate>
        <div className="perch">
          <label htmlFor="email">Email address</label>
          <Bird />
        </div>
        <input
          ref={emailInput}
          id="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={failed}
          aria-describedby={failed ? "email-error" : undefined}
        />
        <p id="email-error" className="error" role="alert">
          {failed && status.message}
        </p>
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus */}
        <button type="submit" className="button" aria-disabled={sending}>
          {sending ? "Sending…" : "Email me a sign-in link"}
        </button>
      </form>
      <p className="note">Fledge is invite-only for now. There's no password to remember.</p>
    </Page>
  );
}
