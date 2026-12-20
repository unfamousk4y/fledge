import { useEffect, useState } from "react";
import { type Company, getCompanies, getMe, hasStatus, type Me, messageFrom } from "../api";
import type { GoTo } from "../App";
import { AccountActions } from "../components/AccountActions";
import { LoadFailed } from "../components/LoadFailed";
import { Notice } from "../components/Notice";
import { Page } from "../components/Page";
import { SettingsForm } from "../components/SettingsForm";

type Load =
  | { name: "loading" }
  | { name: "failed"; message: string }
  | { name: "ready"; me: Me; companies: Company[] };

export function SettingsPage({ goTo, notice }: { goTo: GoTo; notice?: string | undefined }) {
  const [load, setLoad] = useState<Load>({ name: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let left = false; // the page was left before the answer arrived
    Promise.all([getMe(), getCompanies()]).then(
      ([me, companies]) => {
        if (left) return;
        if (me.age_ok) setLoad({ name: "ready", me, companies });
        else goTo("/welcome");
      },
      (error: unknown) => {
        if (left) return;
        if (hasStatus(error, 401)) goTo("/", "Sign in to continue.");
        else setLoad({ name: "failed", message: messageFrom(error) });
      },
    );
    return () => {
      left = true;
    };
  }, [goTo, attempt]);

  function retry() {
    setLoad({ name: "loading" });
    setAttempt(attempt + 1);
  }

  return (
    <Page title="Your alerts.">
      <Notice text={notice} />
      {load.name === "loading" && <p role="status">Loading your settings…</p>}
      {load.name === "failed" && <LoadFailed message={load.message} onRetry={retry} />}
      {load.name === "ready" && (
        <>
          <SettingsForm me={load.me} companies={load.companies} goTo={goTo} />
          <AccountActions email={load.me.email} goTo={goTo} />
        </>
      )}
    </Page>
  );
}
