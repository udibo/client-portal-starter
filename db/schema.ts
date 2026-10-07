/**
 * This app's own tables — the half Udibo knows nothing about. Replace them with
 * yours, except `sessions`, which the BFF keeps its sessions in.
 *
 * Two shapes are worth keeping. A document has an **id of your choosing**,
 * because that id is what an authorization question names: a grant is written
 * against `{ type: "document", id }`. And a document belongs to a **project**,
 * because this workspace — not the tenant — is the only place that relationship
 * exists.
 *
 * @module
 */

import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** One engagement, the wider thing authority can be granted over. */
export const projects = pgTable("projects", {
  id: text().primaryKey(),
  name: text().notNull(),
});

/**
 * One document, owned by exactly one project. Ids are text rather than UUID
 * columns so an id from a URL is always a valid lookup: a malformed UUID would
 * make Postgres raise, and an unknown document must answer 404, not 500.
 */
export const documents = pgTable("documents", {
  id: text().primaryKey(),
  projectId: text().notNull().references(() => projects.id),
  title: text().notNull(),
  body: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [index().on(table.projectId)]);

/**
 * One signed-in browser session, kept by `data/session-store.ts` so a session
 * outlives a restart and every instance on this database answers the same
 * cookie. The id is the SHA-256 of the cookie value, never the value itself,
 * and `data` is the session — its tokens included — sealed with AES-256-GCM
 * under `SESSION_SECRET`, so a copy of this table yields neither a working
 * cookie nor a token. `expiresAt` is the one value in the clear: it is what a
 * read filters on and what the store purges by, while the sealed session's
 * own `createdAt` remains the bound that decides.
 */
export const sessions = pgTable("sessions", {
  id: text().primaryKey(),
  data: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
}, (table) => [index().on(table.expiresAt)]);
