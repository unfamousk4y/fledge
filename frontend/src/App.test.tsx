// Every page except the start page's form (see RequestLinkPage.test.tsx), through
// the whole app, with a fake server.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Me } from "./api";
import { App } from "./App";

const ME: Me = {
  email: "kim@example.com",
  age_ok: true,
  alerts_on: true,
  all_companies: true,
  companies: [],
  hide_advanced_degrees: true,
  include_unclear_location: true,
};
const COMPANIES = [
  { token: "figma", name: "Figma" },
  { token: "stripe", name: "Stripe" },
];

type Reply = [status: number, body?: unknown] | "unreachable" | Promise<[number, unknown]>;
const NOT_SIGNED_IN: Reply = [401, { detail: "Not signed in." }];

/** Opens the app at an address. `replies` maps "METHOD /path" to the fake
 * server's answer; calling anything not listed fails the test. */
function open(address: string, replies: Record<string, Reply>) {
  window.history.replaceState(null, "", address);
  const calls: { call: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const call = `${init.method} ${url.replace(/^\/api/, "")}`;
    calls.push({ call, body: init.body ? JSON.parse(init.body as string) : undefined });
    const reply = replies[call];
    if (!reply) throw new Error(`unexpected call: ${call}`);
    if (reply === "unreachable") throw new TypeError("Failed to fetch");
    const [status, body] = await reply;
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
  render(<App />);
  return {
    user: userEvent.setup(),
    replies,
    sent: (call: string) => calls.filter((c) => c.call === call).map((c) => c.body),
  };
}

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });

describe("start page", () => {
  it("sends signed-in people to settings", async () => {
    open("/", { "GET /me": [200, ME], "GET /companies": [200, COMPANIES] });
    expect(await heading("Your alerts.")).toHaveFocus();
    expect(window.location.pathname).toBe("/settings");
  });

  it("shows the form to everyone else", async () => {
    const { sent } = open("/", { "GET /me": NOT_SIGNED_IN });
    await waitFor(() => expect(sent("GET /me")).toHaveLength(1));
    expect(screen.getByLabelText("Email address")).toBeVisible();
  });
});

