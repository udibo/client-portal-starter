/**
 * This portal's own tests, run with `deno task test` against a fake
 * tenant from `@udibo/oauth2/testing`. They start the portal as a subprocess
 * configured the way the README configures it, on a throwaway database created
 * on `DATABASE_URL`'s server and filled with the demonstration seed, and drive
 * it as a browser and as an API client.
 *
 * @module
 */

import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { delay } from "@std/async/delay";
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd";
import { Client } from "pg";

import { createFakeTenant, type FakeTenant } from "@udibo/oauth2/testing";

import { pageTitle, REALM } from "./brand.ts";
import { ListingCursors } from "./listing-cursor.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { seedDatabase } from "./db/seed.ts";

const CLIENT = { id: "client-portal", secret: "client-portal-secret" };
const HOSTILE_USERNAME = `</script><img src=x onerror=alert(1)>"'&`;

function closeQuietly(connection: Deno.Conn): void {
  try {
    connection.close();
  } catch (error) {
    if (!(error instanceof Deno.errors.BadResource)) throw error;
  }
}

async function pump(from: Deno.TcpConn, to: Deno.TcpConn): Promise<void> {
  const buffer = new Uint8Array(64 * 1024);
  for (let read; (read = await from.read(buffer)) !== null;) {
    for (let written = 0; written < read;) {
      written += await to.write(buffer.subarray(written, read));
    }
  }
  await to.closeWrite();
}

/**
 * A loopback origin this suite holds for its whole run, relaying each
 * connection byte for byte to the port the app listens on. The app's origin
 * has to exist before the app starts, and a port found free and released for
 * the app to bind can be taken first by any process on the machine, which then
 * answers as this app.
 */
class HeldOrigin {
  readonly #listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  readonly #connections = new Set<Deno.Conn>();
  readonly #relays: Promise<void>[] = [];
  #accepting: Promise<void> | undefined;
  #port = 0;

  readonly origin = `http://127.0.0.1:${this.#listener.addr.port}`;

  /** Relays to `port` from now on; calling it again points the same origin at another process. */
  relayTo(port: number): void {
    this.#port = port;
    this.#accepting ??= (async () => {
      for await (const client of this.#listener) {
        this.#relays.push(this.#relay(client, this.#port));
      }
    })();
  }

  async #relay(client: Deno.TcpConn, port: number): Promise<void> {
    this.#connections.add(client);
    const app = await Deno.connect({ hostname: "127.0.0.1", port }).catch(
      () => null,
    );
    if (!app) return closeQuietly(client);
    this.#connections.add(app);
    try {
      await Promise.all([pump(client, app), pump(app, client)]).catch(() =>
        undefined
      );
    } finally {
      closeQuietly(client);
      closeQuietly(app);
    }
  }

  async close(): Promise<void> {
    this.#listener.close();
    await this.#accepting;
    this.#connections.forEach(closeQuietly);
    await Promise.allSettled(this.#relays);
    this.#connections.forEach(closeQuietly);
  }
}

/**
 * Echoes a child's stderr and resolves with the port named by the
 * `Listening on` line `Deno.serve` prints once it has bound, or rejects if the
 * child exits or `timeoutMs` passes before it prints one.
 */
function listeningPort(
  child: Deno.ChildProcess,
  timeoutMs: number,
): { port: Promise<number>; echoed: Promise<void> } {
  const { promise: port, resolve, reject } = Promise.withResolvers<number>();
  AbortSignal.timeout(timeoutMs).addEventListener("abort", () =>
    reject(
      new Error(`the app did not print Listening on within ${timeoutMs}ms`),
    ));
  const [echo, scan] = child.stderr.tee();
  const echoed = (async () => {
    for await (const chunk of echo) {
      for (let written = 0; written < chunk.length;) {
        written += await Deno.stderr.write(chunk.subarray(written));
      }
    }
  })();
  (async () => {
    let text = "";
    for await (const chunk of scan.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const listening = text.match(
        /Listening on http:\/\/127\.0\.0\.1:(\d+)\//,
      );
      if (listening) return resolve(Number(listening[1]));
    }
    reject(new Error("the app exited before it listened; see its stderr"));
  })();
  return { port, echoed };
}

