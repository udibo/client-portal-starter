/**
 * This app's own domain data — the half Udibo knows nothing about. Replace it
 * with yours; `db/schema.ts` says which two shapes are worth keeping.
 *
 * @module
 */

import { asc, eq } from "drizzle-orm";

import { db } from "@/db/mod.ts";
import {
  documents as documentsTable,
  projects as projectsTable,
} from "@/db/schema.ts";

/** One engagement, the wider thing authority can be granted over. */
export interface Project {
  id: string;
  name: string;
}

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

/** Every project this workspace holds. */
export async function projects(): Promise<Project[]> {
  const rows = await db.select().from(projectsTable).orderBy(
    asc(projectsTable.id),
  );
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

/**
 * Every document this workspace holds, in a stable order. Deliberately
 * unfiltered: what exists is this workspace's answer, and who may see it is
 * the tenant's — so the caller of this function still owes an authorization
 * question before showing a single row.
 */
export async function documents(): Promise<Document[]> {
  const rows = await db.select().from(documentsTable).orderBy(
    asc(documentsTable.id),
  );
  return rows.map(toDocument);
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
