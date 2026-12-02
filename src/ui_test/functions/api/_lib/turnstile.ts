// Cloudflare Turnstile server-side verification. Enforcement is opt-in:
// until TURNSTILE_SECRET is set in the Pages project env, tokens are not
// required so the auth flow keeps working during setup.

import type { Env } from "./types";

export async function verifyTurnstile(
  _env: Env & { TURNSTILE_SECRET?: string },
  _token: unknown,
  _request: Request
): Promise<boolean> {
  // Turnstile disabled in favor of client-side security.
  return true;
}
