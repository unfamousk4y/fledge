// Every call to the Fledge API goes through `request`, so errors look the same
// everywhere: an ApiError whose message can be shown to the person as is.

export class ApiError extends Error {
  readonly status: number; // 0 = the server couldn't be reached

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const UNREACHABLE = "We couldn't reach Fledge. Check your connection and try again.";
const UNEXPECTED = "Something went wrong on our side. Please try again in a minute.";

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, UNREACHABLE);
  }
  if (!response.ok) throw new ApiError(response.status, await errorMessage(response));
  if (response.status === 204) return undefined;
  try {
    return await response.json();
  } catch {
    throw new ApiError(response.status, UNEXPECTED);
  }
}

/** The API explains expected problems in `detail`. Anything else (a crash page,
 * a validation list) isn't written for people, so show a general message. */
async function errorMessage(response: Response): Promise<string> {
  if (response.status >= 500) return UNEXPECTED;
  try {
    const { detail } = (await response.json()) as { detail?: unknown };
    return typeof detail === "string" ? detail : UNEXPECTED;
  } catch {
    return UNEXPECTED;
  }
}

/** The answer is the same whether or not the address is invited. */
export async function requestLink(email: string): Promise<string> {
  const { message } = (await request("POST", "/auth/request-link", { email })) as {
    message: string;
  };
  return message;
}

export interface Me {
  email: string;
  age_ok: boolean;
  alerts_on: boolean;
  all_companies: boolean;
  companies: string[]; // board tokens, e.g. "stripe"
  hide_advanced_degrees: boolean;
  include_unclear_location: boolean;
}

export interface Company {
  token: string;
  name: string;
}

/** Fields left out stay as they are. */
export type SettingsChange = Partial<Omit<Me, "email" | "age_ok">>;

export async function signIn(token: string): Promise<{ age_ok: boolean }> {
  return (await request("POST", "/auth/sign-in", { token })) as { age_ok: boolean };
}

/** Throws a 403 ApiError if the person is too young (their account is then gone). */
export async function answerAge(birthYear: number): Promise<void> {
  await request("POST", "/auth/age", { birth_year: birthYear });
}

export async function signOut(): Promise<void> {
  await request("POST", "/auth/sign-out");
}

export async function getMe(): Promise<Me> {
  return (await request("GET", "/me")) as Me;
}

export async function getCompanies(): Promise<Company[]> {
  return (await request("GET", "/companies")) as Company[];
}

export async function saveSettings(change: SettingsChange): Promise<void> {
  await request("PATCH", "/me/settings", change);
}

export async function deleteAccount(): Promise<void> {
  await request("DELETE", "/me");
}

export async function turnAlertsOff(unsubscribeToken: string): Promise<void> {
  await request("POST", `/unsubscribe/${encodeURIComponent(unsubscribeToken)}`);
}

export async function undoAlertsOff(unsubscribeToken: string): Promise<void> {
  await request("POST", `/unsubscribe/${encodeURIComponent(unsubscribeToken)}/undo`);
}

/** The message to show for a failed call. Anything that isn't an ApiError is a
 * bug in our own code, so it's thrown on to the browser console. */
export function messageFrom(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  throw error;
}

export function hasStatus(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}
