import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  CANDIDATES_PER_QUESTION,
  IDS_PER_LOOKUP,
  QUESTIONS_IN_FLIGHT,
  TenantApiError,
  TenantCheckRefusedError,
  createTenantApi,
} from "./tenant-api.ts";

const ISSUER = "http://tenant.localhost:1";

interface Asked {
  url: string;
  authorization: string | null;
  method: string | undefined;
  contentType: string | null;
  body: { permissions: string[]; resource: { type: string; id?: string; ids?: string[] } };
}

/** A tenant that answers `documents:read` true for the ids in `readable`, recording each question. */
function stubTenant(options: { readable?: string[]; holdMs?: number; refuse?: number } = {}) {
  const asked: Asked[] = [];
  const flight = { now: 0, peak: 0 };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Asked["body"];
    const position = asked.push({
      url: input instanceof Request ? input.url : input.toString(),
      authorization: new Headers(init?.headers).get("authorization"),
      method: init?.method,
      contentType: new Headers(init?.headers).get("content-type"),
      body,
    });
    flight.peak = Math.max(flight.peak, ++flight.now);
    try {
      if (options.holdMs) await delay(options.holdMs);
      if (position === options.refuse) {
        return new Response("refused", { status: 503 });
      }
      const holds = (id: string) =>
        Object.fromEntries(
          body.permissions.map((permission) => [
            permission,
            permission === "documents:read" && (options.readable ?? []).includes(id),
          ]),
        );
      const results = body.resource.ids
        ? Object.fromEntries(body.resource.ids.map((id) => [id, holds(id)]))
        : holds(body.resource.id ?? "");
      return Response.json({ results });
    } finally {
      flight.now--;
    }
  });
  return { asked, flight };
}

const ids = (count: number, prefix = "doc") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

describe("createTenantApi", () => {
  it("asks about one resource on the tenant's own host with the caller's own token", async () => {
    const { asked } = stubTenant({ readable: ["apollo-brief"] });
    const answers = await createTenantApi(ISSUER).check(
      "Bearer person",
      { type: "document", id: "apollo-brief" },
      ["documents:read", "documents:write"],
    );
    expect(answers).toEqual({ "documents:read": true, "documents:write": false });
    expect(asked).toEqual([
      {
        url: `${ISSUER}/api/check`,
        authorization: "Bearer person",
        method: "POST",
        contentType: "application/json",
        body: {
          permissions: ["documents:read", "documents:write"],
          resource: { type: "document", id: "apollo-brief" },
        },
      },
    ]);
  });

  it("splits each set into questions of at most 100 candidates, answering every id and counting the questions", async () => {
    const { asked } = stubTenant({ readable: ["doc-0", "doc-150", "doc-250", "p-0"] });
    const [documents, projects] = await createTenantApi(ISSUER).checkMany(
      "Bearer person",
      [
        { type: "document", ids: ids(251) },
        { type: "project", ids: ids(3, "p") },
      ],
      ["documents:read"],
    );
    expect(CANDIDATES_PER_QUESTION).toBe(100);
    expect(
      asked.map(({ url, body }) => [url, body.resource.type, body.resource.ids?.length]),
    ).toEqual([
      [`${ISSUER}/api/check/batch`, "document", 100],
      [`${ISSUER}/api/check/batch`, "document", 100],
      [`${ISSUER}/api/check/batch`, "document", 51],
      [`${ISSUER}/api/check/batch`, "project", 3],
    ]);
    expect(documents?.questions).toBe(3);
    expect(documents?.answers.size).toBe(251);
    expect(
      [...(documents?.answers ?? [])]
        .filter(([, answer]) => answer["documents:read"])
        .map(([id]) => id),
    ).toEqual(["doc-0", "doc-150", "doc-250"]);
    expect(projects).toEqual({
      answers: new Map([
        ["p-0", { "documents:read": true }],
        ["p-1", { "documents:read": false }],
        ["p-2", { "documents:read": false }],
      ]),
      questions: 1,
    });
  });

  it("keeps at most four questions in flight, and more than one", async () => {
    const { asked, flight } = stubTenant({ holdMs: 20 });
    await createTenantApi(ISSUER).checkMany(
      "Bearer person",
      [{ type: "document", ids: ids(1000) }],
      ["documents:read"],
    );
    expect(asked).toHaveLength(10);
    expect(QUESTIONS_IN_FLIGHT).toBe(4);
    expect(flight.peak).toBe(4);
  });

  it("answers an id the tenant left out as holding nothing, and asks nothing for no candidates", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ results: {} }));
    const [answered] = await createTenantApi(ISSUER).checkMany(
      "Bearer person",
      [{ type: "document", ids: ["missing"] }],
      ["documents:read"],
    );
    expect(answered?.answers.get("missing")).toEqual({});
    const { asked } = stubTenant();
    expect(await createTenantApi(ISSUER).checkMany("Bearer person", [], ["x"])).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("throws a TenantApiError naming the question the tenant refused, single or batched", async () => {
    stubTenant({ refuse: 1 });
    await expect(
      createTenantApi(ISSUER).check("Bearer person", { type: "document", id: "a" }, ["x"]),
    ).rejects.toEqual(new TenantApiError("POST /api/check", 503));
    stubTenant({ refuse: 3, holdMs: 5 });
    const refused = createTenantApi(ISSUER).checkMany(
      "Bearer person",
      [{ type: "document", ids: ids(500) }],
      ["documents:read"],
    );
    await expect(refused).rejects.toBeInstanceOf(TenantApiError);
    await expect(refused).rejects.toThrow("POST /api/check/batch answered 503");
  });

  it("does not schedule another batch after a worker receives a refusal", async () => {
    const finish = Promise.withResolvers<void>();
    let requests = 0;
    vi.stubGlobal("fetch", async () => {
      requests++;
      if (requests === 1) return new Response(null, { status: 503 });
      await finish.promise;
      return Response.json({ results: {} });
    });
    try {
      const result = createTenantApi(ISSUER).checkMany(
        "Bearer person",
        [{ type: "document", ids: ids(600) }],
        ["read"],
      );
      await expect(result).rejects.toMatchObject({
        name: "TenantApiError",
        message: "POST /api/check/batch answered 503",
      });
      expect(requests).toBe(QUESTIONS_IN_FLIGHT);
    } finally {
      finish.resolve();
      await delay(0);
    }
    expect(requests).toBe(QUESTIONS_IN_FLIGHT);
  });

  it.each([
    ["60", "60"],
    ["2592000", "2592000"],
    [null, undefined],
    ["Wed, 21 Oct 2026 07:28:00 GMT", undefined],
    ["-5", undefined],
    ["1e3", undefined],
  ])(
    "throws a TenantCheckRefusedError carrying a whole-seconds Retry-After (%s) when the tenant answers 429, single or batched",
    async (retryAfter, kept) => {
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response(null, {
            status: 429,
            ...(retryAfter === null ? {} : { headers: { "retry-after": retryAfter } }),
          }),
      );
      const api = createTenantApi(ISSUER);
      const single = await api
        .check("Bearer person", { type: "document", id: "a" }, ["x"])
        .catch((error: unknown) => error);
      const batched = await api
        .checkMany("Bearer person", [{ type: "document", ids: ["a"] }], ["x"])
        .catch((error: unknown) => error);
      expect(single).toMatchObject({
        name: "TenantCheckRefusedError",
        message: "POST /api/check answered 429",
      });
      expect(batched).toMatchObject({
        name: "TenantCheckRefusedError",
        message: "POST /api/check/batch answered 429",
      });
      for (const refused of [single, batched]) {
        expect(refused).toBeInstanceOf(TenantCheckRefusedError);
        expect((refused as TenantCheckRefusedError).retryAfter).toBe(kept);
      }
    },
  );
});

