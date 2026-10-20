import { randomBytes } from "node:crypto";

import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { requestContext } from "../app/context.ts";
import { MAX_BODY_BYTES, createServerApp, isSameOriginRequest, pageSessionOf } from "./app.ts";
import type { ServerLog } from "./app.ts";
import { readConfig } from "./config.ts";
import { connect } from "./db/client.ts";
import { seedDatabase } from "./db/seed.ts";
import { createLoadContext } from "./load-context.ts";

const ORIGIN = "http://localhost:8009";
const ISSUER = "http://tenant.localhost:1";
const db = connect(inject("templateDatabaseUrl"));

const logged: { requests: string[]; errors: unknown[] } = { requests: [], errors: [] };
const LOG: ServerLog = {
  request: (line) => logged.requests.push(line),
  error: (error) => logged.errors.push(error),
};

function server(overrides: Record<string, string | undefined> = {}) {
  return createServerApp(
    readConfig({
      APP_ORIGIN: ORIGIN,
      UDIBO_ISSUER: ISSUER,
      UDIBO_CLIENT_ID: "client",
      UDIBO_CLIENT_SECRET: "secret",
      DATABASE_URL: "postgres://unused",
      SESSION_SECRET: randomBytes(32).toString("base64url"),
      ...overrides,
    }),
    db,
    LOG,
  );
}

/** A tenant whose introspection answers `introspection` and whose other answers come from `rest`. */
function stubTenant(
  introspection: Record<string, unknown>,
  rest: (url: string) => Response | Promise<Response>,
): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/api/oauth2/introspect")) return Response.json(introspection);
    asked.push(url);
    return await rest(url);
  });
  return asked;
}

const PERSON = {
  active: true,
  token_type: "Bearer",
  sub: "u1",
  client_id: "client",
  permissions: [],
};

beforeAll(async () => {
  await seedDatabase(db);
});

afterAll(async () => {
  await db.$client.end();
});

