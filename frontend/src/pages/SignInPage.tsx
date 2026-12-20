import { useEffect, useState } from "react";
import { messageFrom, signIn } from "../api";
import type { GoTo } from "../App";
import { Bird } from "../components/Bird";
import { Page } from "../components/Page";
import { tokenFromAddress } from "../linkToken";

const NO_TOKEN = "This sign-in link is incomplete. Open it from your email again.";

/** Where the emailed link lands. Nothing happens until the button is pressed,
 * because email scanners open links too and would use up a one-time link. */
export function SignInPage({ goTo }: { goTo: GoTo }) {
  const [token] = useState(tokenFromAddress);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(token ? null : NO_TOKEN);

  // Take the secret out of the address bar and browser history.
  useEffect(() => window.history.replaceState(null, "", "/sign-in"), []);

  async function press() {
    if (busy || !token) return;
    setBusy(true);
    setError(null);
    try {
      const { age_ok } = await signIn(token);
      goTo(age_ok ? "/settings" : "/welcome");
    } catch (failure) {
      setError(messageFrom(failure));
      setBusy(false);
    }
  }

  return (
    <Page title="Ready when you are.">
      <div className="perch">
        <Bird />
      </div>
      <div className="panel">
        {token && (
          <button type="button" className="button" aria-disabled={busy} onClick={press}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        )}
        <p className="error" role="alert">
          {error}
        </p>
        {error && <a href="/">Request a new link</a>}
      </div>
    </Page>
  );
}
