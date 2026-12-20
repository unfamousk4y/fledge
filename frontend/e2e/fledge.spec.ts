import { expect, expectAccessible, linkIn, openSignInLink, readEmail, signInAsAdult, test } from "./site";

test("the start page explains a mistyped address", async ({ page }) => {
  await page.goto("/");
  await expectAccessible(page);
  await page.getByLabel("Email address").fill("not-an-email");
  await page.keyboard.press("Enter");
  await expect(page.getByText("That doesn't look like an email address.")).toBeVisible();
  await expectAccessible(page);
});

test("from the emailed link to saved settings", async ({ page, email }) => {
  const link = await openSignInLink(page, email);
  await expect(page).toHaveURL("/sign-in"); // the secret is gone from the address bar
  await expectAccessible(page);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByLabel("What year were you born?")).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("What year were you born?").selectOption("2004");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByText("You're in.")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Email alerts" })).toBeChecked();
  await page.getByLabel("All companies").click();
  await expect(page.getByText("Choose at least one company to save.")).toBeVisible();
  await page.getByLabel("Search companies").fill("fig");
  await page.getByRole("checkbox", { name: "Figma" }).check();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  // Still signed in, and still saved, after loading the site again.
  await page.goto("/");
  await expect(page).toHaveURL("/settings");
  await expect(page.getByText("Companies to watch (1 chosen)")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Figma" })).toBeChecked();

  // The link worked once; a second use is refused.
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(/already used/)).toBeVisible();
  await expectAccessible(page);
});

test("the session cookie is hidden from scripts and HTTPS-only", async ({ page, context, email }) => {
  await signInAsAdult(page, email);
  const cookie = (await context.cookies()).find((c) => c.name === "fledge_session");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax" });
  expect(await page.evaluate(() => document.cookie)).toBe("");
});

test("signing out ends the session", async ({ page, email }) => {
  await signInAsAdult(page, email);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("You're signed out.")).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByText("Sign in to continue.")).toBeVisible();
});

test("someone too young is refused and can't try another year", async ({ page, email }) => {
  const link = await openSignInLink(page, email);
  await page.getByRole("button", { name: "Sign in" }).click();
  const year = String(new Date().getFullYear() - 10);
  await page.getByLabel("What year were you born?").selectOption(year);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "That's all for now." })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/welcome");
  await expect(page.getByText("Sign in to continue.")).toBeVisible();
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(/invalid, already used/)).toBeVisible();
});

test("unsubscribe from an alert email, undo, then unsubscribe", async ({ page, request, email }) => {
  await signInAsAdult(page, email);
  await request.post(`/e2e/send-alert/${email}`);
  const link = linkIn(await readEmail(email, "Fledge"), "/unsubscribe#");
  const alertsSwitch = page.getByRole("switch", { name: "Email alerts" });

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Stop the alerts?" })).toBeVisible();
  await expectAccessible(page);
  await page.goto("/settings");
  await expect(alertsSwitch).toBeChecked(); // opening the link changed nothing

  await page.goto(link);
  await page.getByRole("button", { name: "Turn off alerts" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("heading", { name: "Alerts are back on." })).toBeVisible();
  await page.goto("/settings");
  await expect(alertsSwitch).toBeChecked();

  await page.goto(link);
  await page.getByRole("button", { name: "Turn off alerts" }).click();
  await expect(page.getByRole("heading", { name: "Alerts are off." })).toBeVisible();
  await page.getByRole("link", { name: "Change settings or delete my account" }).click();
  await expect(alertsSwitch).not.toBeChecked();
});

test("a mail app that opens the one-click address gets the page", async ({ page }) => {
  await page.goto("/api/unsubscribe/some-token");
  await expect(page).toHaveURL("/unsubscribe#token=some-token");
  await page.getByRole("button", { name: "Turn off alerts" }).click();
  await expect(page.getByText("This unsubscribe link isn't valid.")).toBeVisible();
});

test("deleting the account, with the keyboard only", async ({ page, email, browserName }) => {
  // As on a Mac, Safari's engine reaches buttons with Option+Tab, not Tab.
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await signInAsAdult(page, email);
  const focused = page.locator(":focus");
  async function tabTo(name: string) {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press(tab);
      if ((await focused.count()) && (await focused.innerText()) === name) return;
    }
    throw new Error(`never reached "${name}" with Tab`);
  }
  await tabTo("Delete my account");
  await page.keyboard.press("Enter");
  await expect(focused).toContainText("can't be undone");
  await expectAccessible(page);
  await tabTo("Delete for good");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Your account has been deleted.")).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByText("Sign in to continue.")).toBeVisible();
});

test("an unknown address says so", async ({ page }) => {
  expect((await page.goto("/nope"))?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Nothing perched here." })).toBeVisible();
  await expectAccessible(page);
});