describe("createServerApp", () => {
  it("logs every request without its query values, which carry codes and state", async () => {
    logged.requests.length = 0;
    const secret = "authorization-code-value";
    await server().app.request(`${ORIGIN}/auth/callback?code=${secret}&state=abc`);
    expect(logged.requests.length).toBeGreaterThan(0);
    expect(logged.requests.join("\n")).toContain("/auth/callback");
    expect(logged.requests.join("\n")).not.toContain(secret);
  });

  it("answers an unexpected failure with a bare 500, logging the error and showing none of it", async () => {
    logged.errors.length = 0;
    stubTenant(PERSON, () => {
      throw new TypeError("connect ECONNREFUSED 10.0.0.7:5432 password=hunter2");
    });
    const response = await server().app.request(`${ORIGIN}/api/documents/apollo-brief`, {
      headers: { authorization: "Bearer opaque" },
    });
    const body = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toEqual({
      error: "server_error",
      detail: "The server could not complete the request.",
    });
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("ECONNREFUSED");
    expect(String(logged.errors[0])).toContain("ECONNREFUSED");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("answers 502 when the tenant refuses an access question, and logs nothing as unexpected", async () => {
    logged.errors.length = 0;
    stubTenant(PERSON, () => new Response(null, { status: 503 }));
    const response = await server().app.request(`${ORIGIN}/api/documents`, {
      headers: { authorization: "Bearer opaque" },
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "bad_gateway",
      detail: "POST /api/check/batch answered 503",
    });
    expect(logged.errors).toEqual([]);
  });

  it("admits only an answer of true, so a truthy string or number from the tenant hides the document", async () => {
    const truthy = { "documents:read": "true", "documents:write": 1, "documents:share": "yes" };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/api/oauth2/introspect")) return Response.json(PERSON);
      const question = JSON.parse(await new Response(init?.body).text()) as {
        resource: { ids?: string[] };
      };
      const ids = question.resource.ids;
      return Response.json({
        results: ids ? Object.fromEntries(ids.map((id) => [id, truthy])) : truthy,
      });
    });
    const { app } = server();
    const headers = { authorization: "Bearer opaque" };
    const listing = await app.request(`${ORIGIN}/api/documents`, { headers });
    expect(await listing.json()).toMatchObject({ documents: [] });
    const hidden = await app.request(`${ORIGIN}/api/documents/apollo-brief`, { headers });
    const missing = await app.request(`${ORIGIN}/api/documents/nosuchdocument`, { headers });
    expect([hidden.status, await hidden.json()]).toEqual([missing.status, await missing.json()]);
    expect(hidden.status).toBe(404);
    const revision = await app.request(`${ORIGIN}/api/documents/apollo-brief`, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ body: "Planted" }),
    });
    expect(revision.status).toBe(404);
  });

  it("refuses a credential with no person behind it before asking the tenant anything", async () => {
    const asked = stubTenant({ active: true, token_type: "Bearer", client_id: "client" }, () =>
      Response.json({ results: {} }),
    );
    for (const path of ["/api/documents", "/api/documents/apollo-brief", "/api/me"]) {
      const response = await server().app.request(`${ORIGIN}${path}`, {
        headers: { authorization: "Bearer machine" },
      });
      expect(response.status, path).toBe(403);
      expect(await response.json()).toEqual({
        error: "forbidden",
        detail: "This portal acts for a signed-in person, and a machine credential has no self.",
      });
    }
    expect(asked).toEqual([]);
  });

  it("forbids framing on every answer, pages included, so no other site can overlay one", async () => {
    const outer = new Hono();
    outer.route("/", server().app);
    outer.get("*", (c) => c.html("<h1>Apollo creative brief</h1>"));
    const answers = [
      await outer.request(`${ORIGIN}/documents/apollo-brief/edit`),
      await outer.request(`${ORIGIN}/api/documents`),
      await outer.request(`${ORIGIN}/healthz`),
      await outer.request(`${ORIGIN}/documents/apollo-brief/edit`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 401, 200, 403]);
    for (const answer of answers) {
      expect(answer.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(answer.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  it("answers the health check without the tenant or the database, whatever the host", async () => {
    const response = await server().app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    const unrelatedHost = await server().app.request("http://evil.example/healthz");
    expect(await unrelatedHost.text()).toBe("ok");
  });

  it("refuses a form post to a page from another site before any action runs", async () => {
    const { app } = server();
    app.post("/documents/apollo-brief/edit", (c) => c.text("action ran"));
    const crossSite: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      {},
    ];
    for (const headers of crossSite) {
      const response = await app.request(`${ORIGIN}/documents/apollo-brief/edit`, {
        method: "POST",
        headers,
      });
      expect(response.status).toBe(403);
    }
    const sameSite = await app.request(`${ORIGIN}/documents/apollo-brief/edit`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(await sameSite.text()).toBe("action ran");
  });

  it("guards a page whose path only begins like /api or /auth, as it guards every other page", async () => {
    const { app } = server();
    const lookalikes = ["/apiary", "/authors/new"];
    for (const path of lookalikes) app.post(path, (c) => c.text("action ran"));
    for (const path of lookalikes) {
      const response = await app.request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      });
      expect([path, response.status]).toEqual([path, 403]);
    }
  });

  it("stops reading a body past MAX_BODY_BYTES before authenticating or running an action, counting the bytes pulled", async () => {
    const { app } = server();
    app.post("/documents/apollo-brief/edit", async (c) =>
      c.text(String((await c.req.raw.text()).length)),
    );
    const chunk = 64 * 1024;
    const send = async (path: string, total: number, headers: Record<string, string>) => {
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled >= total) return controller.close();
          const size = Math.min(chunk, total - pulled);
          pulled += size;
          controller.enqueue(new Uint8Array(size).fill(0x61));
        },
      });
      const streamed = {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body,
        duplex: "half",
      };
      const response = await app.request(`${ORIGIN}${path}`, streamed);
      return { status: response.status, text: await response.text(), pulled };
    };
    const oversized = 16 * MAX_BODY_BYTES;
    for (const [path, headers] of [
      ["/api/documents", {}],
      ["/auth/logout", {}],
      ["/documents/apollo-brief/edit", { "sec-fetch-site": "same-origin" }],
    ] as const) {
      const refused = await send(path, oversized, headers);
      expect(refused.status, path).toBe(413);
      expect(refused.pulled, path).toBeLessThanOrEqual(MAX_BODY_BYTES + 2 * chunk);
    }
    const fits = await send("/documents/apollo-brief/edit", MAX_BODY_BYTES, {
      "sec-fetch-site": "same-origin",
    });
    expect([fits.status, fits.text]).toEqual([200, String(MAX_BODY_BYTES)]);
  });

  it("refuses every API route without a session, naming the product's realm", async () => {
    const { app } = server();
    for (const [method, path] of [
      ["GET", "/api/documents"],
      ["GET", "/api/documents/apollo-brief"],
      ["PATCH", "/api/documents/apollo-brief"],
      ["GET", "/api/me"],
    ] as const) {
      const response = await app.request(`${ORIGIN}${path}`, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        'Bearer realm="Client portal starter"',
      );
    }
  });

  it("names the session cookie __Host- behind https, so a browser keeps it Secure and host-only", () => {
    expect(server({ APP_ORIGIN: "https://portal.example" }).auth.bff.cookieName).toMatch(
      /^__Host-/,
    );
    expect(server().auth.bff.cookieName).not.toMatch(/^__Host-/);
  });

  it("knows its own session cookie by name, live or not", () => {
    const { carriesSession, auth } = server();
    expect(carriesSession(`a=1; ${auth.bff.cookieName}=x`)).toBe(true);
    expect(carriesSession("a=1")).toBe(false);
    expect(carriesSession(null)).toBe(false);
  });

  it("links the account page on the tenant's own host", () => {
    expect(server().accountUrl).toBe(`${ISSUER}/security`);
  });

  it("lands a sign-in that came back without completing on the home page, saying so", async () => {
    const response = await server().app.request(`${ORIGIN}/auth/callback?error=access_denied`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/?sign-in=failed");
  });
});

