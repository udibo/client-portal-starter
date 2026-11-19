import { describe, expect, it } from "vitest";

import { routeContext, pageRequest } from "../../test/route-context.ts";
import { LISTING_PATH, loadEveryDocument } from "./documents.server.ts";
import type { DocumentRow } from "./documents.ts";
import { groupByProject } from "./documents.ts";

function row(id: string, projectId: string, projectName: string | null, title = id): DocumentRow {
  return {
    id,
    title,
    projectId,
    projectName,
    readableVia: "document",
    canRevise: false,
    canShare: false,
  };
}

const BRIEF = row("apollo-brief", "apollo", "Apollo rebrand", "Creative brief");
const INVOICE = row("apollo-invoice", "apollo", "Apollo rebrand", "Invoice 001");
const PLAN = row("borealis-brief", "borealis", "Borealis rollout", "Rollout plan");

describe("loadEveryDocument", () => {
  it("follows the cursor across short and empty pages to the last one, sorting by project then title", async () => {
    const pages: Record<string, { documents: DocumentRow[]; nextCursor: string | null }> = {
      [LISTING_PATH]: { documents: [PLAN], nextCursor: "one/+" },
      [`${LISTING_PATH}&cursor=one%2F%2B`]: { documents: [], nextCursor: "two" },
      [`${LISTING_PATH}&cursor=two`]: { documents: [INVOICE, BRIEF], nextCursor: null },
    };
    const { context, calls } = routeContext(({ path }) => {
      const page = pages[path];
      return page ? { status: 200, body: page } : { status: 500 };
    });
    expect(await loadEveryDocument(pageRequest("/projects"), context)).toEqual([
      BRIEF,
      INVOICE,
      PLAN,
    ]);
    expect(calls.map((call) => call.path)).toEqual(Object.keys(pages));
    expect(LISTING_PATH).toBe("/api/documents?limit=500");
  });

  it("sorts documents without project names before named projects", async () => {
    const a = row("a", "first", null);
    const b = row("b", "other", "Bravo");
    const c = row("c", "third", null);
    for (const documents of [
      [b, c, a],
      [a, b, c],
    ]) {
      const { context } = routeContext(() => ({
        status: 200,
        body: { documents, nextCursor: null },
      }));
      expect(await loadEveryDocument(pageRequest("/projects"), context)).toEqual([a, c, b]);
    }
  });

  it("stops at a refused later page rather than showing part of the list", async () => {
    const { context } = routeContext(({ path }) =>
      path === LISTING_PATH
        ? { status: 200, body: { documents: [BRIEF], nextCursor: "next" } }
        : { status: 502, body: { error: "bad_gateway" } },
    );
    const refusal: unknown = await loadEveryDocument(pageRequest("/projects"), context).catch(
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({ init: { status: 502 } });
  });
});

describe("groupByProject", () => {
  it("gives each project one entry, in listing order, with its document count", () => {
    expect(groupByProject([BRIEF, INVOICE, PLAN])).toEqual([
      { id: "apollo", name: "Apollo rebrand", count: 2 },
      { id: "borealis", name: "Borealis rollout", count: 1 },
    ]);
    expect(groupByProject([row("x", "gone", null)])).toEqual([
      { id: "gone", name: "Project", count: 1 },
    ]);
    expect(groupByProject([])).toEqual([]);
  });
});
