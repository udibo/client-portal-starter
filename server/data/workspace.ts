/**
 * This app's own domain data. Replace it with yours; `server/db/schema.ts`
 * says which two shapes are worth keeping.
 *
 * @module
 */

import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";

import type { Database } from "../db/client.ts";
import { documents, projects } from "../db/schema.ts";

/** One document, owned by exactly one project. */
export interface Document {
  id: string;
  projectId: string;
  title: string;
  body: string;
  updatedAt: string;
}

/** One page of the workspace's documents, in listing order. */
export interface DocumentPage {
  documents: Document[];
  /** The last document's position, when more documents follow it. */
  next?: string;
}

/**
 * Which documents a listing may show: every one, or those whose own id or
 * whose project's id the tenant's lookup returned.
 */
export type Readable = "all" | { documentIds: string[]; projectIds: string[] };

/** The workspace queries the API runs. */
export interface WorkspaceStore {
  /** The names of the projects with these ids, keyed by id; an unknown id is absent. */
  projectNames(ids: string[]): Promise<Map<string, string>>;
  /**
   * Up to `limit` documents in listing order, starting after the position
   * `after`. A document's position is the hex SHA-256 of `orderKey` followed by
   * its id, so with a secret `orderKey` the order says nothing about which ids
   * exist. Every page hashes every document, which is cheap at thousands of
   * rows; past that, keep an indexed random sort column instead.
   *
   * Only `readable` documents are paged, so a page is full whenever enough
   * readable documents follow.
   */
  page(options: {
    orderKey: string;
    after?: string;
    limit: number;
    readable: Readable;
  }): Promise<DocumentPage>;
  /** The document with this id, or `undefined`. */
  find(documentId: string): Promise<Document | undefined>;
  /** Replaces a document's body, moves its `updatedAt`, and returns its new state. */
  revise(documentId: string, body: string): Promise<Document | undefined>;
}

function toDocument(row: typeof documents.$inferSelect): Document {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    body: row.body,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The {@linkcode WorkspaceStore} over `db`'s `projects` and `documents` tables. */
export function workspaceStore(db: Database): WorkspaceStore {
  return {
    async projectNames(ids) {
      if (ids.length === 0) return new Map();
      const rows = await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(inArray(projects.id, ids));
      return new Map(rows.map((row) => [row.id, row.name]));
    },
    async page({ orderKey, after, limit, readable }) {
      if (
        readable !== "all" &&
        readable.documentIds.length === 0 &&
        readable.projectIds.length === 0
      ) {
        return { documents: [] };
      }
      const position = sql<string>`encode(sha256(convert_to(${orderKey} || ${documents.id}, 'UTF8')), 'hex')`;
      const rows = await db
        .select({ document: documents, position })
        .from(documents)
        .where(
          and(
            readable === "all"
              ? undefined
              : or(
                  sql`${documents.id} = ANY(${sql.param(readable.documentIds)}::text[])`,
                  sql`${documents.projectId} = ANY(${sql.param(readable.projectIds)}::text[])`,
                ),
            after === undefined ? undefined : gt(position, after),
          ),
        )
        .orderBy(asc(position))
        .limit(limit + 1);
      const shown = rows.slice(0, limit);
      const last = shown.at(-1);
      return {
        documents: shown.map((row) => toDocument(row.document)),
        ...(rows.length > limit && last ? { next: last.position } : {}),
      };
    },
    async find(documentId) {
      const [row] = await db.select().from(documents).where(eq(documents.id, documentId));
      return row ? toDocument(row) : undefined;
    },
    async revise(documentId, body) {
      const [row] = await db
        .update(documents)
        .set({ body, updatedAt: new Date() })
        .where(eq(documents.id, documentId))
        .returning();
      return row ? toDocument(row) : undefined;
    },
  };
}
