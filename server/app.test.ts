import { randomBytes } from "node:crypto";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { eq, like } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { REALM } from "../app/brand.ts";
import { requestContext } from "../app/context.ts";
import { createTestSchema, type TestSchema } from "../test/database.ts";
import { MAX_BODY_BYTES, createServerApp, isSameOriginRequest, pageSessionOf } from "./app.ts";
import type { ServerLog } from "./app.ts";
import { readConfig } from "./config.ts";
import { connect } from "./db/client.ts";
import { documents } from "./db/schema.ts";
import { seedDatabase } from "./db/seed.ts";
import { createLoadContext } from "./load-context.ts";

const ORIGIN = "http://localhost:8009";
const ISSUER = "http://tenant.localhost:1";
let schema: TestSchema;
let db: ReturnType<typeof connect>;

const logged: { requests: string[]; errors: unknown[] } = { requests: [], errors: [] };
const LOG: ServerLog = {
  request: (line) => logged.requests.push(line),
  error: (error) => logged.errors.push(error),
};

function config(overrides: Record<string, string | undefined> = {}) {
  return readConfig({
    APP_ORIGIN: ORIGIN,
    UDIBO_ISSUER: ISSUER,
    UDIBO_CLIENT_ID: "client",
    UDIBO_CLIENT_SECRET: "secret",
    DATABASE_URL: "postgres://unused",
    SESSION_SECRET: randomBytes(32).toString("base64url"),
    ...overrides,
  });
}

function server(overrides: Record<string, string | undefined> = {}) {
  return createServerApp(config(overrides), db, LOG);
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
  schema = await createTestSchema(inject("templateDatabaseUrl"));
  db = connect(schema.url);
  await seedDatabase(db);
});

afterAll(async () => {
  await db?.$client.end();
  await schema?.drop();
});

