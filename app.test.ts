/**
 * This portal's own tests, run with `deno task test` against a fake
 * tenant from `@udibo/oauth2/testing`. They start the portal as a subprocess
 * configured the way the README configures it, on a throwaway database created
 * on `DATABASE_URL`'s server and filled with the demonstration seed, and drive
 * it as a browser and as an API client.
 *
 * @module
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd";
import { Client } from "pg";

import { createFakeTenant, type FakeTenant } from "@udibo/oauth2/testing";

import { pageTitle, REALM } from "./brand.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { seedDatabase } from "./db/seed.ts";

const CLIENT = { id: "client-portal", secret: "client-portal-secret" };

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
  #accepting: Promise<void> = Promise.resolve();

  readonly origin = `http://127.0.0.1:${this.#listener.addr.port}`;

  relayTo(port: number): void {
    this.#accepting = (async () => {
      for await (const client of this.#listener) {
        this.#relays.push(this.#relay(client, port));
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
  const echoed = echo.pipeTo(Deno.stderr.writable, { preventClose: true });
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
  let heldOrigin: HeldOrigin;
  let appOrigin: string;
  const databaseName = `client_portal_test_${crypto.randomUUID().slice(0, 8)}`;

  async function setUp(): Promise<void> {
    tenantServer = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen() {} },
      (request) => tenant.fetch(request),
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
    for (const id of ["editor", "viewer", "colleague", "outsider"]) {
      await tenant.addUser({ id, username: id });
    }
    tenant.addOrganization({ id: "org-northwind", slug: "northwind" });
    tenant.addMember("org-northwind", "colleague");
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

    const databaseUrl = new URL(Deno.env.get("DATABASE_URL")!);
    await onDatabaseServer(`CREATE DATABASE "${databaseName}"`);
    databaseUrl.pathname = `/${databaseName}`;
    await migrateDatabase(databaseUrl.href);
    await seedDatabase(databaseUrl.href);

    app = new Deno.Command(Deno.execPath(), {
      args: ["run", "-P=serve", "--env-file", "main.ts"],
      cwd: import.meta.dirname,
      env: {
        APP_ORIGIN: appOrigin,
        UDIBO_ISSUER: tenant.issuer,
        UDIBO_CLIENT_ID: CLIENT.id,
        UDIBO_CLIENT_SECRET: CLIENT.secret,
        DATABASE_URL: databaseUrl.href,
        DENO_SERVE_ADDRESS: "tcp:127.0.0.1:0",
      },
      stdout: "null",
      stderr: "piped",
    }).spawn();
    const listening = listeningPort(app, 30_000);
    appStderr = listening.echoed;
    heldOrigin.relayTo(await listening.port);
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
});

Deno.test("hides developer diagnostics when APP_ENV is unset", async () => {
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      'Deno.env.delete("APP_ENV"); const { loader } = await import("./routes/main.ts"); console.log(JSON.stringify(loader({ request: new Request("http://127.0.0.1/") })));',
    ],
    cwd: import.meta.dirname,
    env: {
      APP_ENV: "",
      APP_ORIGIN: "http://127.0.0.1:1",
      UDIBO_ISSUER: "http://127.0.0.1:1",
      UDIBO_CLIENT_ID: "loader-test",
      UDIBO_CLIENT_SECRET: "loader-test-secret",
      DATABASE_URL: "postgres://127.0.0.1:1/unused",
      OTEL_DENO: "false",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(code, 0, new TextDecoder().decode(stderr));
  assertEquals(JSON.parse(new TextDecoder().decode(stdout)), {
    hasSession: false,
    accountUrl: `http://127.0.0.1:1/security?return_to=${
      encodeURIComponent("http://127.0.0.1:1/projects")
    }`,
    isDevelopment: false,
  });
});
