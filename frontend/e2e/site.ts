// Shared steps for the browser tests.
import { AxeBuilder } from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";

const MAILPIT = "http://127.0.0.1:8025/api/v1";

interface Mail {
  ID: string;
  Text: string;
  HTML: string;
}

/** `email`: a fresh, invited address. Every test also fails on script errors and
 * on anything the Content Security Policy blocks. */
export const test = base.extend<{ email: string; noScriptErrors: undefined }>({
  email: async ({ request }, use, info) => {
    const email = `e2e-${info.project.name}-${crypto.randomUUID()}@example.com`;
    expect((await request.post(`/e2e/invite/${email}`)).ok()).toBe(true);
    await use(email);
  },
  noScriptErrors: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(String(error)));
      page.on("console", (message) => {
        // Expected refusals (401, 400...) are also logged as errors; skip those.
        const refusal = message.text().includes("Failed to load resource");
        if (message.type() === "error" && !refusal) problems.push(message.text());
      });
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** Waits for the newest email to an address with this subject. */
export async function readEmail(to: string, subject: string): Promise<Mail> {
  let mail: Mail | undefined;
  await expect(async () => {
    const query = encodeURIComponent(`to:"${to}" subject:"${subject}"`);
    const found = (await (await fetch(`${MAILPIT}/search?query=${query}`)).json()) as {
      messages: { ID: string }[];
    };
    const newest = found.messages[0];
    if (!newest) throw new Error(`no "${subject}" email to ${to} yet`);
    mail = (await (await fetch(`${MAILPIT}/message/${newest.ID}`)).json()) as Mail;
  }).toPass({ timeout: 10_000 });
  if (!mail) throw new Error("unreachable");
  return mail;
}

export function linkIn(mail: Mail, path: string): string {
  const link = mail.Text.match(/https:\/\/localhost:8443\S+/g)?.find((l) => l.includes(path));
  if (!link) throw new Error(`no ${path} link in the email`);
  return link;
}

/** Start page → email → the page the link opens. Returns the link. */
export async function openSignInLink(page: Page, email: string): Promise<string> {
  await page.goto("/");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  const link = linkIn(await readEmail(email, "Your Fledge sign-in link"), "/sign-in#");
  await page.goto(link);
  return link;
}

export async function signInAsAdult(page: Page, email: string): Promise<void> {
  await openSignInLink(page, email);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("What year were you born?").selectOption("2004");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your alerts." })).toBeVisible();
}

/** No automatic accessibility findings, in light and dark, and no sideways scrolling. */
export async function expectAccessible(page: Page): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).analyze();
    const summary = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
    expect(summary, colorScheme).toEqual([]);
  }
  const tooWide = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(tooWide, "page scrolls sideways").toBe(false);
}