async function stop(child: Deno.ChildProcess): Promise<void> {
  try {
    child.kill();
  } catch (error) {
    const exited = error instanceof TypeError ||
      error instanceof Deno.errors.NotFound;
    if (!exited) throw error;
  }
  await child.status;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-")
    .replace(/\//g, "_").replace(/=+$/, "");
}

async function onDatabaseServer(sql: string): Promise<void> {
  const maintenance = new URL(Deno.env.get("DATABASE_URL")!);
  maintenance.pathname = "/postgres";
  const client = new Client({ connectionString: maintenance.href });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A cookie jar that follows redirects itself, so each hop's cookies land. */
class Browser {
  #cookies = new Map<string, string>();
  /** Every Set-Cookie header received, prefixed with the origin that sent it. */
  readonly setCookies: string[] = [];

  cookie(name: string): string | undefined {
    return this.#cookies.get(name);
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.#cookies.size > 0) {
      headers.set(
        "cookie",
        [...this.#cookies].map(([name, value]) => `${name}=${value}`).join(
          "; ",
        ),
      );
    }
    const response = await fetch(url, {
      ...init,
      headers,
      redirect: "manual",
    });
    for (const cookie of response.headers.getSetCookie()) {
      this.setCookies.push(`${new URL(url).origin} ${cookie}`);
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  async follow(url: string): Promise<Response> {
    let response = await this.fetch(url);
    for (let hop = 0; response.headers.has("location") && hop < 10; hop++) {
      await response.body?.cancel();
      url = new URL(response.headers.get("location")!, url).href;
      response = await this.fetch(url);
    }
    return response;
  }
}

/** `text` as React writes it into HTML. */
function escapedHtml(text: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#x27;",
  };
  return text.replace(/[&<>"']/g, (character) => entities[character]);
}

describe("the client portal", () => {
  let tenant: FakeTenant;
  let tenantServer: Deno.HttpServer<Deno.NetAddr>;
  let app: Deno.ChildProcess;
  let appStderr: Promise<void>;
  let appEnv: Record<string, string>;
  let heldOrigin: HeldOrigin;
  let appOrigin: string;
  const sessionSecret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const databaseName = `client_portal_test_${crypto.randomUUID().slice(0, 8)}`;
  /** Every access token the app has presented to the tenant for introspection. */
  const introspected = new Set<string>();
  /**
   * The batched questions the app has asked the tenant: how many, how many it
   * had in flight at once, and how long the tenant holds each before answering.
   */
  const batches = { asked: 0, inFlight: 0, peak: 0, holdMs: 0, refuseWith: 0 };

  /** Starts the app the way the README configures it, on an OS-assigned port. */
  async function startApp(
    env: Record<string, string>,
  ): Promise<
    { child: Deno.ChildProcess; port: number; echoed: Promise<void> }
  > {
    const child = new Deno.Command(Deno.execPath(), {
      args: ["run", "-P=serve", "--env-file", "main.ts"],
      cwd: import.meta.dirname,
      env: {
        ...env,
        DENO_SERVE_ADDRESS: "tcp:127.0.0.1:0",
        OTEL_DENO: "false",
      },
      stdout: "null",
      stderr: "piped",
    }).spawn();
    const listening = listeningPort(child, 30_000);
    return { child, port: await listening.port, echoed: listening.echoed };
  }

  /** Replaces the running app with one started from `env`, on the same origin and database. */
  async function restartApp(env: Record<string, string>): Promise<void> {
    await stop(app);
    await appStderr;
    const started = await startApp(env);
    app = started.child;
    appStderr = started.echoed;
    heldOrigin.relayTo(started.port);
  }

  async function setUp(): Promise<void> {
    tenantServer = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen() {} },
      async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/oauth2/introspect") {
          const token = (await request.clone().formData()).get("token");
          if (typeof token === "string") introspected.add(token);
        }
        if (pathname !== "/api/check/batch") return tenant.fetch(request);
        batches.asked++;
        batches.peak = Math.max(batches.peak, ++batches.inFlight);
        try {
          if (batches.holdMs > 0) await delay(batches.holdMs);
          if (batches.refuseWith > 0) {
            return new Response(null, { status: batches.refuseWith });
          }
          return await tenant.fetch(request);
        } finally {
          batches.inFlight--;
        }
      },
    );
    tenant = await createFakeTenant({
      issuer: `http://127.0.0.1:${tenantServer.addr.port}`,
    });
    heldOrigin = new HeldOrigin();
    appOrigin = heldOrigin.origin;
    await tenant.addClient({
      ...CLIENT,
      redirectUris: [`${appOrigin}/auth/callback`],
    });
    for (
      const id of [
        "editor",
        "viewer",
        "colleague",
        "colleague-peer",
        "outsider",
        "archivist",
      ]
    ) {
      await tenant.addUser({ id, username: id });
    }
    await tenant.addUser({
      id: "hostile",
      username: HOSTILE_USERNAME,
    });
    tenant.addOrganization({ id: "org-northwind", slug: "northwind" });
    tenant.addMember("org-northwind", "colleague");
    tenant.addMember("org-northwind", "colleague-peer");
    for (const type of ["document", "project"]) {
      tenant.registerResourceType(type);
    }
    tenant.grant({
      resource: { type: "project", id: "apollo" },
      subject: { type: "user", id: "editor" },
      permissions: ["documents:read", "documents:write"],
    });
    tenant.grant({
      resource: { type: "document", id: "apollo-brief" },
      subject: { type: "user", id: "viewer" },
      permissions: ["documents:read"],
    });
    tenant.grant({
      resource: { type: "document", id: "borealis-brief" },
      subject: { type: "organization", id: "org-northwind" },
      permissions: ["documents:read"],
    });
    tenant.grant({
      resource: { type: "project", id: "worklog" },
      subject: { type: "user", id: "archivist" },
      permissions: ["documents:read"],
    });

    const databaseUrl = new URL(Deno.env.get("DATABASE_URL")!);
    await onDatabaseServer(`CREATE DATABASE "${databaseName}"`);
    databaseUrl.pathname = `/${databaseName}`;
    await migrateDatabase(databaseUrl.href);
    await seedDatabase(databaseUrl.href);

    appEnv = {
      APP_ORIGIN: appOrigin,
      UDIBO_ISSUER: tenant.issuer,
      UDIBO_CLIENT_ID: CLIENT.id,
      UDIBO_CLIENT_SECRET: CLIENT.secret,
      SESSION_SECRET: sessionSecret,
      DATABASE_URL: databaseUrl.href,
    };
    const started = await startApp(appEnv);
    app = started.child;
    appStderr = started.echoed;
    heldOrigin.relayTo(started.port);
  }

  async function tearDown(): Promise<void> {
    await heldOrigin?.close();
    if (app) await stop(app);
    await appStderr;
    await tenantServer?.shutdown();
    await onDatabaseServer(
      `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
    );
  }

  beforeAll(async () => {
    try {
      await setUp();
    } catch (error) {
      await tearDown();
      throw error;
    }
  });

  afterAll(tearDown);

  async function api(
    userId: string | null,
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const headers = new Headers(init.headers);
    if (userId) {
      headers.set(
        "authorization",
        `Bearer ${await tenant.issueAccessToken({
          clientId: CLIENT.id,
          userId,
        })}`,
      );
    }
    const response = await fetch(`${appOrigin}/api${path}`, {
      ...init,
      headers,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : {} };
  }

  const titles = (body: Record<string, unknown>) =>
    (body.documents as { id: string }[]).map((document) => document.id)
      .sort();

  it("serves health checks without authentication even with an unrelated Host", async () => {
    const response = await fetch(`${appOrigin}/healthz`, {
      headers: { host: "health.example" },
    });
    assertEquals(response.status, 200);
    assertEquals(await response.text(), "ok");
  });

  it("names itself from brand.ts in its page title and its API realm, and serves its favicon", async () => {
    const page = await fetch(`${appOrigin}/`);
    const html = await page.text();
    assertStringIncludes(
      html,
      `<title>${escapedHtml(pageTitle())}</title>`,
    );
    assertStringIncludes(html, '<link rel="icon" href="/favicon.svg"');

    const favicon = await fetch(`${appOrigin}/favicon.svg`);
    await favicon.body?.cancel();
    assertEquals(favicon.status, 200);
    assertStringIncludes(
      favicon.headers.get("content-type") ?? "",
      "image/svg+xml",
    );

    const refused = await fetch(`${appOrigin}/api/documents`);
    await refused.body?.cancel();
    assertEquals(refused.status, 401);
    assertStringIncludes(
      refused.headers.get("www-authenticate") ?? "",
      `realm="${REALM}"`,
    );
  });

  it("renders a product landing and protects bookmarked workspace pages", async () => {
    const landing = await fetch(`${appOrigin}/`);
    const html = await landing.text();
    assertStringIncludes(html, "Your project workspace");
    assertStringIncludes(html, "Need access?");
    assertStringIncludes(html, 'href="/auth/login"');
    assertEquals((html.match(/<h1(?:>|\s)/g) ?? []).length, 1);
    assert(!html.includes("Loading…"));
    assert(!html.includes("How this page was authorized"));
    assert(!html.includes("/api/check"));
    const missing = await fetch(`${appOrigin}/nope`);
    assertStringIncludes(await missing.text(), "Page not found");
    for (
      const path of [
        "/projects",
        "/projects/apollo",
        "/documents/apollo-brief",
        "/documents/apollo-brief/edit?from=project",
      ]
    ) {
      const guarded = await fetch(`${appOrigin}${path}`, {
        redirect: "manual",
      });
      await guarded.body?.cancel();
      assertEquals(guarded.status, 302, path);
      assertEquals(
        guarded.headers.get("location"),
        `/auth/login?return_to=${encodeURIComponent(path)}`,
      );
    }
    tenant.signInAs("viewer");
    const browser = new Browser();
    const signedIn = await browser.follow(`${appOrigin}/auth/login`);
    await signedIn.body?.cancel();
    assertEquals(new URL(signedIn.url).pathname, "/projects");
    const entry = await browser.fetch(`${appOrigin}/`);
    await entry.body?.cancel();
    assertEquals(entry.status, 302);
    assertEquals(entry.headers.get("location"), "/projects");
  });

  it("signs a person in through the tenant and back to a session of their own", async () => {
    tenant.signInAs("viewer");
    const browser = new Browser();
    const landed = await browser.follow(`${appOrigin}/auth/login`);
    await landed.body?.cancel();
    assertEquals(new URL(landed.url).origin, appOrigin);
    const session = await browser.fetch(`${appOrigin}/auth/session`, {
      headers: { "x-csrf": "1" },
    });
    const body = await session.json();
    assertEquals(body.isAuthenticated, true);
    assertEquals(body.user.sub, "viewer");
  });

  it("answers a client that half-closes its side once the request is sent", async () => {
    const { host, port } = new URL(appOrigin);
    const connection = await Deno.connect({
      hostname: "127.0.0.1",
      port: Number(port),
    });
    try {
      await connection.write(
        new TextEncoder().encode(
          `GET /auth/session HTTP/1.1\r\nHost: ${host}\r\nx-csrf: 1\r\n` +
            "Connection: close\r\n\r\n",
        ),
      );
      await connection.closeWrite();
      const response = await new Response(connection.readable).text();
      assertStringIncludes(response, "HTTP/1.1 200 OK");
      assertStringIncludes(response, '"isAuthenticated":false');
    } finally {
      closeQuietly(connection);
    }
  });

  it("refuses the API to a caller with no credential", async () => {
    const { status } = await api(null, "/documents");
    assertEquals(status, 401);
  });

  it("lists only the documents a grant reaches, whichever level it is on", async () => {
    assertEquals(titles((await api("editor", "/documents")).body), [
      "apollo-brief",
      "apollo-invoice",
    ]);
    assertEquals(titles((await api("viewer", "/documents")).body), [
      "apollo-brief",
    ]);
    assertEquals(titles((await api("colleague", "/documents")).body), [
      "borealis-brief",
    ]);
    assertEquals(titles((await api("outsider", "/documents")).body), []);
  });

  it("answers a document the caller cannot read as not found, not forbidden", async () => {
    const { status } = await api("viewer", "/documents/apollo-invoice");
    assertEquals(status, 404);
  });

  const listed = (body: Record<string, unknown>) =>
    (body.documents as { id: string }[]).map((document) => document.id);

  const after = (cursor: unknown) =>
    `&cursor=${encodeURIComponent(String(cursor))}`;

  const SEEDED = ["apollo-brief", "apollo-invoice", "borealis-brief"];

  /**
   * The listing's order key, derived here from the secret and the label
   * rather than through `ListingCursors`, so a key the app stops taking from
   * SESSION_SECRET disagrees with this one.
   */
  async function orderKeyFor(secret: string): Promise<string> {
    const encoder = new TextEncoder();
    const base = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      "HKDF",
      false,
      ["deriveBits"],
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(0),
        info: encoder.encode("client-portal:listing-order:v1"),
      },
      base,
      256,
    );
    return Array.from(
      new Uint8Array(bits),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
  }

  /** Where each id falls in the listing: the hex SHA-256 of the order key and the id. */
  async function positionsOf(ids: string[]): Promise<Map<string, string>> {
    const orderKey = await orderKeyFor(sessionSecret);
    const positions = new Map<string, string>();
    for (const id of ids) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(orderKey + id),
      );
      positions.set(
        id,
        Array.from(
          new Uint8Array(digest),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join(""),
      );
    }
    return positions;
  }

  function inListingOrder(positions: Map<string, string>): string[] {
    return [...positions].sort(([, one], [, other]) => one < other ? -1 : 1)
      .map(([id]) => id);
  }

  it("keeps a sparse page's cursor from naming the document it stopped at", async () => {
    const positions = await positionsOf(SEEDED);
    const order = inListingOrder(positions);
    const pages: { documents: string[]; nextCursor: unknown }[] = [];
    let query = "/documents?limit=1";
    while (pages.length <= SEEDED.length) {
      const page = await api("viewer", query);
      assertEquals(page.status, 200);
      pages.push({
        documents: listed(page.body),
        nextCursor: page.body.nextCursor,
      });
      if (page.body.nextCursor === null) break;
      query = `/documents?limit=1${after(page.body.nextCursor)}`;
    }
    assertEquals(
      pages.map((page) => page.documents),
      order.map((id) => id === "apollo-brief" ? [id] : []),
      "a page of one shows its document only when this person may read it, and comes back empty with more to follow otherwise",
    );
    const cursors = pages.slice(0, -1).map((page) => String(page.nextCursor));
    const opener = new ListingCursors(sessionSecret);
    assertEquals(
      await Promise.all(cursors.map((cursor) => opener.open("viewer", cursor))),
      order.slice(0, -1).map((id) => positions.get(id)!),
      "each cursor holds the position of the document its page stopped at, sealed under SESSION_SECRET",
    );
    assertEquals(
      await new ListingCursors(base64url(new Uint8Array(32))).open(
        "viewer",
        cursors[0],
      ),
      null,
      "a key anyone could know does not open it",
    );
    assertEquals(
      new Set(cursors.map((cursor) => cursor.length)).size,
      1,
      "every cursor has the same length, so it does not measure the id it stopped at",
    );
    for (const cursor of cursors) {
      const decoded = new TextDecoder().decode(
        Uint8Array.from(
          atob(cursor.replace(/-/g, "+").replace(/_/g, "/")),
          (character) => character.charCodeAt(0),
        ),
      );
      for (const named of [...SEEDED, ...positions.values()]) {
        assertFalse(
          cursor.includes(named) || decoded.includes(named),
          "a page can stop at a document this person cannot read, so a readable cursor would tell them it exists",
        );
      }
    }
  });

  it("answers 502 when the tenant refuses a batched question", async () => {
    batches.refuseWith = 503;
    try {
      const answer = await api("editor", "/documents");
      assertEquals(
        [answer.status, answer.body.error],
        [502, "bad_gateway"],
      );
    } finally {
      batches.refuseWith = 0;
    }
  });

  it("refuses a cursor it did not issue, or issued to another person, before asking the tenant anything", async () => {
    const issued = String(
      (await api("colleague", "/documents?limit=1")).body.nextCursor,
    );
    const resumed = await api(
      "colleague",
      `/documents?limit=1${after(issued)}`,
    );
    assertEquals(resumed.status, 200, "the person it was issued to resumes");
    const altered = issued.slice(0, 16) +
      (issued[16] === "A" ? "B" : "A") + issued.slice(17);
    const forged = base64url(crypto.getRandomValues(new Uint8Array(48)));
    batches.asked = 0;
    const answers: Record<string, unknown> = {};
    for (
      const [name, userId, cursor] of [
        ["empty", "colleague", ""],
        ["malformed", "colleague", "not a cursor!"],
        ["forged", "colleague", forged],
        ["altered", "colleague", altered],
        ["another person in the same organization", "colleague-peer", issued],
        ["a person in no organization", "viewer", issued],
      ]
    ) {
      answers[name] = await api(userId, `/documents?${after(cursor)}`);
    }
    const refused = {
      status: 400,
      body: {
        error: "invalid_request",
        detail: "That cursor is not from this listing. Start again without it.",
      },
    };
    assertEquals(answers, {
      "empty": refused,
      "malformed": refused,
      "forged": refused,
      "altered": refused,
      "another person in the same organization": refused,
      "a person in no organization": refused,
    });
    assertEquals(batches.asked, 0, "every refusal came before a question");
  });

  it("refuses a limit outside 1 to 500 before asking the tenant anything", async () => {
    batches.asked = 0;
    const answers: Record<string, unknown> = {};
    for (const limit of ["0", "-1", "501", "1.5", "1e2", "abc", "", " 5"]) {
      answers[limit] = await api(
        "editor",
        `/documents?limit=${encodeURIComponent(limit)}`,
      );
    }
    const refused = {
      status: 400,
      body: {
        error: "invalid_request",
        detail: "limit is a whole number from 1 to 500.",
      },
    };
    assertEquals(
      answers,
      Object.fromEntries(Object.keys(answers).map((limit) => [limit, refused])),
    );
    assertEquals(batches.asked, 0, "every refusal came before a question");
    for (const limit of ["1", "500"]) {
      const accepted = await api("editor", `/documents?limit=${limit}`);
      assertEquals(accepted.status, 200, limit);
    }
  });

  describe("a workspace past 100 documents", () => {
    const WORKLOG = Array.from(
      { length: 400 },
      (_, index) => `worklog-${String(index + 1).padStart(4, "0")}`,
    );

    async function onAppDatabase(
      sql: string,
      values: unknown[] = [],
    ): Promise<void> {
      const client = new Client({ connectionString: appEnv.DATABASE_URL });
      await client.connect();
      try {
        await client.query(sql, values);
      } finally {
        await client.end();
      }
    }

    beforeAll(async () => {
      await onAppDatabase(
        "INSERT INTO projects (id, name) VALUES ('worklog', 'Worklog')",
      );
      await onAppDatabase(
        "INSERT INTO documents (id, project_id, title, body) SELECT id, 'worklog', id, 'An entry.' FROM unnest($1::text[]) AS id",
        [WORKLOG],
      );
    });

    afterAll(async () => {
      await onAppDatabase("DELETE FROM documents WHERE project_id = 'worklog'");
      await onAppDatabase("DELETE FROM projects WHERE id = 'worklog'");
    });

    it("asks one question per level per batch on a page past 100 documents, and pages through every document once", async () => {
      batches.asked = 0;
      const first = await api("archivist", "/documents?limit=300");
      assertEquals(
        [first.body.levelsAsked, first.body.questionsAsked, batches.asked],
        [["document", "project"], 6, 6],
        "300 candidate documents are three batches of 100, and each batch's projects one more, counted both by the route and at the tenant",
      );
      batches.asked = 0;
      const second = await api(
        "archivist",
        `/documents?limit=300${after(first.body.nextCursor)}`,
      );
      assertEquals(
        [second.body.questionsAsked, batches.asked, second.body.nextCursor],
        [4, 4, null],
        "the last 103 candidates are two batches of documents and two of their projects",
      );
      assertEquals(
        [...listed(first.body), ...listed(second.body)],
        inListingOrder(await positionsOf(WORKLOG)),
        "the pages run in the keyed order, and the second starts where the first stopped: no document twice and none skipped",
      );
    });

    it("asks the same number of questions however a page's hidden documents spread across projects", async () => {
      const together = await api("viewer", "/documents?limit=500");
      await onAppDatabase(
        "INSERT INTO projects (id, name) SELECT 'spread-' || n, 'Spread' FROM generate_series(1, 150) AS n",
      );
      try {
        await onAppDatabase(
          "UPDATE documents SET project_id = 'spread-' || (1 + substring(id from 9)::int % 150) WHERE project_id = 'worklog'",
        );
        const spread = await api("viewer", "/documents?limit=500");
        assertEquals(
          [together.body.questionsAsked, spread.body.questionsAsked],
          [10, 10],
          "403 candidates are five windows of documents and five of their projects, whether the 400 this person cannot see sit in one project or in 150: asking about the page's projects at once would count them",
        );
      } finally {
        await onAppDatabase(
          "UPDATE documents SET project_id = 'worklog' WHERE project_id LIKE 'spread-%'",
        );
        await onAppDatabase("DELETE FROM projects WHERE id LIKE 'spread-%'");
      }
    });

    it("lists what a person was granted in every window of a page, by document and by project", async () => {
      const order = inListingOrder(await positionsOf([...SEEDED, ...WORKLOG]));
      const windows = [0, 100, 200, 300, 400];
      const direct = windows.map((from) => order[from]);
      const viaProject = windows.map((from) => order[from + 1]);
      const homeOf = (id: string) =>
        id.startsWith("worklog-") ? "worklog" : id.split("-")[0];
      await tenant.addUser({ id: "late-reader", username: "late-reader" });
      for (const id of direct) {
        tenant.grant({
          resource: { type: "document", id },
          subject: { type: "user", id: "late-reader" },
          permissions: ["documents:read"],
        });
      }
      for (const at of windows.keys()) {
        tenant.grant({
          resource: { type: "project", id: `late-${at}` },
          subject: { type: "user", id: "late-reader" },
          permissions: ["documents:read"],
        });
      }
      await onAppDatabase(
        "INSERT INTO projects (id, name) SELECT 'late-' || n, 'Late' FROM generate_series(0, 4) AS n",
      );
      try {
        for (const [at, id] of viaProject.entries()) {
          await onAppDatabase(
            "UPDATE documents SET project_id = $2 WHERE id = $1",
            [id, `late-${at}`],
          );
        }
        const page = await api("late-reader", "/documents?limit=500");
        assertEquals(
          (page.body.documents as { id: string; readableVia: string }[])
            .map((row) => `${row.id}:${row.readableVia}`).sort(),
          [
            ...direct.map((id) => `${id}:document`),
            ...viaProject.map((id) => `${id}:project`),
          ].sort(),
          "403 candidates are five windows of a hundred, and this person holds a document grant and a grant on a project of that window's own in each: dropping any window's answers would silently hide rows they were granted",
        );
      } finally {
        for (const id of viaProject) {
          await onAppDatabase(
            "UPDATE documents SET project_id = $2 WHERE id = $1",
            [id, homeOf(id)],
          );
        }
        await onAppDatabase("DELETE FROM projects WHERE id LIKE 'late-%'");
      }
    });

    it("asks a page's batched questions concurrently, at most four at a time", async () => {
      batches.peak = 0;
      batches.holdMs = 100;
      try {
        const page = await api("archivist", "/documents?limit=500");
        assertEquals(page.body.questionsAsked, 10);
        assertEquals(
          batches.peak,
          4,
          "ten questions with four in flight at once: one at a time is slow at this size, and all at once is a burst the tenant may refuse",
        );
      } finally {
        batches.holdMs = 0;
      }
    });
  });

  it("lets a reviser revise and refuses a reader", async () => {
    const readOnly = await api("viewer", "/documents/apollo-brief", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "A reader's edit." }),
    });
    assertEquals(readOnly.status, 403);

    const revision = `Revised ${crypto.randomUUID()}`;
    const revised = await api("editor", "/documents/apollo-brief", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: revision }),
    });
    assertEquals(revised.status, 200);
    const reread = await api("viewer", "/documents/apollo-brief");
    assert(
      (reread.body.document as { body: string }).body === revision,
      "the revision should be what the next reader sees",
    );
  });

  it("stamps a document with when it was last revised, as an ISO timestamp", async () => {
    const opened = (await api("editor", "/documents/apollo-invoice")).body
      .document as { updatedAt: string };
    assertEquals(new Date(opened.updatedAt).toISOString(), opened.updatedAt);
    const revised = await api("editor", "/documents/apollo-invoice", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: `Paid ${crypto.randomUUID()}` }),
    });
    assertEquals(revised.status, 200);
    const saved = (revised.body.document as { updatedAt: string }).updatedAt;
    assert(
      Date.parse(saved) > Date.parse(opened.updatedAt),
      "a revision moves updatedAt forward",
    );
    const reread = (await api("editor", "/documents/apollo-invoice")).body
      .document as { updatedAt: string };
    assertEquals(reread.updatedAt, saved);
  });

  it("keeps the session across the tenant's redirect chain back to a workspace page", async () => {
    tenant.signInAs("viewer");
    const browser = new Browser();
    const returned = await browser.follow(
      `${appOrigin}/auth/login?return_to=${encodeURIComponent("/projects")}`,
    );
    const html = await returned.text();
    assertEquals(
      [returned.status, new URL(returned.url).pathname],
      [200, "/projects"],
      "a SameSite=Strict cookie is withheld on the redirect chain back from the tenant, and the /projects guard would send the person to sign-in forever",
    );
    assertStringIncludes(html, "Projects");
    const sessionCookies = browser.setCookies.filter((entry) =>
      entry.startsWith(`${appOrigin} `)
    );
    assert(sessionCookies.length > 0, "the callback set this app's cookie");
    assert(
      sessionCookies.every((entry) => /;\s*SameSite=Lax/i.test(entry)),
      `this app's cookie attributes: ${sessionCookies.join(" | ")}`,
    );
  });

  it("answers a path it does not serve with 404 and the not-found page, and sends /documents to the projects", async () => {
    for (
      const path of [
        "/nope",
        "/projects/apollo/x",
        "/documents/apollo-brief/nope",
        "/documents/apollo-brief/edit/x",
      ]
    ) {
      tenant.signInAs("viewer");
      const browser = new Browser();
      const signedIn = await browser.follow(`${appOrigin}/auth/login`);
      await signedIn.body?.cancel();
      const missing = await browser.fetch(`${appOrigin}${path}`);
      const html = await missing.text();
      assertEquals(missing.status, 404, path);
      assertStringIncludes(html, "Page not found", path);
      assert(!html.includes("Something went wrong"), path);
      assertEquals((html.match(/<h1(?:>|\s)/g) ?? []).length, 1, path);
      const index = await browser.fetch(`${appOrigin}/documents`);
      await index.body?.cancel();
      assertEquals(index.status, 302);
      assertEquals(index.headers.get("location"), "/projects");
    }
    const anonymous = await fetch(`${appOrigin}/nope`);
    await anonymous.body?.cancel();
    assertEquals(anonymous.status, 404);
  });

  it("names the brand link by its visible text alone", async () => {
    const landing = await fetch(`${appOrigin}/`);
    const html = await landing.text();
    const brandLinks = html.match(/<a\s[^>]*href="\/"[^>]*>/g) ?? [];
    assert(brandLinks.length > 0, "the landing links home");
    for (const link of brandLinks) {
      assert(!/aria-label/.test(link), link);
    }
  });

  const SESSION_COOKIE = "oauth2_session";

  async function signedIn(userId: string): Promise<Browser> {
    tenant.signInAs(userId);
    const browser = new Browser();
    const landed = await browser.follow(`${appOrigin}/auth/login`);
    await landed.body?.cancel();
    assert(browser.cookie(SESSION_COOKIE), "sign-in set the session cookie");
    return browser;
  }

  async function sessionOf(
    browser: Browser,
    origin = appOrigin,
  ): Promise<{ isAuthenticated: boolean; user?: { sub: string } }> {
    const response = await browser.fetch(`${origin}/auth/session`, {
      headers: { "x-csrf": "1" },
    });
    return await response.json();
  }

  async function sessionWithCookie(
    value: string,
  ): Promise<{ isAuthenticated: boolean }> {
    const response = await fetch(`${appOrigin}/auth/session`, {
      headers: { "x-csrf": "1", cookie: `${SESSION_COOKIE}=${value}` },
    });
    return await response.json();
  }

  async function signOut(browser: Browser, origin = appOrigin): Promise<void> {
    const response = await browser.fetch(`${origin}/auth/logout`, {
      headers: { "sec-fetch-site": "same-origin" },
    });
    await response.body?.cancel();
    assertEquals(response.status, 302);
  }

  async function sessionRows(): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: appEnv.DATABASE_URL });
    await client.connect();
    try {
      return (await client.query("SELECT * FROM sessions")).rows;
    } finally {
      await client.end();
    }
  }

  async function documentsStatus(browser: Browser): Promise<number> {
    const response = await browser.fetch(`${appOrigin}/api/documents`, {
      headers: { "x-csrf": "1" },
    });
    await response.body?.cancel();
    return response.status;
  }

  it("keeps the cookie value and the tokens out of the sessions table in the clear", async () => {
    const browser = await signedIn("viewer");
    assertEquals(await documentsStatus(browser), 200);
    assert(introspected.size > 0, "the app introspected the session's token");

    const rows = await sessionRows();
    assert(rows.length > 0, "the sign-in wrote a session row");
    for (const row of rows) {
      assertEquals(
        Object.keys(row).sort(),
        ["data", "expires_at", "id"],
        "no column holds a token or a claim on its own",
      );
      assert(
        /^[A-Za-z0-9_-]+$/.test(String(row.data)),
        "the session data is one sealed value",
      );
    }
    const stored = JSON.stringify(rows);
    assertFalse(stored.includes(browser.cookie(SESSION_COOKIE)!));
    for (const token of introspected) {
      assertFalse(stored.includes(token), "an access token is stored as is");
    }
    assertFalse(stored.includes("accessToken"));
  });

  it("ends the session on the server at sign-out, so the old cookie value reads as signed out", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    const before = (await sessionRows()).length;
    assertEquals((await sessionWithCookie(cookie)).isAuthenticated, true);

    await signOut(browser);

    assertEquals((await sessionWithCookie(cookie)).isAuthenticated, false);
    assertEquals((await sessionRows()).length, before - 1);
  });

  async function page(
    path: string,
    cookie?: string,
  ): Promise<{ response: Response; html: string }> {
    const response = await fetch(`${appOrigin}${path}`, {
      headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
      redirect: "manual",
    });
    return { response, html: await response.text() };
  }

  function assertSignedInShell(html: string, name: string): void {
    assertStringIncludes(html, `${name}, account menu`);
    assertStringIncludes(html, '<nav aria-label="Primary"');
    assertStringIncludes(html, 'href="/auth/logout"');
    assertFalse(html.includes("Your session ended"));
  }

  function assertSessionEnded(html: string): void {
    assertStringIncludes(html, "Your session ended</h1>");
    assertStringIncludes(html, 'href="/auth/login?return_to=');
    assertEquals(html.match(/<h1[\s>]/g)?.length, 1);
    assertFalse(html.includes("account menu"));
    assertFalse(html.includes('href="/auth/logout"'));
    assertFalse(html.includes('<nav aria-label="Primary"'));
  }

  it("renders the signed-in shell on the server for a live session, with the person's name", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    for (
      const path of [
        "/projects",
        "/projects/apollo",
        "/documents/apollo-brief",
        "/documents/apollo-brief/edit?from=project",
      ]
    ) {
      const { response, html } = await page(path, cookie);
      assertEquals(response.status, 200, path);
      assertSignedInShell(html, "viewer");
    }
  });

  it("sends a document built from a person's session with a private, no-store policy", async () => {
    const browser = await signedIn("viewer");
    const { response } = await page(
      "/projects",
      browser.cookie(SESSION_COOKIE),
    );
    assertEquals(response.headers.get("cache-control"), "private, no-store");
  });

  it("marks a redirect, a not-found page and a data request private and no-store as well", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    const policy = "private, no-store";

    const redirect = await page("/", cookie);
    assertEquals(redirect.response.status, 302);
    assertEquals(redirect.response.headers.get("cache-control"), policy);

    const guard = await page("/projects");
    assertEquals(guard.response.status, 302);
    assertEquals(guard.response.headers.get("cache-control"), policy);

    const missing = await page("/nope", cookie);
    assertEquals(missing.response.status, 404);
    assertEquals(missing.response.headers.get("cache-control"), policy);

    const data = await fetch(`${appOrigin}/projects`, {
      headers: {
        cookie: `${SESSION_COOKIE}=${cookie}`,
        "x-juniper-route-id": "/",
      },
    });
    const body = await data.text();
    assertEquals(data.status, 200);
    assertEquals(data.headers.get("cache-control"), policy);
    assertStringIncludes(body, "viewer");
    assertFalse(body.includes(cookie));
  });

  it("renders a path that looks like a file as a page, with the person's shell", async () => {
    const browser = await signedIn("viewer");
    const { response, html } = await page(
      "/projects/x.y",
      browser.cookie(SESSION_COOKIE),
    );
    assertEquals(response.status, 200);
    assertSignedInShell(html, "viewer");
    assertEquals(response.headers.get("cache-control"), "private, no-store");
  });

  it("decides what is a page from the decoded path, as routing does", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    const api = await page("/%61pi/me", cookie);
    assertEquals(api.response.status, 403, "the request reached the API");
    assert(api.response.headers.get("cache-control") !== "private, no-store");
    const file = await fetch(`${appOrigin}/%66avicon.svg`, {
      headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
    });
    await file.body?.cancel();
    assertEquals(file.status, 200);
    assert(file.headers.get("cache-control") !== "private, no-store");
  });

  it("escapes a username that carries markup, in the shell and in the data the page hydrates from", async () => {
    const browser = await signedIn("hostile");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    for (const path of ["/projects", "/documents/apollo-brief"]) {
      const { html } = await page(path, cookie);
      assertSignedInShell(html, escapedHtml(HOSTILE_USERNAME));
      assertFalse(html.includes("<img"), "markup from the name is live");
      assertStringIncludes(
        html,
        "\\u003c/script>\\u003cimg src=x onerror=alert(1)>",
        "the hydration data carries the name with its angle brackets escaped",
      );
      assertEquals(
        html.match(/<\/script>/g)?.length,
        html.match(/<script/g)?.length,
        "the name closed a script element early",
      );
    }
  });

  it("leaves static files, health checks and the API out of the page policy", async () => {
    const browser = await signedIn("viewer");
    const cookie = `${SESSION_COOKIE}=${browser.cookie(SESSION_COOKIE)}`;
    for (const path of ["/favicon.svg", "/healthz", "/api/me"]) {
      const response = await fetch(`${appOrigin}${path}`, {
        headers: { cookie },
      });
      await response.body?.cancel();
      assert(
        response.headers.get("cache-control") !== "private, no-store",
        path,
      );
    }
  });

  it("keeps every credential, and the session's copy of the entitlements, out of the HTML it renders for a signed-in person", async () => {
    const known = new Set(introspected);
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    assertEquals(await documentsStatus(browser), 200);
    const sessionTokens = [...introspected].filter((token) =>
      !known.has(token)
    );
    assert(sessionTokens.length > 0, "the session's access token was read");

    for (const path of ["/projects", "/documents/apollo-brief"]) {
      const { html } = await page(path, cookie);
      assertSignedInShell(html, "viewer");
      assertFalse(html.includes(cookie), "the session cookie value");
      for (const token of sessionTokens) {
        assertFalse(html.includes(token), "the session's access token");
      }
      for (
        const field of [
          "accessToken",
          "refreshToken",
          "idToken",
          "permissions",
          "organizationId",
          "organizationSlug",
        ]
      ) {
        assertFalse(html.includes(field), field);
      }
    }
  });

  it("renders the same page and data for a document or project the caller can read, cannot read, and that does not exist", async () => {
    const browser = await signedIn("editor");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    const headers = { cookie: `${SESSION_COOKIE}=${cookie}` };
    const shapes = [
      {
        path: (id: string) => `/documents/${id}`,
        ids: ["apollo-brief", "borealis-brief", "no-such-document"],
      },
      {
        path: (id: string) => `/documents/${id}/edit`,
        ids: ["apollo-brief", "borealis-brief", "no-such-document"],
      },
      {
        path: (id: string) => `/projects/${id}`,
        ids: ["apollo", "borealis", "no-such-project"],
      },
    ];
    const seenFor = async (path: string, id: string) => {
      const withoutId = (text: string) =>
        text.replaceAll(id, "{id}").replace(
          /sessionExpiresIn\W+\d+/g,
          "sessionExpiresIn",
        );
      const document = await page(path, cookie);
      const data = await fetch(`${appOrigin}${path}`, {
        headers: { ...headers, "x-juniper-route-id": "/" },
      });
      return {
        status: document.response.status,
        html: withoutId(document.html),
        dataStatus: data.status,
        data: withoutId(await data.text()),
      };
    };
    for (const { path, ids } of shapes) {
      const [readable, ...others] = await Promise.all(
        ids.map((id) => seenFor(path(id), id)),
      );
      assertEquals(readable.status, 200, path("{id}"));
      assertSignedInShell(readable.html, "editor");
      for (const [index, other] of others.entries()) {
        const label = `${path("{id}")} for ${ids[index + 1]}`;
        assertEquals(other.status, readable.status, label);
        assertEquals(other.dataStatus, readable.dataStatus, label);
        assert(other.html === readable.html, `${label}: the HTML differs`);
        assert(other.data === readable.data, `${label}: the data differs`);
      }
    }
  });

  it("renders the session-ended page, not the signed-in shell, once the session's row is destroyed", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    assertSignedInShell((await page("/projects", cookie)).html, "viewer");

    await signOut(browser);

    const { response, html } = await page("/projects", cookie);
    assertEquals(response.status, 200);
    assertSessionEnded(html);
    assertSessionEnded((await page("/documents/apollo-brief", cookie)).html);
  });

  it("renders the session-ended page for a cookie that names no session", async () => {
    const { response, html } = await page("/projects", "not-a-session");
    assertEquals(response.status, 200);
    assertSessionEnded(html);
  });

  it("reads a session past its maximum age as signed out", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    assertSignedInShell((await page("/projects", cookie)).html, "viewer");

    const client = new Client({ connectionString: appEnv.DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        "UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [cookie],
      );
    } finally {
      await client.end();
    }

    assertSessionEnded((await page("/projects", cookie)).html);
  });

  it("answers the same cookie from a second app process on the same database", async () => {
    const browser = await signedIn("viewer");
    const cookie = browser.cookie(SESSION_COOKIE)!;
    const second = await startApp(appEnv);
    const secondOrigin = `http://127.0.0.1:${second.port}`;
    try {
      const session = await sessionOf(browser, secondOrigin);
      assertEquals(session.isAuthenticated, true);
      assertEquals(session.user?.sub, "viewer");

      await signOut(browser, secondOrigin);
      assertEquals(
        (await sessionWithCookie(cookie)).isAuthenticated,
        false,
        "a sign-out on one process ends the session for the other",
      );
    } finally {
      await stop(second.child);
      await second.echoed;
    }
  });

  it("keeps a person signed in across a restart of the app", async () => {
    const browser = await signedIn("viewer");
    await restartApp(appEnv);
    const session = await sessionOf(browser);
    assertEquals(session.isAuthenticated, true);
    assertEquals(session.user?.sub, "viewer");
    assertEquals(await documentsStatus(browser), 200);
  });

  it("keeps sessions readable across a secret rotation, and seals new ones under the new secret", async () => {
    const earlier = await signedIn("viewer");
    const replacement = base64url(crypto.getRandomValues(new Uint8Array(32)));
    try {
      await restartApp({
        ...appEnv,
        SESSION_SECRET: `${replacement},${sessionSecret}`,
      });
      assertEquals(
        (await sessionOf(earlier)).isAuthenticated,
        true,
        "a session sealed under the previous secret still reads while it is listed",
      );
      const later = await signedIn("editor");

      await restartApp({ ...appEnv, SESSION_SECRET: replacement });
      assertEquals(
        (await sessionOf(later)).isAuthenticated,
        true,
        "a session created during the rotation was sealed under the new secret",
      );
      assertEquals(
        (await sessionOf(earlier)).isAuthenticated,
        false,
        "dropping the previous secret ends what was sealed under it",
      );
    } finally {
      await restartApp(appEnv);
    }
  });
});

