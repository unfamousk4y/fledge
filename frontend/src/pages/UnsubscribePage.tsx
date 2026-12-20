import { useState } from "react";
import { messageFrom, turnAlertsOff, undoAlertsOff } from "../api";
import { Bird } from "../components/Bird";
import { Page } from "../components/Page";
import { tokenFromAddress } from "../linkToken";

type Alerts = "unchanged" | "off" | "back on";

const TEXT: Record<Alerts, { title: string; detail: string }> = {
  unchanged: {
    title: "Stop the alerts?",
    detail: "You won't get any more job alerts from Fledge. Your account and settings stay.",
  },
  off: { title: "Alerts are off.", detail: "Changed your mind? You can turn them back on." },
  "back on": { title: "Alerts are back on.", detail: "We'll email you when a new role opens." },
};

/** Works without signing in: the token in the emailed link can switch alerts
 * off and on, and nothing else. It waits for a press because email scanners
 * open links. Unlike a sign-in link it works more than once, so the token stays
 * in the address bar and the page survives a reload. */
export function UnsubscribePage() {
  const [token] = useState(tokenFromAddress);
  const [alerts, setAlerts] = useState<Alerts>("unchanged");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return (
      <Page title={TEXT.unchanged.title}>
        <div className="panel">
          <p>This unsubscribe link is incomplete. Open it from your email again.</p>
          <a href="/settings">Change my settings instead</a>
        </div>
      </Page>
    );
  }

  const off = alerts === "off";

  async function press() {
    if (busy || !token) return;
    setBusy(true);
    setError(null);
    try {
      await (off ? undoAlertsOff(token) : turnAlertsOff(token));
      setAlerts(off ? "back on" : "off");
    } catch (failure) {
      setError(messageFrom(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={TEXT[alerts].title}>
      <div className="perch">
        <Bird />
      </div>
      <div className="panel">
        <p>{TEXT[alerts].detail}</p>
        <button type="button" className="button" aria-disabled={busy} onClick={press}>
          {busy ? "One moment…" : off ? "Undo" : "Turn off alerts"}
        </button>
        <p className="error" role="alert">
          {error}
        </p>
        <a href="/settings">
          {off ? "Change settings or delete my account" : "Change my settings instead"}
        </a>
      </div>
    </Page>
  );
}
