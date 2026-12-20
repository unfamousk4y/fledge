/** Reads the secret from links like /sign-in#token=abc. Browsers never send the
 * part after # to a server, so it stays out of logs. */
export function tokenFromAddress(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("token");
}
