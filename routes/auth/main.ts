/**
 * The BFF's browser-facing endpoints, mounted at `/auth/*`:
 * `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session`.
 *
 * The React app never calls the tenant's authorization server directly — it
 * goes through these. `/auth/login` starts the authorization-code flow against
 * the endpoints discovery resolved for the tenant; `/auth/callback` exchanges
 * the code server-side and opens the session; `/auth/session` reports who is
 * signed in, with the `permissions` claim their credential carries and the
 * organization it names; `/auth/logout` clears the session.
 *
 * @module
 */

import { bff } from "@/oauth2/server.ts";

export default bff.routes();