describe("sign-in link", () => {
  it("hides the secret and does nothing until the button is pressed", async () => {
    const { user, sent } = open("/sign-in#token=secret", {
      "POST /auth/sign-in": [200, { age_ok: false }],
      "GET /me": [200, { ...ME, age_ok: false }],
    });
    expect(window.location.href).not.toContain("secret");
    expect(sent("POST /auth/sign-in")).toEqual([]);

    await user.click(button("Sign in"));
    expect(await heading("One quick question.")).toBeVisible();
    expect(sent("POST /auth/sign-in")).toEqual([{ token: "secret" }]);
  });

  it("skips the age question for people who answered it before", async () => {
    const { user, sent } = open("/sign-in#token=t", {
      "POST /auth/sign-in": [200, { age_ok: true }],
      "GET /me": [200, ME],
      "GET /companies": [200, COMPANIES],
    });
    await user.click(button("Sign in"));
    expect(await heading("Your alerts.")).toBeVisible();
    expect(sent("GET /me")).toHaveLength(1); // straight there, not by way of the question
  });

  it("explains a used or expired link and offers a new one", async () => {
    const { user } = open("/sign-in#token=old", {
      "POST /auth/sign-in": [400, { detail: "This sign-in link is expired." }],
    });
    await user.click(button("Sign in"));
    expect(await screen.findByText("This sign-in link is expired.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Request a new link" })).toHaveAttribute("href", "/");
  });

  it("says so when the link has no token", () => {
    open("/sign-in", {});
    expect(screen.getByRole("alert")).toHaveTextContent("This sign-in link is incomplete.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("age question", () => {
  const asking = { "GET /me": [200, { ...ME, age_ok: false }] as Reply };

  it("needs a year, then continues to settings", async () => {
    const { user, sent, replies } = open("/welcome", {
      ...asking,
      "POST /auth/age": [200, ME],
      "GET /companies": [200, COMPANIES],
    });
    const year = await screen.findByLabelText("What year were you born?");
    await user.click(button("Continue"));
    expect(year).toHaveAccessibleDescription("Choose a year.");
    expect(year).toHaveFocus();
    expect(sent("POST /auth/age")).toEqual([]);

    replies["GET /me"] = [200, ME];
    await user.selectOptions(year, "2004");
    await user.click(button("Continue"));
    expect(await heading("Your alerts.")).toBeVisible();
    expect(screen.getByText(/You're in/)).toBeVisible();
    expect(sent("POST /auth/age")).toEqual([{ birth_year: 2004 }]);
  });

  it("offers nothing more to someone too young", async () => {
    const { user } = open("/welcome", {
      ...asking,
      "POST /auth/age": [403, { detail: "Sorry, not yet." }],
    });
    await user.selectOptions(await screen.findByLabelText("What year were you born?"), "2020");
    await user.click(button("Continue"));
    expect(await heading("That's all for now.")).toHaveFocus();
    expect(screen.getByText("Sorry, not yet.")).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("doesn't mention an age limit before the answer", async () => {
    open("/welcome", asking);
    await screen.findByLabelText("What year were you born?");
    expect(screen.getByRole("main")).not.toHaveTextContent(/\b13\b|old enough|too young|at least/i);
  });

  it("sends people who aren't signed in to the start page", async () => {
    open("/welcome", { "GET /me": NOT_SIGNED_IN });
    expect(await screen.findByText("Sign in to continue.")).toBeVisible();
  });
});

describe("settings", () => {
  function openSettings(me: Partial<Me> = {}, more: Record<string, Reply> = {}) {
    return open("/settings", {
      "GET /me": [200, { ...ME, ...me }],
      "GET /companies": [200, COMPANIES],
      "PATCH /me/settings": [200, ME],
      ...more,
    });
  }
  const toggle = (name: string) => screen.findByRole("switch", { name });

  it("shows what's stored and saves only on Save", async () => {
    const { user, sent } = openSettings({ hide_advanced_degrees: false });
    expect(await toggle("Email alerts")).toBeChecked();
    expect(await toggle("Hide roles that need a master's or PhD")).not.toBeChecked();

    await user.click(await toggle("Email alerts"));
    expect(sent("PATCH /me/settings")).toEqual([]);
    await user.click(button("Save"));
    expect(await screen.findByText("Saved.")).toBeVisible();
    expect(sent("PATCH /me/settings")).toEqual([
      {
        alerts_on: false,
        all_companies: true,
        hide_advanced_degrees: false,
        include_unclear_location: true,
      },
    ]);

    await user.click(await toggle("Email alerts"));
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("won't save until a company is chosen", async () => {
    const { user, sent } = openSettings();
    await user.click(await toggle("All companies"));
    const save = button("Save");
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription("Choose at least one company to save.");
    await user.click(save);
    expect(sent("PATCH /me/settings")).toEqual([]);

    await user.click(screen.getByRole("checkbox", { name: "Stripe" }));
    await user.click(save);
    await screen.findByText("Saved.");
    expect(sent("PATCH /me/settings")).toMatchObject([
      { all_companies: false, companies: ["stripe"] },
    ]);
  });

  it("searches companies and keeps hidden choices", async () => {
    const { user, sent } = openSettings({ all_companies: false, companies: ["figma"] });
    const search = await screen.findByLabelText("Search companies");
    await user.type(search, "STR{Enter}");
    expect(sent("PATCH /me/settings")).toEqual([]); // Enter in the search box doesn't save
    expect(screen.queryByRole("checkbox", { name: "Figma" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Stripe" }));
    expect(screen.getByText("Companies to watch (2 chosen)")).toBeVisible();

    await user.type(search, "zzz");
    expect(screen.getByText("No company matches “STRzzz”.")).toBeVisible();
    await user.click(button("Save"));
    await screen.findByText("Saved.");
    expect(sent("PATCH /me/settings")).toMatchObject([{ companies: ["figma", "stripe"] }]);
  });

  it("drops a stored company that Fledge no longer watches", async () => {
    openSettings({ all_companies: false, companies: ["gone"] });
    expect(await screen.findByText("Choose at least one company to save.")).toBeVisible();
  });

  it("handles an empty company list", async () => {
    openSettings({ all_companies: false }, { "GET /companies": [200, []] });
    expect(await screen.findByText(/no companies to choose from/)).toBeVisible();
  });

  it("ignores changes and a second press while saving", async () => {
    let finish: (reply: [number, unknown]) => void = () => undefined;
    const slow = new Promise<[number, unknown]>((resolve) => (finish = resolve));
    const { user, sent } = openSettings({}, { "PATCH /me/settings": slow });
    const alerts = await toggle("Email alerts");
    await user.click(button("Save"));
    await user.click(alerts);
    await user.click(button("Saving…"));
    expect(alerts).toBeChecked();
    finish([200, ME]);
    await screen.findByText("Saved.");
    expect(sent("PATCH /me/settings")).toHaveLength(1);
  });

  it("keeps the changes on screen when saving fails", async () => {
    const { user } = openSettings({}, { "PATCH /me/settings": "unreachable" });
    await user.click(await toggle("Email alerts"));
    await user.click(button("Save"));
    expect(await screen.findByText(/couldn't reach Fledge/)).toBeVisible();
    expect(await toggle("Email alerts")).not.toBeChecked();
  });

  it("asks to sign in again when the session ended", async () => {
    const { user } = openSettings({}, { "PATCH /me/settings": NOT_SIGNED_IN });
    await toggle("Email alerts");
    await user.click(button("Save"));
    expect(await screen.findByText(/Your session has ended/)).toBeVisible();
    expect(screen.getByLabelText("Email address")).toBeVisible();
  });

  it("can retry when loading fails", async () => {
    const { user, replies } = openSettings({}, { "GET /me": [500, "crash"] });
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("alert");
    replies["GET /me"] = [200, ME];
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await toggle("Email alerts")).toBeVisible();
  });

  it("sends people who haven't answered the age question there", async () => {
    openSettings({ age_ok: false });
    expect(await heading("One quick question.")).toBeVisible();
  });

  it("signs out", async () => {
    const { user } = openSettings({}, { "POST /auth/sign-out": [204] });
    await toggle("Email alerts");
    await user.click(button("Sign out"));
    expect(await screen.findByText("You're signed out.")).toBeVisible();
  });

  it("deletes only after a second, explicit press", async () => {
    const { user, sent } = openSettings({}, { "DELETE /me": [204] });
    await toggle("Email alerts");
    await user.click(button("Delete my account"));
    expect(screen.getByText(/can't be undone/)).toHaveFocus();
    await user.click(button("Keep my account"));
    expect(button("Delete my account")).toHaveFocus();
    expect(sent("DELETE /me")).toEqual([]);

    await user.click(button("Delete my account"));
    await user.click(button("Delete for good"));
    expect(await screen.findByText("Your account has been deleted.")).toBeVisible();
    expect(sent("DELETE /me")).toHaveLength(1);
  });

  it("says so when deleting fails, and stays on the page", async () => {
    const { user } = openSettings({}, { "DELETE /me": [500, "crash"] });
    await toggle("Email alerts");
    await user.click(button("Delete my account"));
    await user.click(button("Delete for good"));
    const account = screen.getByRole("region", { name: "Account" });
    expect(await within(account).findByText(/Something went wrong/)).toBeVisible();
  });
});

describe("unsubscribe", () => {
  it("waits for a press, then can undo", async () => {
    const { user, sent } = open("/unsubscribe#token=a%2Fb", {
      "POST /unsubscribe/a%2Fb": [200, { alerts_on: false }],
      "POST /unsubscribe/a%2Fb/undo": [200, { alerts_on: true }],
    });
    expect(sent("POST /unsubscribe/a%2Fb")).toEqual([]);
    await user.click(button("Turn off alerts"));
    expect(await heading("Alerts are off.")).toHaveFocus();
    expect(screen.getByRole("link", { name: /delete my account/ })).toHaveAttribute(
      "href",
      "/settings",
    );
    await user.click(button("Undo"));
    expect(await heading("Alerts are back on.")).toBeVisible();
    expect(sent("POST /unsubscribe/a%2Fb")).toHaveLength(1);
    expect(sent("POST /unsubscribe/a%2Fb/undo")).toHaveLength(1);
  });

  it("doesn't claim success for a bad link", async () => {
    const { user } = open("/unsubscribe#token=bad", {
      "POST /unsubscribe/bad": [404, { detail: "This unsubscribe link isn't valid." }],
    });
    await user.click(button("Turn off alerts"));
    expect(await screen.findByText("This unsubscribe link isn't valid.")).toBeVisible();
    expect(await heading("Stop the alerts?")).toBeVisible();
  });

  it("explains a link without a token", () => {
    open("/unsubscribe", {});
    expect(screen.getByText(/link is incomplete/)).toBeVisible();
  });
});

it("has a page for unknown addresses", () => {
  open("/nope", {});
  expect(screen.getByRole("link", { name: "Go to the start page" })).toBeVisible();
});
