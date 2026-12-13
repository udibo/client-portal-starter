import { getTableConfig } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { expect, inject, it, vi } from "vitest";

import { createTestSchema } from "../../test/database.ts";
import * as database from "./client.ts";
import { migrateDatabase, runMigrate } from "./migrate.ts";
import { documents, projects, sessions } from "./schema.ts";
import { runSeed, seedDatabase } from "./seed.ts";

it("installs the project, document and session tables, and seeds sample rows idempotently", async () => {
  const schema = await createTestSchema(inject("templateDatabaseUrl"));
  const db = database.connect(schema.url);
  try {
    await migrateDatabase(db);
    await seedDatabase(db);
    await seedDatabase(db);
    const { rows } = await db.$client.query(
      "select d.id, d.title, d.body, p.name from documents d join projects p on p.id = d.project_id order by d.id",
    );
    expect(rows).toEqual([
      {
        id: "apollo-brief",
        title: "Apollo creative brief",
        body: "Three concepts, one of them safe.",
        name: "Apollo rebrand",
      },
      {
        id: "apollo-invoice",
        title: "Apollo invoice 001",
        body: "Discovery phase, payable in thirty days.",
        name: "Apollo rebrand",
      },
      {
        id: "borealis-brief",
        title: "Borealis rollout plan",
        body: "Two regions first, the rest in the spring.",
        name: "Borealis rollout",
      },
    ]);
    const indexes = await db.$client.query(
      "select tablename, indexdef from pg_indexes where schemaname=current_schema()",
    );
    expect(indexes.rows).toEqual(
      expect.arrayContaining([
        { tablename: "documents", indexdef: expect.stringContaining("USING btree (project_id)") },
        { tablename: "sessions", indexdef: expect.stringContaining("USING btree (expires_at)") },
      ]),
    );
  } finally {
    await db.$client.end();
    await schema.drop();
  }
});

it("requires a current schema before migrating", async () => {
  const url = new URL(inject("templateDatabaseUrl"));
  url.searchParams.set("options", "-c search_path= -c default_transaction_read_only=on");
  const db = database.connect(url.toString());
  try {
    await expect(migrateDatabase(db)).rejects.toThrow(
      "The database connection has no current schema.",
    );
  } finally {
    await db.$client.end();
  }
});

it("declares timezone-aware timestamps and the project lookup and session expiry indexes", () => {
  expect(documents.updatedAt.getSQLType()).toBe("timestamp with time zone");
  expect(sessions.expiresAt.getSQLType()).toBe("timestamp with time zone");
  for (const [table, column] of [
    [documents, "project_id"],
    [sessions, "expires_at"],
  ] as const) {
    const indexes = getTableConfig(table).indexes;
    expect(
      indexes.map((index) =>
        index.config.columns.map((entry) => ("name" in entry ? entry.name : undefined)),
      ),
    ).toContainEqual([column]);
  }
  const [project] = getTableConfig(documents).foreignKeys;
  expect(project?.reference().foreignColumns.map((col) => col.name)).toEqual(["id"]);
  expect(project?.reference().foreignTable).toBe(projects);
});

it.each([
  ["migration", runMigrate],
  ["seed", runSeed],
] as const)(
  "explains the missing database setting before the %s command opens a pool",
  async (_, run) => {
    using open = vi.spyOn(database, "connect").mockImplementation(() => {
      throw new Error("Unexpected database connection");
    });
    await expect(run(undefined)).rejects.toThrow(
      "DATABASE_URL is not set. Run pnpm env:init if .env is missing, then set DATABASE_URL in .env (README.md).",
    );
    expect(open).not.toHaveBeenCalled();
  },
);

it("runs both database commands and releases each pool before returning", async () => {
  const schema = await createTestSchema(inject("templateDatabaseUrl"));
  try {
    using end = vi.spyOn(Pool.prototype, "end");
    using out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await runMigrate(schema.url);
    await runSeed(schema.url);
    expect(out.mock.calls.map(([text]) => text)).toEqual([
      "Migrations applied.\n",
      "Sample workspace written.\n",
    ]);
    expect(end).toHaveBeenCalledTimes(2);
    const db = database.connect(schema.url);
    try {
      const result = await db.$client.query("select count(*)::int as total from documents");
      expect(result.rows).toEqual([{ total: 3 }]);
    } finally {
      await db.$client.end();
    }
  } finally {
    await schema.drop();
  }
});