Deno.test("refuses app startup without a usable SESSION_SECRET, naming it", async () => {
  const cases = [
    ["", "SESSION_SECRET is not set"],
    ["too-short", "SESSION_SECRET entries must each have at least 32 bytes"],
    ["x".repeat(31), "SESSION_SECRET entries must each have at least 32 bytes"],
    [
      "a-valid-session-secret-of-32-bytes-or-more,",
      "SESSION_SECRET is a comma-separated list",
    ],
    ["x".repeat(32), ""],
  ];
  for (const [configured, message] of cases) {
    const { code, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        configured === ""
          ? 'await import("./main.ts"); Deno.exit(0);'
          : 'await import("./config.ts")',
      ],
      cwd: import.meta.dirname,
      env: {
        APP_ENV: "",
        OTEL_DENO: "false",
        APP_ORIGIN: "http://127.0.0.1:1",
        UDIBO_ISSUER: "http://127.0.0.1:1",
        UDIBO_CLIENT_ID: "boot-test",
        UDIBO_CLIENT_SECRET: "boot-test-secret",
        DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
        SESSION_SECRET: configured,
      },
      stdout: "null",
      stderr: "piped",
    }).output();
    const diagnostic = new TextDecoder().decode(stderr);
    assertEquals(code, message ? 1 : 0, `SESSION_SECRET=${configured}`);
    assertStringIncludes(diagnostic, message);
  }
});