describe("pageSessionOf", () => {
  it("keeps the person's id and name, and nothing else", () => {
    expect(
      pageSessionOf({
        isAuthenticated: true,
        user: {
          sub: "u1",
          name: "Ada",
          username: "ada",
          permissions: ["documents:read"],
          organizationId: "o1",
          organizationSlug: "acme",
        },
        sessionExpiresIn: 100,
        logoutUrl: "/auth/logout",
      }),
    ).toEqual({ isAuthenticated: true, user: { sub: "u1", name: "Ada" } });
  });

  it("reads a session without a person as signed out", () => {
    expect(
      pageSessionOf({ isAuthenticated: true, user: null, sessionExpiresIn: null, logoutUrl: null }),
    ).toEqual({ isAuthenticated: false, user: null });
  });
});

describe("isSameOriginRequest", () => {
  it("lets safe methods through and checks a write's Origin when the browser sends no fetch metadata", () => {
    expect(isSameOriginRequest(new Request(`${ORIGIN}/`), ORIGIN)).toBe(true);
    expect(
      isSameOriginRequest(
        new Request(`${ORIGIN}/`, { method: "POST", headers: { origin: ORIGIN } }),
        ORIGIN,
      ),
    ).toBe(true);
    expect(
      isSameOriginRequest(
        new Request(`${ORIGIN}/`, { method: "POST", headers: { origin: "https://evil.example" } }),
        ORIGIN,
      ),
    ).toBe(false);
    for (const lookalike of [`${ORIGIN}.evil.example`, `${ORIGIN}0`]) {
      expect(
        isSameOriginRequest(
          new Request(`${ORIGIN}/`, { method: "POST", headers: { origin: lookalike } }),
          ORIGIN,
        ),
        lookalike,
      ).toBe(false);
    }
  });
});

describe("createLoadContext", () => {
  it("hands pages the signed-out state, whether a stale cookie came with the request, the account link and the API", async () => {
    const built = server();
    const app = new Hono();
    app.get("*", async (c) => {
      const context = await createLoadContext(built, c);
      const { session, sessionEnded, accountUrl, api } = context.get(requestContext);
      const health = await api(new Request(`${ORIGIN}/healthz`));
      return c.json({ session, sessionEnded, accountUrl, health: await health.text() });
    });
    const stale = await app.request(`${ORIGIN}/projects`, {
      headers: { cookie: `${built.auth.bff.cookieName}=gone` },
    });
    expect(await stale.json()).toEqual({
      session: { isAuthenticated: false, user: null },
      sessionEnded: true,
      accountUrl: `${ISSUER}/security`,
      health: "ok",
    });
    const fresh = await app.request(`${ORIGIN}/projects`);
    expect(await fresh.json()).toMatchObject({ sessionEnded: false });
  });
});
