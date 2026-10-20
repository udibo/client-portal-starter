/**
 * This app's own tables: the half your identity tenant knows nothing about.
 * Replace `projects` and `documents` with yours, and keep the two shapes that
 * matter. A document's id is yours to choose, because an access question names
 * it (`{ type: "document", id }`). And a document belongs to a project,
 * because this database, not the tenant, is the only place that relationship
 * exists.
 *
 * @module
 */

import { index, snakeCase, text, timestamp } from "drizzle-orm/pg-core";

/** One engagement, the wider thing access can be granted over. */
export const projects = snakeCase.table("projects", {
  id: text().primaryKey(),
  name: text().notNull(),
});

/**
 * One document, owned by exactly one project. The id is text rather than a
 * uuid column, so any id from a URL is a valid lookup: an unknown document
 * answers 404, never a database error.
 */
export const documents = snakeCase.table(
  "documents",
  {
    id: text().primaryKey(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    body: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index().on(table.projectId)],
);

/**
 * One signed-in browser session (`server/session-store.ts`). The id is the
 * SHA-256 of the cookie value and `data` is sealed with AES-256-GCM, so a copy
 * of the table yields neither a working cookie nor a token. `expiresAt` is in
 * the clear because reads filter on it.
 */
export const sessions = snakeCase.table(
  "sessions",
  {
    id: text().primaryKey(),
    data: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [index().on(table.expiresAt)],
);
