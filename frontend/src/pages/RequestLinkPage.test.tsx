import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RequestLinkPage } from "./RequestLinkPage";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

function setUp(fetchMock: typeof fetch) {
  const fetchSpy = vi.fn(fetchMock);
  vi.stubGlobal("fetch", fetchSpy);
  render(<RequestLinkPage />);
  return {
    fetchSpy,
    user: userEvent.setup(),
    input: screen.getByLabelText("Email address"),
    button: screen.getByRole("button"),
  };
}

describe("RequestLinkPage", () => {
  it("sends the trimmed address and shows the server's message", async () => {
    const { fetchSpy, user, input } = setUp(async () => json(202, { message: "On its way." }));
    await user.type(input, "  kim@example.com {Enter}");

    const heading = await screen.findByRole("heading", { name: "Check your inbox." });
    expect(heading).toHaveFocus();
    expect(screen.getByText("On its way.")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith("/api/auth/request-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "kim@example.com" }),
    });
  });

  it("asks for an address without calling the server when the box is empty", async () => {
    const { fetchSpy, user, input, button } = setUp(async () => json(202, {}));
    await user.click(button);

    expect(screen.getByRole("alert")).toHaveTextContent("Enter your email address.");
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription("Enter your email address.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ignores a second press while the first is being sent", async () => {
    let finish: (response: Response) => void = () => undefined;
    const { fetchSpy, user, input, button } = setUp(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await user.type(input, "kim@example.com");
    await user.click(button);
    expect(button).toHaveTextContent("Sending…");
    await user.click(button);

    expect(fetchSpy).toHaveBeenCalledOnce();
    finish(json(202, { message: "On its way." }));
    await screen.findByText("On its way.");
  });

  it.each([
    [429, { detail: "Too many requests." }, "Too many requests."],
    [422, { detail: [{ msg: "technical" }] }, "Something went wrong on our side."],
    [500, { detail: "stack trace" }, "Something went wrong on our side."],
  ])("shows a readable message for a %i and keeps the address", async (status, body, shown) => {
    const { user, input } = setUp(async () => json(status, body));
    await user.type(input, "kim@example.com{Enter}");

    expect(await screen.findByText(shown, { exact: false })).toBeVisible();
    expect(input).toHaveValue("kim@example.com");
    expect(input).toBeInvalid();
  });

  it("says so when the server can't be reached", async () => {
    const { user, input } = setUp(async () => {
      throw new TypeError("Failed to fetch");
    });
    await user.type(input, "kim@example.com{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach Fledge.");
  });

  it("goes back to the form to use another address", async () => {
    const { user, input } = setUp(async () => json(202, { message: "On its way." }));
    await user.type(input, "kim@example.com{Enter}");
    await user.click(await screen.findByRole("button", { name: "Use a different address" }));

    expect(screen.getByLabelText("Email address")).toBeVisible();
  });
});