Deno.test("hides developer diagnostics when APP_ENV is unset", async () => {
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      'Deno.env.delete("APP_ENV"); const { loader } = await import("./routes/main.ts"); const { RouterContextProvider } = await import("react-router"); console.log(JSON.stringify(loader({ request: new Request("http://127.0.0.1/"), context: new RouterContextProvider() })));',
    ],
    cwd: import.meta.dirname,
    env: {
      APP_ENV: "",
      APP_ORIGIN: "http://127.0.0.1:1",
      UDIBO_ISSUER: "http://127.0.0.1:1",
      UDIBO_CLIENT_ID: "loader-test",
      UDIBO_CLIENT_SECRET: "loader-test-secret",
      SESSION_SECRET: "loader-test-session-secret-of-32-bytes-or-more",
      DATABASE_URL: "postgres://127.0.0.1:1/unused",
      OTEL_DENO: "false",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(code, 0, new TextDecoder().decode(stderr));
  assertEquals(JSON.parse(new TextDecoder().decode(stdout)), {
    session: {
      isAuthenticated: false,
      user: null,
      sessionExpiresIn: null,
      logoutUrl: null,
    },
    accountUrl: `http://127.0.0.1:1/security?return_to=${
      encodeURIComponent("http://127.0.0.1:1/projects")
    }`,
    isDevelopment: false,
  });
});
