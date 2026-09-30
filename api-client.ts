/**
 * How this app's own pages call this app's own `/api/*` routes: the session
 * cookie, plus the CSRF header the BFF requires on a credentialed request.
 * Browser-safe — nothing here imports server code, and no token ever reaches
 * it. The tenant calls those routes relay are in `udibo/tenant-api.ts`.
 *
 * @module
 */

/** What an API route answered: its status, and the parsed body or `null`. */
export interface ApiAnswer {
  status: number;
  body: unknown;
}

/**
 * Calls this app's API as the signed-in person. The `x-csrf` header is not
 * decoration: the BFF refuses a cookie-carrying request without it, which is
 * what keeps another site's form from spending this session.
 */
export async function callApi(
  path: string,
  init?: RequestInit,
): Promise<ApiAnswer> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: { "x-csrf": "1", ...init?.headers },
  });
  return {
    status: response.status,
    body: await response.json().catch(() => null),
  };
}

/** The stable `error` code a refused answer from `/api` carries, or `null`. */
export function errorCodeOf(body: unknown): string | null {
  const code = (body as { error?: unknown } | null)?.error;
  return typeof code === "string" ? code : null;
}

/**
 * The sentence a person reads for a refused document write, from the stable
 * code `/api` answers with rather than from its diagnostic `detail`.
 */
export function problemFor(body: unknown, fallback: string): string {
  switch (errorCodeOf(body)) {
    case "forbidden":
      return "You can view this document but not edit it.";
    case "not_found":
      return "This document is no longer available.";
    case "invalid_request":
      return "Enter some text before saving.";
    default:
      return fallback;
  }
}
