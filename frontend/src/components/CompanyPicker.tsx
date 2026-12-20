import { useState } from "react";
import type { Company } from "../api";

interface Props {
  companies: Company[];
  chosen: string[]; // tokens
  onChange: (chosen: string[]) => void;
}

export function CompanyPicker({ companies, chosen, onChange }: Props) {
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const matches = companies.filter((c) => c.name.toLowerCase().includes(wanted));

  function toggle(token: string, on: boolean) {
    onChange(on ? [...chosen, token] : chosen.filter((t) => t !== token));
  }

  if (companies.length === 0) {
    return <p className="picker-empty">There are no companies to choose from yet.</p>;
  }
  return (
    <fieldset className="picker">
      <legend>Companies to watch ({chosen.length} chosen)</legend>
      <label htmlFor="company-search">Search companies</label>
      <input
        id="company-search"
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          // Enter in a text box submits the form, which would save too early.
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      <p className="picker-empty" role="status">
        {matches.length === 0 && `No company matches “${search.trim()}”.`}
      </p>
      <ul>
        {matches.map((company) => (
          <li key={company.token}>
            <label>
              <input
                type="checkbox"
                checked={chosen.includes(company.token)}
                onChange={(event) => toggle(company.token, event.target.checked)}
              />
              {company.name}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
