import { randomBytes } from "node:crypto";

import { afterAll, assert, expect, inject, it, vi } from "vitest";

import type * as OAuth2Client from "@udibo/oauth2/client";
import { DirectClient } from "@udibo/oauth2/client";
import { HonoBff } from "@udibo/oauth2/hono/bff";
import { IntrospectionTokenReader } from "@udibo/oauth2/server/resource";

import { readConfig } from "./config.ts";
import { connect } from "./db/client.ts";
import { createAuth } from "./oauth2.ts";
import { pendingSignInStorage } from "./pending-sign-ins.ts";

vi.mock("@udibo/oauth2/hono/bff", { spy: true });
vi.mock("@udibo/oauth2/client", { spy: true });
vi.mock("@udibo/oauth2/server/resource", { spy: true });
vi.mock("./pending-sign-ins.ts", { spy: true });

const { Secret } = await vi.importActual<typeof OAuth2Client>("@udibo/oauth2/client");

const db = connect(inject("templateDatabaseUrl"));
afterAll(async () => {
  await db.$client.end();
});

it("binds organization sign-in to the portal callback and returns to the projects page", () => {
  configure();
  expect(vi.mocked(DirectClient).mock.lastCall?.[0]).toMatchObject({
    redirectUri: "https://app.example/auth/callback",
    issuer: "https://tenant.example",
    clientId: "starter",
  });
  expect(vi.mocked(HonoBff).mock.lastCall?.[0]).toMatchObject({
    scope: "openid profile email",
    forwardedParams: ["organization"],
    defaultReturnTo: "/projects",
    cookie: { secure: true, sameSite: "Lax" },
  });
});
it.each([
  ["https://app.example", true],
  ["http://localhost:8009", false],
] as const)(
  "uses the configured origin %s for the pending sign-in cookie's Secure attribute",
  (origin, secure) => {
    configure(origin);
    expect(vi.mocked(pendingSignInStorage).mock.lastCall?.[0].secure).toBe(secure);
  },
);

function configure(origin = "https://app.example") {
  const config = readConfig({
    APP_ORIGIN: origin,
    UDIBO_ISSUER: "https://tenant.example",
    UDIBO_CLIENT_ID: "starter",
    UDIBO_CLIENT_SECRET: "test",
    DATABASE_URL: "postgres://unused",
    SESSION_SECRET: randomBytes(32).toString("base64url"),
  });
  createAuth(config, db);
}

it("projects client and user claims from the tenant's introspection response", async () => {
  configure();
  const options = vi.mocked(IntrospectionTokenReader).mock.lastCall?.[0];
  assert(options?.getUser);
  expect(await options.getClient({ active: true, client_id: "client" })).toEqual({ id: "client" });
  expect(await options.getClient({ active: true })).toEqual({ id: "" });
  expect(await options.getUser({ active: true })).toBeUndefined();
  expect(
    await options.getUser({
      active: true,
      sub: "user",
      username: "Ada",
      org_id: "org",
      org_slug: "studio",
      permissions: ["read", 7, "write"],
    }),
  ).toEqual({
    id: "user",
    username: "Ada",
    organizationId: "org",
    organizationSlug: "studio",
    permissions: ["read", "write"],
  });
  expect(await options.getUser({ active: true, sub: "user", org_id: 42, org_slug: false })).toEqual(
    {
      id: "user",
      username: undefined,
      organizationId: undefined,
      organizationSlug: undefined,
      permissions: [],
    },
  );
});

it("uses the tenant user for the session and falls back to their username when no profile name is present", async () => {
  configure();
  const regular = vi.mocked(HonoBff).mock.lastCall?.[0];
  assert(regular?.resolveUser);
  const tokens = { accessToken: new Secret("session-access"), tokenType: "Bearer" } as const;
  const expected = {
    sub: "u1",
    username: "ada",
    permissions: ["read"],
    organizationId: "org",
    organizationSlug: "studio",
  };
  const answer = (fields: Record<string, unknown>) =>
    vi.stubGlobal("fetch", async () => Response.json(fields));
  answer({
    active: true,
    token_type: "Bearer",
    client_id: "starter",
    sub: "u1",
    username: "ada",
    org_id: "org",
    org_slug: "studio",
    permissions: ["read"],
  });
  expect(await regular.resolveUser(tokens, { sub: "u1", name: "Ada Lovelace" })).toEqual({
    ...expected,
    name: "Ada Lovelace",
  });
  expect(await regular.resolveUser(tokens, null)).toEqual({ ...expected, name: "ada" });
  answer({ active: true, token_type: "Bearer", client_id: "starter" });
  expect(await regular.resolveUser(tokens, null)).toBeNull();
  answer({ active: false });
  expect(await regular.resolveUser(tokens, null)).toBeNull();
});
