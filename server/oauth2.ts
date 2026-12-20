/**
 * Wires this app to your tenant: a confidential OAuth2 client that discovers
 * the tenant's endpoints, the backend-for-frontend that owns the browser
 * session cookie (tokens never reach the browser), and a resource server that
 * validates the session's access token by introspection.
 *
 * The `permissions` claim is projected so `/api/me` can show what a credential
 * carries. Nothing authorizes from it: every decision this app makes is about
 * one document or one project, and `server/tenant-api.ts` asks the tenant those.
 *
 * @module
 */

import { DirectClient, MemoryDiscoveryCache } from "@udibo/oauth2/client";
import { HonoBff } from "@udibo/oauth2/hono/bff";
import { HonoResourceServer } from "@udibo/oauth2/hono/resource-server";
import type { HonoResourceServerVariables } from "@udibo/oauth2/hono/resource-server";
import { IntrospectionTokenReader } from "@udibo/oauth2/server/resource";

import { REALM } from "../app/brand.ts";
import type { Config } from "./config.ts";
import type { Database } from "./db/client.ts";
import { pendingSignInStorage } from "./pending-sign-ins.ts";
import { DatabaseSessionStore } from "./session-store.ts";

/** The signed-in person as this app sees them, projected from introspection. */
export interface TenantUser {
  id: string;
  username?: string;
  /** The `permissions` claim, resolved for the scope the credential names. */
  permissions: string[];
  /** The active organization's id, absent when none is active. */
  organizationId?: string;
  /** The active organization's handle, absent when none is active. */
  organizationSlug?: string;
}

/** The OAuth2 client a token was issued to. */
export interface TenantClient {
  id: string;
}

/** The Hono variables a protected route reads its caller from. */
export interface ProtectedEnv {
  Variables: HonoResourceServerVariables<{ client: TenantClient; user: TenantUser }>;
}

/** The authentication pieces {@linkcode createAuth} builds. */
export interface Auth {
  bff: HonoBff;
  resourceServer: HonoResourceServer<{ client: TenantClient; user: TenantUser }>;
}

// At your tenant's limits (500 permissions of 120 characters, 500 tenant-wide roles of 100) an introspection answer reaches about 165 KB.
const MAX_INTROSPECTION_BYTES = 256 * 1024;

function strings(claim: unknown): string[] {
  return Array.isArray(claim) ? claim.filter((entry) => typeof entry === "string") : [];
}

function string(claim: unknown): string | undefined {
  return typeof claim === "string" ? claim : undefined;
}

/**
 * The client, session and token validation for `config`, keeping sessions in
 * `db`. Introspection is one round trip per API request; cache it or validate
 * the tenant's JWTs locally if that cost matters to you.
 *
 * A token with no `sub` projects no user. The tenant omits `sub` for a
 * `client_credentials` token, which is how `server/api.ts` tells a machine
 * credential from a person; against another issuer, read the grant type.
 *
 * `/auth/login?organization=<slug>` signs in acting in that organization; the
 * tenant refuses one the person cannot act in, which lands back on the home
 * page with a notice.
 */
export function createAuth(config: Config, db: Database): Auth {
  const tokenReader = new IntrospectionTokenReader<{ client: TenantClient; user: TenantUser }>({
    introspectionEndpoint: `${config.issuer}/api/oauth2/introspect`,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    maxResponseBytes: MAX_INTROSPECTION_BYTES,
    getClient: (data) => ({ id: data.client_id ?? "" }),
    getUser: (data) =>
      data.sub
        ? {
            id: data.sub,
            username: string(data.username),
            permissions: strings(data.permissions),
            organizationId: string(data.org_id),
            organizationSlug: string(data.org_slug),
          }
        : undefined,
  });

  const resourceServer = new HonoResourceServer<{ client: TenantClient; user: TenantUser }>({
    resolve: () => ({ services: { tokenService: tokenReader } }),
    realm: REALM,
  });

  const bff = new HonoBff({
    client: new DirectClient({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: `${config.appOrigin}/auth/callback`,
      issuer: config.issuer,
      discoveryCache: new MemoryDiscoveryCache(),
    }),
    resourceServer,
    sessionStore: new DatabaseSessionStore({ db, secrets: config.sessionSecrets }),
    authRequestStorage: pendingSignInStorage({
      secrets: config.sessionSecrets,
      secure: config.appOrigin.startsWith("https:"),
    }),
    defaultReturnTo: "/projects",
    forwardedParams: ["organization"],
    onCallbackError: (c) => c.redirect("/?sign-in=failed"),
    scope: "openid profile email",
    resolveUser: async (tokens, idTokenClaims) => {
      const token = await tokenReader.getToken(tokens.accessToken.expose());
      if (!token?.user) return null;
      return {
        sub: token.user.id,
        name: string(idTokenClaims?.name) ?? token.user.username,
        username: token.user.username,
        permissions: token.user.permissions,
        organizationId: token.user.organizationId,
        organizationSlug: token.user.organizationSlug,
      };
    },
    // SameSite=Strict is withheld on the cross-site redirect chain back from the tenant, which lands on a guarded page.
    cookie: { secure: config.appOrigin.startsWith("https:"), sameSite: "Lax" },
  });

  return { bff, resourceServer };
}
