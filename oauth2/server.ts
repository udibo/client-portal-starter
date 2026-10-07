/**
 * Wires this app to a Udibo Identity tenant. Server-only — never imported by the React
 * client bundle, which uses `oauth2/browser-client.ts` instead.
 *
 * Two pieces:
 *
 * 1. **An OAuth2 client + Hono BFF** — a confidential client that resolves the
 *    tenant's endpoints through RFC 8414 discovery
 *    (`{UDIBO_ISSUER}/.well-known/oauth-authorization-server`) and owns the
 *    browser session cookie. Tokens stay server-side — in the `sessions`
 *    table, sealed by `data/session-store.ts` under `SESSION_SECRET`, so a
 *    session survives a restart and every instance on the database honours
 *    the same cookie.
 * 2. **A resource server** — validates the session's access token by RFC 7662
 *    introspection, projecting the response into {@link TenantUser}.
 *
 * {@link TenantUser.permissions} is projected so the portal can *show* what a
 * credential carries. It is not what the portal authorizes with: every
 * decision this app makes is about one document or one project, and
 * `udibo/tenant-api.ts` asks the tenant those.
 *
 * @module
 */

import { DirectClient, MemoryDiscoveryCache } from "@udibo/oauth2/client";
import { HonoBff } from "@udibo/oauth2/hono/bff";
import { HonoResourceServer } from "@udibo/oauth2/hono/resource-server";
import { IntrospectionTokenReader } from "@udibo/oauth2/server/resource";

import { REALM } from "@/brand.ts";
import {
  APP_ORIGIN,
  SESSION_SECRETS,
  UDIBO_CLIENT_ID,
  UDIBO_CLIENT_SECRET,
  UDIBO_ISSUER,
} from "@/config.ts";
import { DatabaseSessionStore } from "@/data/session-store.ts";
import { db } from "@/db/mod.ts";

/** The signed-in person as this app sees them, projected from introspection. */
export interface TenantUser {
  id: string;
  username?: string;
  /** The `permissions` claim, resolved for the scope the credential names. */
  permissions: string[];
  /** The active organization's id, absent when none is active. */
  organizationId?: string;
  /** The active organization's stable handle, absent when none is active. */
  organizationSlug?: string;
}

/** The OAuth2 client identity on a token, projected from introspection. */
export interface TenantClient {
  id: string;
}

function stringsOf(claim: unknown): string[] {
  return Array.isArray(claim)
    ? claim.filter((entry) => typeof entry === "string")
    : [];
}

function stringOf(claim: unknown): string | undefined {
  return typeof claim === "string" ? claim : undefined;
}

/**
 * Validates access tokens against the tenant's introspection endpoint. One
 * round-trip per request — cache the result, or validate the tenant's JWTs
 * locally against its JWKS, if that cost matters in your deployment.
 */
export const tokenReader: IntrospectionTokenReader<TenantClient, TenantUser> =
  new IntrospectionTokenReader<TenantClient, TenantUser>({
    introspectionEndpoint: `${UDIBO_ISSUER}/api/oauth2/introspect`,
    clientId: UDIBO_CLIENT_ID,
    clientSecret: UDIBO_CLIENT_SECRET,
    getClient: (data) => ({ id: data.client_id ?? "" }),
    getUser: (data) =>
      data.sub
        ? {
          id: data.sub,
          username: stringOf(data.username),
          permissions: stringsOf(data.permissions),
          organizationId: stringOf(data.org_id),
          organizationSlug: stringOf(data.org_slug),
        }
        : undefined,
  });

const oauthClient = new DirectClient({
  clientId: UDIBO_CLIENT_ID,
  clientSecret: UDIBO_CLIENT_SECRET,
  redirectUri: `${APP_ORIGIN}/auth/callback`,
  issuer: UDIBO_ISSUER,
  discoveryCache: new MemoryDiscoveryCache(),
});

export const resourceServer = new HonoResourceServer<TenantClient, TenantUser>({
  resolve: () => ({ services: { tokenService: tokenReader } }),
  realm: REALM,
});

export const bff: HonoBff = new HonoBff({
  client: oauthClient,
  resourceServer,
  sessionStore: new DatabaseSessionStore({ db, secrets: SESSION_SECRETS }),
  defaultReturnTo: "/",
  scope: "openid profile email",
  resolveUser: async (tokens) => {
    const token = await tokenReader.getToken(tokens.accessToken);
    if (!token?.user) return null;
    return {
      sub: token.user.id,
      username: token.user.username,
      permissions: token.user.permissions,
      organizationId: token.user.organizationId,
      organizationSlug: token.user.organizationSlug,
    };
  },
  cookie: { secure: APP_ORIGIN.startsWith("https:"), sameSite: "Lax" },
});
