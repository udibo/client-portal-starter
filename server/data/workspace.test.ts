import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { createTestSchema, type TestSchema } from "../../test/database.ts";
import { connect, type Database } from "../db/client.ts";
import { documents, projects } from "../db/schema.ts";
import { seedDatabase } from "../db/seed.ts";
import { workspaceStore, type WorkspaceStore } from "./workspace.ts";

let schema: TestSchema;
let db: Database;
let workspace: WorkspaceStore;
const run = randomUUID().slice(0, 8);
const project = `project-${run}`;
const ids = ["a", "b", "c", "d", "e"].map((letter) => `${run}-${letter}`);
const ORDER_KEY = "f".repeat(64);

function positionOf(orderKey: string, id: string): string {
  return createHash("sha256").update(`${orderKey}${id}`).digest("hex");
}

beforeAll(async () => {
  schema = await createTestSchema(inject("templateDatabaseUrl"));
  db = connect(schema.url);
  workspace = workspaceStore(db);
  await db.insert(projects).values({ id: project, name: "Paging" });
  await db
    .insert(documents)
    .values(ids.map((id) => ({ id, projectId: project, title: id, body: "An entry." })));
});

afterAll(async () => {
  try {
    await db?.$client.end();
  } finally {
    await schema?.drop();
  }
});

/** Every page of the workspace, restricted to this file's documents. */
async function walk(orderKey: string, limit: number): Promise<string[][]> {
  const pages: string[][] = [];
  let after: string | undefined;
  for (;;) {
    const page = await workspace.page({
      orderKey,
      limit,
      readable: "all",
      ...(after ? { after } : {}),
    });
    pages.push(page.documents.map((document) => document.id).filter((id) => ids.includes(id)));
    if (page.next === undefined) return pages;
    expect(page.next).toBe(positionOf(orderKey, page.documents.at(-1)?.id ?? ""));
    after = page.next;
  }
}

describe("workspaceStore", () => {
  it("pages every document once, in the order the key's hashes give, each page resuming after the last", async () => {
    const seen = (await walk(ORDER_KEY, 2)).flat();
    expect(seen).toEqual(
      [...ids].sort((one, other) =>
        positionOf(ORDER_KEY, one) < positionOf(ORDER_KEY, other) ? -1 : 1,
      ),
    );
  });

  it("orders by the key rather than by id, so another key gives another order", async () => {
    const orders = new Set(
      await Promise.all(
        ["1", "2", "3", "4", "5", "6"].map(async (digit) =>
          (await walk(digit.repeat(64), 500)).flat().join(","),
        ),
      ),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it("names a next position only when more documents follow the page", async () => {
    const everything = await workspace.page({ orderKey: ORDER_KEY, limit: 500, readable: "all" });
    expect(everything.next).toBeUndefined();
    const exact = await workspace.page({
      orderKey: ORDER_KEY,
      limit: everything.documents.length,
      readable: "all",
    });
    expect(exact.documents).toEqual(everything.documents);
    expect(exact.next).toBeUndefined();
    const one = await workspace.page({ orderKey: ORDER_KEY, limit: 1, readable: "all" });
    expect(one.documents).toHaveLength(1);
    expect(one.next).toMatch(/^[0-9a-f]{64}$/);
  });

  it("pages only the documents named by id or by project, so a page is full while readable ones remain", async () => {
    const readableIds = async (documentIds: string[], projectIds: string[]) =>
      (
        await workspace.page({
          orderKey: ORDER_KEY,
          limit: 500,
          readable: { documentIds, projectIds },
        })
      ).documents
        .map((document) => document.id)
        .filter((id) => ids.includes(id));
    expect(new Set(await readableIds([ids[0] ?? "", ids[1] ?? "", "nowhere"], []))).toEqual(
      new Set([ids[0], ids[1]]),
    );
    expect(new Set(await readableIds([], [project]))).toEqual(new Set(ids));
    expect(await readableIds([], ["nowhere"])).toEqual([]);
    const first = await workspace.page({
      orderKey: ORDER_KEY,
      limit: 2,
      readable: { documentIds: [ids[2] ?? ""], projectIds: [project] },
    });
    expect(first.documents).toHaveLength(2);
    using select = vi.spyOn(db, "select");
    expect(
      await workspace.page({
        orderKey: ORDER_KEY,
        limit: 2,
        readable: { documentIds: [], projectIds: [] },
      }),
    ).toEqual({ documents: [] });
    expect(select).not.toHaveBeenCalled();
  });

  it("finds a document by id and nothing for an unknown or malformed one", async () => {
    expect(await workspace.find(ids[4] ?? "")).toMatchObject({
      id: ids[4],
      projectId: project,
      body: "An entry.",
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    });
    expect(await workspace.find(randomUUID())).toBeUndefined();
    expect(await workspace.find("../not-an-id'")).toBeUndefined();
  });

  it("revises exactly the document it names and moves its updatedAt forward", async () => {
    const [first, second] = ids;
    const before = await workspace.find(first ?? "");
    const sibling = await workspace.find(second ?? "");
    const revised = await workspace.revise(first ?? "", "Two concepts now.");
    expect(revised?.body).toBe("Two concepts now.");
    expect(Date.parse(revised?.updatedAt ?? "")).toBeGreaterThan(
      Date.parse(before?.updatedAt ?? ""),
    );
    expect(await workspace.find(second ?? "")).toEqual(sibling);
    expect(await workspace.revise(randomUUID(), "Nothing")).toBeUndefined();
  });

  it("names the projects it is asked about and leaves an unknown one out", async () => {
    expect(await workspace.projectNames([project, "nowhere"])).toEqual(
      new Map([[project, "Paging"]]),
    );
    using select = vi.spyOn(db, "select");
    expect(await workspace.projectNames([])).toEqual(new Map());
    expect(select).not.toHaveBeenCalled();
  });

  it("refuses a document whose project does not exist, in the schema it migrated into", async () => {
    await expect(
      db
        .insert(documents)
        .values({ id: `${run}-orphan`, projectId: "nowhere", title: "x", body: "x" }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });
});

describe("seedDatabase", () => {
  it("writes the sample workspace once, however often it runs", async () => {
    await seedDatabase(db);
    await seedDatabase(db);
    expect(await workspace.projectNames(["apollo", "borealis"])).toEqual(
      new Map([
        ["apollo", "Apollo rebrand"],
        ["borealis", "Borealis rollout"],
      ]),
    );
    expect(await workspace.find("apollo-brief")).toMatchObject({ projectId: "apollo" });
    expect(await workspace.find("apollo-invoice")).toMatchObject({ projectId: "apollo" });
    expect(await workspace.find("borealis-brief")).toMatchObject({ projectId: "borealis" });
  });
});
