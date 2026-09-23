/**
 * The `BffClient` the React app uses. Kept in its own module with no
 * server-side imports so it is safe to pull into the client bundle. The
 * browser never sees a token — it talks to the same-origin `/auth/*` endpoints
 * with the session cookie.
 *
 * @module
 */

import { BffClient } from "@udibo/oauth2/client";

/**
 * Same-origin BFF client. `BffClient` resolves three paths, defaulting to
 * `/auth/login`, `/auth/logout` and `/auth/session`. `/auth/callback` is not
 * among them: the callback is a server route `HonoBff.routes()` mounts, and the
 * browser only ever arrives there by redirect from the tenant.
 */
export const browserClient: BffClient = new BffClient();
