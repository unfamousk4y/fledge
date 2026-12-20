import { useEffect, useRef, useState } from "react";
import { deleteAccount, hasStatus, messageFrom, signOut } from "../api";
import { type GoTo, SESSION_ENDED } from "../App";

/** Sign out and delete, kept apart from the settings form. */
export function AccountActions({ email, goTo }: { email: string; goTo: GoTo }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);

  // The button that was pressed disappears, so move focus to what replaced it.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) question.current?.focus();
    else if (wasConfirming.current) deleteButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  async function run(action: () => Promise<void>, notice: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      goTo("/", notice);
    } catch (failure) {
      if (hasStatus(failure, 401)) {
        goTo("/", SESSION_ENDED);
        return;
      }
      setError(messageFrom(failure));
      setBusy(false);
    }
  }

  return (
    <section className="account" aria-labelledby="account-heading">
      <h2 id="account-heading">Account</h2>
      <p>
        Signed in as <strong>{email}</strong>
      </p>
      <button
        type="button"
        className="link-button"
        aria-disabled={busy}
        onClick={() => run(signOut, "You're signed out.")}
      >
        Sign out
      </button>
      {confirming ? (
        <div className="panel">
          <p ref={question} tabIndex={-1}>
            Delete your account? Your email address, settings and alerts are erased right away. This
            can't be undone.
          </p>
          <button
            type="button"
            className="button danger"
            aria-disabled={busy}
            onClick={() => run(deleteAccount, "Your account has been deleted.")}
          >
            {busy ? "One moment…" : "Delete for good"}
          </button>
          <button
            type="button"
            className="link-button"
            aria-disabled={busy}
            onClick={() => !busy && setConfirming(false)}
          >
            Keep my account
          </button>
        </div>
      ) : (
        <button
          ref={deleteButton}
          type="button"
          className="link-button"
          aria-disabled={busy}
          onClick={() => !busy && setConfirming(true)}
        >
          Delete my account
        </button>
      )}
      <p className="error" role="alert">
        {error}
      </p>
    </section>
  );
}
