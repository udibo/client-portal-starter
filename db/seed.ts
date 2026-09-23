/**
 * The demonstration workspace — two engagements and three documents — that
 * `deno task db:seed` writes. Delete it once you have real data; nothing in the
 * app depends on these rows existing.
 *
 * @module
 */

import { drizzle } from "drizzle-orm/node-postgres";

import { documents, projects } from "./schema.ts";

/** Writes the demonstration rows to the database at `url`, leaving any already there. */
export async function seedDatabase(url: string): Promise<void> {
  const db = drizzle({ connection: url, casing: "snake_case" });
  try {
    await db.insert(projects).values([
      { id: "apollo", name: "Apollo rebrand" },
      { id: "borealis", name: "Borealis rollout" },
    ]).onConflictDoNothing();
    await db.insert(documents).values([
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
    ]).onConflictDoNothing();
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  const url = Deno.env.get("DATABASE_URL");
  if (!url) throw new Error("DATABASE_URL is not set. See the README.");
  await seedDatabase(url);
  console.log("Demonstration workspace written.");
}