describe("lookup", () => {
  function stubLookups(pages: unknown[]) {
    const asked: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push({
        url: input instanceof Request ? input.url : input.toString(),
        authorization: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      });
      const page = pages[asked.length - 1];
      return page instanceof Response ? page : Response.json(page);
    });
    return asked;
  }

  it("follows the tenant's cursor to the last page and collects every id", async () => {
    const asked = stubLookups([
      { tenantWide: false, ids: ["a", "b"], nextCursor: "after-b" },
      { tenantWide: false, ids: ["c"], nextCursor: null },
    ]);
    expect(
      await createTenantApi(ISSUER).lookup("Bearer person", "document", "documents:read"),
    ).toEqual({ tenantWide: false, ids: ["a", "b", "c"], questions: 2 });
    const question = {
      permission: "documents:read",
      resource: { type: "document" },
      limit: IDS_PER_LOOKUP,
    };
    expect(asked).toEqual([
      {
        url: `${ISSUER}/api/check/lookup`,
        authorization: "Bearer person",
        body: question,
      },
      {
        url: `${ISSUER}/api/check/lookup`,
        authorization: "Bearer person",
        body: { ...question, cursor: "after-b" },
      },
    ]);
  });

  it("stops at a tenant-wide answer, which already admits every id", async () => {
    const asked = stubLookups([{ tenantWide: true, ids: ["a"], nextCursor: "after-a" }]);
    expect(
      await createTenantApi(ISSUER).lookup("Bearer person", "project", "documents:read"),
    ).toEqual({ tenantWide: true, ids: [], questions: 1 });
    expect(asked).toHaveLength(1);
  });

  it("admits only a tenant-wide answer of true and only string ids", async () => {
    stubLookups([{ tenantWide: "true", ids: ["a", 7, null, "b"], nextCursor: 3 }]);
    expect(
      await createTenantApi(ISSUER).lookup("Bearer person", "document", "documents:read"),
    ).toEqual({ tenantWide: false, ids: ["a", "b"], questions: 1 });
  });

  it("throws the refusal a 429 carries, and a gateway error for any other status", async () => {
    stubLookups([new Response(null, { status: 429, headers: { "retry-after": "30" } })]);
    await expect(
      createTenantApi(ISSUER).lookup("Bearer person", "document", "documents:read"),
    ).rejects.toMatchObject({ name: "TenantCheckRefusedError", retryAfter: "30" });
    stubLookups([new Response(null, { status: 503 })]);
    await expect(
      createTenantApi(ISSUER).lookup("Bearer person", "document", "documents:read"),
    ).rejects.toThrow(new TenantApiError("POST /api/check/lookup", 503));
  });
});
