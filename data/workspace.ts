/**
 * This app's own domain data — the half Udibo knows nothing about. Replace it
 * with yours; `db/schema.ts` says which two shapes are worth keeping.
 *
 * @module
 */

import { asc, eq, gt, inArray, sql } from "drizzle-orm";

import { db } from "@/db/mod.ts";
import {
  documents as documentsTable,
  projects as projectsTable,
} from "@/db/schema.ts";

/** One document, owned by exactly one project. */
export interface Document {
  id: string;
  projectId: string;
  title: string;
  body: string;
  updatedAt: string;
}

function toDocument(row: typeof documentsTable.$inferSelect): Document {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    body: row.body,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The names of the projects with these ids, keyed by id; an unknown id is absent. */
export async function projectNames(
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({
    id: projectsTable.id,
    name: projectsTable.name,
  })
    .from(projectsTable).where(inArray(projectsTable.id, ids));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** One page of the workspace's documents, in listing order. */
export interface DocumentPage {
  documents: Document[];
  /** The last document's position, when more documents follow it. */
  next?: string;
}

/**
 * Up to `limit` of the documents this workspace holds, in listing order,
 * starting after the position `after`. A document's position is the hex
 * SHA-256 of `orderKey` followed by its id, so with a secret `orderKey` the
 * order says nothing about which ids exist. Every page hashes every document,
 * which is cheap at thousands of rows; past that, keep an indexed random sort
 * column instead.
 *
 * Deliberately unfiltered: what exists is this workspace's answer, and who may
 * see it is the tenant's — so the caller of this function still owes an
 * authorization question before showing a single row.
 */
export async function documents(
  page: { orderKey: string; after?: string; limit: number },
): Promise<DocumentPage> {
  const position = sql<
    string
  >`encode(sha256(convert_to(${page.orderKey} || ${documentsTable.id}, 'UTF8')), 'hex')`;
  const rows = await db.select({ document: documentsTable, position })
    .from(documentsTable)
    .where(page.after === undefined ? undefined : gt(position, page.after))
    .orderBy(asc(position))
    .limit(page.limit + 1);
  const shown = rows.slice(0, page.limit);
  return {
    documents: shown.map((row) => toDocument(row.document)),
    next: rows.length > page.limit ? shown.at(-1)!.position : undefined,
  };
}

/** The document with this id, or `undefined`. */
export async function findDocument(
  documentId: string,
): Promise<Document | undefined> {
  const [row] = await db.select().from(documentsTable).where(
    eq(documentsTable.id, documentId),
  );
  return row ? toDocument(row) : undefined;
}

/** Replaces a document's body and returns it in its new state. */
export async function reviseDocument(
  document: Document,
  body: string,
): Promise<Document> {
  const [row] = await db.update(documentsTable).set({
    body,
    updatedAt: new Date(),
  }).where(eq(documentsTable.id, document.id)).returning();
  return toDocument(row);
}