describe("createServerApp", () => {
  it("writes the default request log to stdout and error stacks to stderr", async () => {
    const { app } = createServerApp(config(), db);
    const error = new Error("Example handler failed");
    app.get("/example-failure", () => {
      throw error;
    });
    using stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    using stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect((await app.request("/example-failure")).status).toBe(500);
    expect(stdout.mock.calls.map(([line]) => String(line)).join("")).toMatch(
      /GET .*example-failure[^\n]*\n/,
    );
    expect(stderr).toHaveBeenCalledWith(`${error.stack}\n`);
    error.stack = undefined;
    await app.request("/example-failure");
    expect(stderr).toHaveBeenCalledWith("Example handler failed\n");
  });

  it("installs unread-body handling on Node requests that get an early response", async () => {
    const { app } = server();
    const incoming = new IncomingMessage(new Socket());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(1));
        controller.close();
      },
    });
    const request = new Request(`${ORIGIN}/notes`, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);
    const response = await app.fetch(request, { incoming });
    expect(response.status).toBe(403);
    expect(response.headers.get("connection")).toBe("close");
  });

  it("requires a key for its listing cursors when constructed with a configuration object", () => {
    expect(() => createServerApp({ ...config(), sessionSecrets: [] }, db, LOG)).toThrow(
      "SESSION_SECRET is not set (README.md).",
    );
  });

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
      detail: "POST /api/check/lookup answered 503",
    });
    expect(logged.errors).toEqual([]);
  });

  it.each([
    ["60", "60"],
    ["2592000", "2592000"],
    [undefined, null],
    ["Wed, 21 Oct 2026 07:28:00 GMT", null],
    ["1e3", null],
  ])(
    "answers 429 and passes the tenant's Retry-After %s on when the tenant refuses an access question for now, showing no document",
    async (retryAfter, passedOn) => {
      logged.errors.length = 0;
      stubTenant(
        PERSON,
        () =>
          new Response(null, {
            status: 429,
            ...(retryAfter === undefined ? {} : { headers: { "retry-after": retryAfter } }),
          }),
      );
      const response = await server().app.request(`${ORIGIN}/api/documents`, {
        headers: { authorization: "Bearer opaque" },
      });
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({
        error: "permission_check_refused",
        detail: "The permission check is temporarily refused; try again after Retry-After.",
      });
      expect(response.headers.get("retry-after")).toBe(passedOn);
      expect(logged.errors).toEqual([]);
    },
  );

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

  const personHeaders = { authorization: "Bearer portal-test" };

  function grantAccess(grants: Record<string, string[]>) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/api/oauth2/introspect") return Response.json(PERSON);
      expect(new Headers(init?.headers).get("authorization")).toBe(personHeaders.authorization);
      if (url.pathname === "/api/check/lookup") {
        const lookup = JSON.parse(await new Response(init?.body).text()) as {
          permission: string;
          resource: { type: string };
        };
        const prefix = `${lookup.resource.type}/`;
        return Response.json({
          tenantWide: grants[`${prefix}*`]?.includes(lookup.permission) ?? false,
          ids: Object.entries(grants)
            .filter(([key, held]) => key.startsWith(prefix) && held.includes(lookup.permission))
            .map(([key]) => key.slice(prefix.length))
            .filter((id) => id !== "*"),
          nextCursor: null,
        });
      }
      const question = JSON.parse(await new Response(init?.body).text()) as {
        permissions: string[];
        resource: { type: string; ids?: string[]; id: string };
      };
      expect(question.permissions).toEqual([
        "documents:read",
        "documents:write",
        "documents:share",
      ]);
      const { type, ids, id } = question.resource;
      const answer = (key: string) =>
        Object.fromEntries(
          question.permissions.map((permission) => [
            permission,
            [...(grants[`${type}/${key}`] ?? []), ...(grants[`${type}/*`] ?? [])].includes(
              permission,
            ),
          ]),
        );
      if (url.pathname === "/api/check/batch" && ids) {
        return Response.json({ results: Object.fromEntries(ids.map((key) => [key, answer(key)])) });
      }
      expect(url.pathname).toBe("/api/check");
      return Response.json({ results: answer(id) });
    });
  }

  it("reports direct and inherited grants in the listing and the document detail", async () => {
    grantAccess({
      "document/apollo-brief": ["documents:read", "documents:share"],
      "project/apollo": ["documents:read", "documents:write"],
    });
    const { app } = server();
    const listing = await app.request(`${ORIGIN}/api/documents`, { headers: personHeaders });
    const brief = {
      id: "apollo-brief",
      title: "Apollo creative brief",
      projectId: "apollo",
      projectName: "Apollo rebrand",
      readableVia: "document",
      canRevise: true,
      canShare: true,
    };
    const invoice = {
      id: "apollo-invoice",
      title: "Apollo invoice 001",
      projectId: "apollo",
      projectName: "Apollo rebrand",
      readableVia: "project",
      canRevise: true,
      canShare: false,
    };
    const body = await listing.json();
    expect(listing.status).toBe(200);
    expect(body).toEqual({
      documents: expect.arrayContaining([brief, invoice]),
      levelsAsked: ["document", "project"],
      lookupsAsked: 2,
      questionsAsked: 2,
      listedBy: "POST /api/check/lookup",
      decidedBy: "POST /api/check/batch",
      nextCursor: null,
    });
    expect(body.documents).toHaveLength(2);
    const detail = await app.request(`${ORIGIN}/api/documents/apollo-brief`, {
      headers: personHeaders,
    });
    expect([detail.status, await detail.json()]).toEqual([
      200,
      {
        document: {
          id: brief.id,
          title: brief.title,
          projectId: brief.projectId,
          projectName: brief.projectName,
          body: "Three concepts, one of them safe.",
          updatedAt: expect.any(String),
        },
        readableVia: "document",
        canRevise: true,
        canShare: true,
        decidedBy: "POST /api/check",
      },
    ]);
  });

  it("defaults to 100 candidates and asks both levels for each additional window", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: `paging-fixture-${i}`,
      projectId: "apollo",
      title: `Draft ${i}`,
      body: "Draft",
    }));
    await db.insert(documents).values(rows);
    try {
      grantAccess({ "project/apollo": ["documents:read"], "project/borealis": ["documents:read"] });
      const { app } = server();
      for (const [query, count, questions] of [
        ["", 100, 2],
        ["?limit=101", 101, 4],
      ] as const) {
        const response = await app.request(`${ORIGIN}/api/documents${query}`, {
          headers: personHeaders,
        });
        const page = await response.json();
        expect(response.status).toBe(200);
        expect(page.documents).toHaveLength(count);
        expect(page.questionsAsked).toBe(questions);
        expect(page.nextCursor).toEqual(expect.any(String));
      }
    } finally {
      await db.delete(documents).where(like(documents.id, "paging-fixture-%"));
    }
  });

  it.each(["GET", "PATCH"])(
    "asks both access questions before either document 404 on %s",
    async (method) => {
      const questions: unknown[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/api/oauth2/introspect") return Response.json(PERSON);
        expect(url.href).toBe(`${ISSUER}/api/check`);
        const { resource } = JSON.parse(await new Response(init?.body).text()) as {
          resource: { type: string; id: string };
        };
        questions.push(resource);
        // Even a grant covering both stand-ins must never authorize a missing document.
        const granted = resource.id.startsWith("missing-");
        return Response.json({
          results: { "documents:read": granted, "documents:write": granted },
        });
      });
      const { app } = server();
      const init = {
        method,
        headers: personHeaders,
        ...(method === "PATCH" && { body: JSON.stringify({ body: "Revision" }) }),
      };

      const hidden = await app.request(`${ORIGIN}/api/documents/apollo-brief`, init);
      const missing = await app.request(`${ORIGIN}/api/documents/unknown`, init);
      expect(hidden.status).toBe(404);
      expect([missing.status, await missing.json()]).toEqual([hidden.status, await hidden.json()]);
      expect(questions).toEqual([
        { type: "document", id: "apollo-brief" },
        { type: "project", id: "apollo" },
        { type: "document", id: "missing-document" },
        { type: "project", id: "missing-project" },
      ]);
    },
  );

  it.each([429, 503])(
    "treats both document lookups alike when the tenant answers %i",
    async (status) => {
      const asked = stubTenant(PERSON, () => new Response(null, { status }));
      const { app } = server();
      const read = async (id: string) => {
        const response = await app.request(`${ORIGIN}/api/documents/${id}`, {
          headers: personHeaders,
        });
        return { status: response.status, body: await response.json() };
      };

      const hidden = await read("apollo-brief");
      expect(hidden.status).toBe(status === 429 ? 429 : 502);
      expect(await read("unknown")).toEqual(hidden);
      expect(asked).toHaveLength(4);
    },
  );

  it("explains a read-only revision and treats an absent document identically for reads and edits", async () => {
    grantAccess({ "document/apollo-brief": ["documents:read", "documents:share"] });
    const { app } = server();
    const patch = {
      method: "PATCH",
      headers: { ...personHeaders, "content-type": "application/json" },
      body: JSON.stringify({ body: "Revised" }),
    };
    const refused = await app.request(`${ORIGIN}/api/documents/apollo-brief`, patch);
    expect([refused.status, await refused.json()]).toEqual([
      403,
      {
        error: "forbidden",
        detail: expect.stringContaining("read-only"),
        decidedBy: "POST /api/check",
      },
    ]);
    const unchanged = await app.request(`${ORIGIN}/api/documents/apollo-brief`, {
      headers: personHeaders,
    });
    expect((await unchanged.json()).document.body).toBe("Three concepts, one of them safe.");
    for (const init of [{ headers: personHeaders }, patch]) {
      const missing = await app.request(`${ORIGIN}/api/documents/unknown`, init);
      expect([missing.status, await missing.json()]).toEqual([
        404,
        { error: "not_found", detail: "No such document." },
      ]);
    }
  });

  it("resumes a one-document page and returns each visible id exactly once", async () => {
    grantAccess({ "project/apollo": ["documents:read"], "project/borealis": ["documents:read"] });
    const { app } = server();
    const found: string[] = [];
    const cursors: (string | null)[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 3; page++) {
      const url = new URL("/api/documents?limit=1", ORIGIN);
      if (cursor) url.searchParams.set("cursor", cursor);
      const response = await app.request(url.href, { headers: personHeaders });
      const result = await response.json();
      expect(response.status).toBe(200);
      expect(result.documents).toHaveLength(1);
      found.push(result.documents[0].id);
      cursor = result.nextCursor;
      cursors.push(cursor);
    }
    expect(cursors).toEqual([expect.any(String), expect.any(String), null]);
    expect(found.sort()).toEqual(["apollo-brief", "apollo-invoice", "borealis-brief"]);
  });

  it("pages only what the person may read, so one readable document among many is a full first page", async () => {
    grantAccess({ "document/borealis-brief": ["documents:read"] });
    const response = await server().app.request(`${ORIGIN}/api/documents?limit=1`, {
      headers: personHeaders,
    });
    const page = await response.json();
    expect([
      response.status,
      page.documents.map((row: { id: string }) => row.id),
      page.nextCursor,
    ]).toEqual([200, ["borealis-brief"], null]);
  });

  it("hides a document the lookup listed when the batched question then refuses it", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/api/oauth2/introspect") return Response.json(PERSON);
      if (url.pathname === "/api/check/lookup") {
        return Response.json({ tenantWide: false, ids: ["apollo-brief"], nextCursor: null });
      }
      const question = JSON.parse(await new Response(init?.body).text()) as {
        resource: { ids: string[] };
      };
      return Response.json({
        results: Object.fromEntries(question.resource.ids.map((id) => [id, {}])),
      });
    });
    const page = await (
      await server().app.request(`${ORIGIN}/api/documents`, { headers: personHeaders })
    ).json();
    expect(
      page.documents,
      "a grant revoked between the two questions must not show the document",
    ).toEqual([]);
  });

  it("lists every document when the person reads them all through a tenant-wide role", async () => {
    grantAccess({ "document/*": ["documents:read"] });
    const page = await (
      await server().app.request(`${ORIGIN}/api/documents`, { headers: personHeaders })
    ).json();
    expect(page.documents.map((row: { id: string }) => row.id).sort()).toEqual([
      "apollo-brief",
      "apollo-invoice",
      "borealis-brief",
    ]);
  });

  it.each(["0", "-1", "1.0", "01", "501", "1x", "x1", ""])(
    "rejects invalid listing limit %j",
    async (limit) => {
      grantAccess({});
      const response = await server().app.request(`${ORIGIN}/api/documents?limit=${limit}`, {
        headers: personHeaders,
      });
      expect([response.status, await response.json()]).toEqual([
        400,
        {
          error: "invalid_request",
          detail: "limit is a whole number from 1 to 500.",
        },
      ]);
    },
  );

  it("accepts the largest page and explains an invalid continuation", async () => {
    grantAccess({});
    const { app } = server();
    expect(
      (await app.request(`${ORIGIN}/api/documents?limit=500`, { headers: personHeaders })).status,
    ).toBe(200);
    const response = await app.request(`${ORIGIN}/api/documents?cursor=not-a-cursor`, {
      headers: personHeaders,
    });
    expect([response.status, await response.json()]).toEqual([
      400,
      {
        error: "invalid_request",
        detail: "That cursor is not from this listing. Start again without it.",
      },
    ]);
  });

  it("validates revisions and persists the trimmed body for an editor", async ({
    onTestFinished,
  }) => {
    const id = "editor-draft";
    await db
      .insert(documents)
      .values({ id, projectId: "apollo", title: "Draft", body: "Initial copy." });
    onTestFinished(async () => {
      await db.delete(documents).where(eq(documents.id, id));
    });
    grantAccess({ [`document/${id}`]: ["documents:read", "documents:write"] });
    const { app } = server();
    const url = `${ORIGIN}/api/documents/${id}`;
    const revise = (body: string) =>
      app.request(url, {
        method: "PATCH",
        headers: { ...personHeaders, "content-type": "application/json" },
        body,
      });
    for (const body of ["", "null", "5", "{}", '{"body":" "}', '{"body":3}']) {
      const response = await revise(body);
      expect([response.status, await response.json()]).toEqual([
        400,
        {
          error: "invalid_request",
          detail: "A revision needs a body.",
        },
      ]);
    }
    const saved = await revise(JSON.stringify({ body: "  Approved copy.  " }));
    expect([saved.status, await saved.json()]).toEqual([
      200,
      {
        document: {
          id,
          projectId: "apollo",
          title: "Draft",
          body: "Approved copy.",
          updatedAt: expect.any(String),
        },
        decidedBy: "POST /api/check",
      },
    ]);
    const detail = await app.request(url, { headers: personHeaders });
    expect((await detail.json()).document.body).toBe("Approved copy.");
  });

  it.each([
    [PERSON, { subject: "u1", permissions: [], username: null, organizationSlug: null }],
    [
      { ...PERSON, username: "ada", org_slug: "studio", permissions: ["read", 4, "write"] },
      {
        subject: "u1",
        permissions: ["read", "write"],
        username: "ada",
        organizationSlug: "studio",
      },
    ],
  ])("returns the signed-in person's profile", async (claims, expected) => {
    stubTenant(claims, () => {
      throw new Error("The profile needs no access question");
    });
    const response = await server().app.request(`${ORIGIN}/api/me`, { headers: personHeaders });
    expect([response.status, await response.json()]).toEqual([200, expected]);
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
      expect(await response.text()).toBe("This form was sent from another site and was refused.");
    }
    const sameSite = await app.request(`${ORIGIN}/documents/apollo-brief/edit`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(await sameSite.text()).toBe("action ran");
  });

  it("guards a page whose path only begins like /api or /auth, as it guards every other page", async () => {
    const { app } = server();
    const lookalikes = ["/apiary", "/authors/new", "/help/api/reference"];
    for (const path of lookalikes) app.post(path, (c) => c.text("action ran"));
    for (const path of lookalikes) {
      const response = await app.request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      });
      expect([path, response.status]).toEqual([path, 403]);
    }
  });

  it("leaves the bare auth namespace to its router", async () => {
    const response = await server().app.request("/auth", { method: "POST" });
    expect(response.status).toBe(404);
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
      expect(refused.text, path).toBe("The request was too large to process.");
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
      expect(response.headers.get("www-authenticate")).toContain(`Bearer realm="${REALM}"`);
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
  it("names who acts for the person in a support session, and no one for their own sign-in", () => {
    const session = (act: unknown) =>
      pageSessionOf({
        isAuthenticated: true,
        user: { sub: "u1", name: "Ada", act },
        sessionExpiresIn: null,
        logoutUrl: null,
      });
    expect(session({ sub: "operator-1", client_id: "dashboard" })).toStrictEqual({
      isAuthenticated: true,
      user: { sub: "u1", name: "Ada" },
      actor: { sub: "operator-1" },
    });
    for (const act of [undefined, null, "operator-1", {}, { sub: "" }, { sub: 7 }]) {
      expect(session(act)).toStrictEqual({
        isAuthenticated: true,
        user: { sub: "u1", name: "Ada" },
      });
    }
  });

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

  it("keeps an authenticated subject without a display name, and refuses a signed-out state even when profile data remains", () => {
    const user = { sub: "u1", name: 42 };
    const state = { user, sessionExpiresIn: null, logoutUrl: null };
    expect(pageSessionOf({ ...state, isAuthenticated: true })).toStrictEqual({
      isAuthenticated: true,
      user: { sub: "u1" },
    });
    expect(pageSessionOf({ ...state, isAuthenticated: false })).toStrictEqual({
      isAuthenticated: false,
      user: null,
    });
  });

  it("renders a signed-out page for a profile without a subject", () => {
    expect(
      pageSessionOf({
        isAuthenticated: true,
        user: { name: "Ada" },
        sessionExpiresIn: null,
        logoutUrl: null,
      }),
    ).toEqual({ isAuthenticated: false, user: null });
  });

  it("reads a session without a person as signed out", () => {
    expect(
      pageSessionOf({ isAuthenticated: true, user: null, sessionExpiresIn: null, logoutUrl: null }),
    ).toEqual({ isAuthenticated: false, user: null });
  });
});

describe("isSameOriginRequest", () => {
  it("lets safe methods through and checks a write's Origin when the browser sends no fetch metadata", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(isSameOriginRequest(new Request(`${ORIGIN}/`, { method }), ORIGIN)).toBe(true);
    }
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
      const { session, sessionEnded, accountUrl, api, setCookies } = context.get(requestContext);
      expect(setCookies).toEqual([]);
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
