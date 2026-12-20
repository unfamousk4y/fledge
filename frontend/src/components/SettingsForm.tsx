import { type FormEvent, useState } from "react";
import { type Company, hasStatus, type Me, messageFrom, saveSettings } from "../api";
import { type GoTo, SESSION_ENDED } from "../App";
import { CompanyPicker } from "./CompanyPicker";
import { Toggle } from "./Toggle";

type Status =
  | { name: "idle" }
  | { name: "saving" }
  | { name: "saved" }
  | { name: "failed"; message: string };

interface Props {
  me: Me;
  companies: Company[];
  goTo: GoTo;
}

export function SettingsForm({ me, companies, goTo }: Props) {
  // What's on screen. It reaches the server only when Save is pressed.
  const [draft, setDraft] = useState({
    alerts_on: me.alerts_on,
    all_companies: me.all_companies,
    // Leave out companies Fledge stopped watching: the server would refuse them.
    companies: me.companies.filter((token) => companies.some((c) => c.token === token)),
    hide_advanced_degrees: me.hide_advanced_degrees,
    include_unclear_location: me.include_unclear_location,
  });
  const [status, setStatus] = useState<Status>({ name: "idle" });

  const saving = status.name === "saving";
  const noneChosen = !draft.all_companies && draft.companies.length === 0;

  function change(part: Partial<typeof draft>) {
    // Locked while saving, so "Saved." always matches what's on screen.
    if (saving) return;
    setDraft({ ...draft, ...part });
    setStatus({ name: "idle" }); // "Saved." is no longer true
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || noneChosen) return;
    setStatus({ name: "saving" });
    const { companies: chosen, ...rest } = draft;
    try {
      // With "All companies" on, leave the stored list alone.
      await saveSettings(draft.all_companies ? rest : { ...rest, companies: chosen });
      setStatus({ name: "saved" });
    } catch (error) {
      if (hasStatus(error, 401)) goTo("/", SESSION_ENDED);
      else setStatus({ name: "failed", message: messageFrom(error) });
    }
  }

  return (
    <form onSubmit={save}>
      <div className="panel">
        <Toggle
          label="Email alerts"
          hint="Get an email when a new role opens."
          checked={draft.alerts_on}
          onChange={(alerts_on) => change({ alerts_on })}
        />
      </div>
      <div className="panel">
        <Toggle
          label="All companies"
          hint={
            draft.all_companies
              ? "Turn this off to pick companies."
              : "Fledge watches only the ones you choose."
          }
          checked={draft.all_companies}
          onChange={(all_companies) => change({ all_companies })}
        />
        {!draft.all_companies && (
          <CompanyPicker
            companies={companies}
            chosen={draft.companies}
            onChange={(chosen) => change({ companies: chosen })}
          />
        )}
      </div>
      <div className="panel">
        <Toggle
          label="Hide roles that need a master's or PhD"
          checked={draft.hide_advanced_degrees}
          onChange={(hide_advanced_degrees) => change({ hide_advanced_degrees })}
        />
        <Toggle
          label="Include roles with an unclear location"
          hint="Some postings don't say if they're in the US."
          checked={draft.include_unclear_location}
          onChange={(include_unclear_location) => change({ include_unclear_location })}
        />
      </div>
      <button
        type="submit"
        className="button"
        aria-disabled={saving || noneChosen}
        aria-describedby="save-status"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      <p id="save-status" className="save-status" role="status">
        {noneChosen && "Choose at least one company to save."}
        {status.name === "saved" && "Saved."}
        {status.name === "failed" && <span className="error">{status.message}</span>}
      </p>
    </form>
  );
}
