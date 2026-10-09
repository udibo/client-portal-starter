/**
 * Runs a local stand-in tenant and this app against an isolated demo database.
 * Delete this file and demo.test.ts after connecting your own tenant.
 *
 * @module
 */

import { Client } from "pg";
import { getEnv } from "@udibo/juniper/utils/env";
import { createFakeTenant } from "@udibo/oauth2/testing";

import { migrateDatabase } from "./db/migrate.ts";
import { seedDatabase } from "./db/seed.ts";

const PERSONAS = {
  ada: "Agency staff. Reads and edits every document.",
  carol: "Acme client. Reads Apollo through her organization; cannot edit.",
  dan: "Direct recipient. Reads only the Apollo creative brief; cannot edit.",
  eve: "No shared documents. Sees an empty workspace.",
};

const CONNECT_TIMEOUT_MS = 10_000;

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function prepareDatabase(configured: URL, reset: boolean): Promise<URL> {
  const baseName = decodeURIComponent(configured.pathname.slice(1));
  const name = `${baseName}_demo`;
  if (!baseName || new TextEncoder().encode(name).length > 63) {
    throw new Error(
      "DATABASE_URL must name a database of 1 to 58 UTF-8 bytes, leaving room for the isolated _demo database.",
    );
  }
  const maintenance = new URL(configured);
  maintenance.pathname = "/postgres";
  const admin = new Client({
    connectionString: maintenance.href,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach Postgres at ${configured.host}. Start it with \`docker compose up -d\`, then run the demo again.`,
      { cause: error },
    );
  }
  try {
    if (reset) {
      await admin.query(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`,
      );
    }
    const existing = await admin.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [name],
    );
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
    }
  } finally {
    await admin.end();
  }
  const url = new URL(configured);
  url.pathname = `/${encodeURIComponent(name)}`;
  await migrateDatabase(url.href);
  await seedDatabase(url.href);
  return url;
}

async function main(): Promise<void> {
  const names = Deno.args.filter((argument) => argument !== "--reset");
  if (names.length > 1 || (names[0] && !Object.hasOwn(PERSONAS, names[0]))) {
    throw new Error("Usage: deno task demo [ada|carol|dan|eve] [--reset]");
  }
  const persona = names[0] ?? "ada";
  const configured = getEnv("DATABASE_URL");
  if (!configured) throw new Error("DATABASE_URL is not set. See the README.");
  const databaseUrl = await prepareDatabase(
    new URL(configured),
    Deno.args.includes("--reset"),
  );

  const tenantServer = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    (request) => tenant.fetch(request),
  );
  const tenant = await createFakeTenant({
    issuer: `http://127.0.0.1:${tenantServer.addr.port}`,
  });
  let handle = (_request: Request): Response | Promise<Response> =>
    new Response("Starting", { status: 503 });
  const appServer = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    (request) => handle(request),
  );
  const appOrigin = `http://127.0.0.1:${appServer.addr.port}`;
  const clientId = "demo-portal";
  const clientSecret = crypto.randomUUID();
  await tenant.addClient({
    id: clientId,
    secret: clientSecret,
    redirectUris: [`${appOrigin}/auth/callback`],
    postLogoutRedirectUris: [`${appOrigin}/`],
  });
  for (const name of Object.keys(PERSONAS)) {
    await tenant.addUser({
      id: name,
      username: name,
      name: name[0].toUpperCase() + name.slice(1),
      email: `${name}@example.test`,
      permissions: name === "ada"
        ? ["documents:read", "documents:write", "documents:share"]
        : [],
    });
  }
  tenant.addOrganization({ id: "org-acme", slug: "acme", name: "Acme" });
  tenant.addMember("org-acme", "carol");
  for (const type of ["document", "project"]) tenant.registerResourceType(type);
  tenant.grant({
    resource: { type: "project", id: "apollo" },
    subject: { type: "organization", id: "org-acme" },
    permissions: ["documents:read"],
  });
  tenant.grant({
    resource: { type: "document", id: "apollo-brief" },
    subject: { type: "user", id: "dan" },
    permissions: ["documents:read"],
  });
  tenant.signInAs(persona);

  const sessionSecret = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  ).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  for (
    const [name, value] of Object.entries({
      APP_ENV: "development",
      APP_ORIGIN: appOrigin,
      UDIBO_ISSUER: tenant.issuer,
      UDIBO_CLIENT_ID: clientId,
      UDIBO_CLIENT_SECRET: clientSecret,
      SESSION_SECRET: sessionSecret,
      DATABASE_URL: databaseUrl.href,
    })
  ) Deno.env.set(name, value);
  const { server } = await import("./main.ts");
  handle = server.fetch;

  console.log([
    "",
    `Open ${appOrigin} and choose Sign in.`,
    `Signed-in persona: ${persona}`,
    `Database: ${decodeURIComponent(databaseUrl.pathname.slice(1))}`,
    "",
    "People:",
    ...Object.entries(PERSONAS).map(([name, summary]) =>
      `  ${name.padEnd(8)} ${summary}`
    ),
    "",
    "Restart with another name to switch person: deno task demo carol",
    "As carol, Apollo is visible and Borealis is hidden. As dan, only one document is visible.",
    "As ada, revise a document. As eve, the workspace is empty.",
    "Each person sees only what was shared with them; who can see a document is decided on the tenant, not in this app.",
    "Hosted account pages and email are not provided by the local demo.",
    "Use --reset to recreate only the demo database. Identity changes reset on restart.",
    "Ctrl-C stops the demo.",
  ].join("\n"));
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "The demo could not start.",
  );
  Deno.exit(1);
}
