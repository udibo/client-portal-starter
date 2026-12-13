/**
 * The sample workspace `pnpm db:seed` writes: two projects and three
 * documents, the ids the README's grants name. Delete it once you have real
 * data; nothing in the app depends on these rows.
 *
 * @module
 */

import { connect } from "./client.ts";
import type { Database } from "./client.ts";
import { documents, projects } from "./schema.ts";

/** Writes the sample rows to `db`, leaving any already there. */
export async function seedDatabase(db: Database): Promise<void> {
  await db
    .insert(projects)
    .values([
      { id: "apollo", name: "Apollo rebrand" },
      { id: "borealis", name: "Borealis rollout" },
    ])
    .onConflictDoNothing();
  await db
    .insert(documents)
    .values([
      {
        id: "apollo-brief",
        projectId: "apollo",
        title: "Apollo creative brief",
        body: "Three concepts, one of them safe.",
      },
      {
        id: "apollo-invoice",
        projectId: "apollo",
        title: "Apollo invoice 001",
        body: "Discovery phase, payable in thirty days.",
      },
      {
        id: "borealis-brief",
        projectId: "borealis",
        title: "Borealis rollout plan",
        body: "Two regions first, the rest in the spring.",
      },
    ])
    .onConflictDoNothing();
}

/** Writes the sample workspace for the command and releases its connection pool on every exit. */
export async function runSeed(url: string | undefined): Promise<void> {
  if (!url)
    throw new Error(
      "DATABASE_URL is not set. Run pnpm env:init if .env is missing, then set DATABASE_URL in .env (README.md).",
    );
  const db = connect(url);
  try {
    await seedDatabase(db);
    process.stdout.write("Sample workspace written.\n");
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  await runSeed(process.env.DATABASE_URL);
}
