/** Exercises the runnable demo as a fork, including sign-in and database isolation. */
import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertStringIncludes,
} from "@std/assert";
import { deadline } from "@std/async";
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd";
import { Client } from "pg";

class Browser {
  #cookies = new Map<string, string>();

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      [...this.#cookies].map(([key, value]) => `${key}=${value}`).join("; "),
    );
    const response = await fetch(url, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  async signIn(origin: string): Promise<void> {
    let url = `${origin}/auth/login`;
    for (let hop = 0; hop < 10; hop++) {
      const response = await this.fetch(url);
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) {
        assertEquals(response.status, 200);
        return;
      }
      url = new URL(location, url).href;
    }
    throw new Error("sign-in exceeded ten redirects");
  }

  async api(origin: string, path: string, method = "GET", body?: unknown) {
    const response = await this.fetch(`${origin}/api${path}`, {
      method,
      headers: { "x-csrf": "1", origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }
}

async function stop(child: Deno.ChildProcess): Promise<void> {
  try {
    child.kill();
  } catch (error) {
    if (
      Deno.build.os === "windows" &&
      error instanceof Deno.errors.PermissionDenied
    ) {
      await deadline(child.status, 1000);
      return;
    }
    if (
      !(error instanceof TypeError || error instanceof Deno.errors.NotFound)
    ) {
      throw error;
    }
  }
  await child.status;
}

async function withDemo(
  databaseUrl: string,
  args: string[],
  run: (origin: string, printed: string) => Promise<void>,
): Promise<void> {
  using occupied = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const config = JSON.parse(
    Deno.readTextFileSync(new URL("./deno.json", import.meta.url)),
  );
  const command = /^OTEL_DENO=false (?:DENO_SERVE_ADDRESS=(\S+) )?deno (.+)$/
    .exec(
      config.tasks.demo.command,
    );
  assert(
    command,
    "The demo task must be a Deno command with an optional listener override.",
  );
  const child = new Deno.Command(Deno.execPath(), {
    args: [...command[2].split(/\s+/), ...args],
    cwd: import.meta.dirname,
    env: {
      DATABASE_URL: databaseUrl,
      DENO_SERVE_ADDRESS: command[1] ?? `tcp:127.0.0.1:${occupied.addr.port}`,
      OTEL_DENO: "false",
    },
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const ready = Promise.withResolvers<string>();
  const errors = new Response(child.stderr).text();
  let printed = "";
  const drained = (async () => {
    for await (
      const chunk of child.stdout.pipeThrough(new TextDecoderStream())
    ) {
      printed += chunk;
      if (printed.includes("Ctrl-C stops the demo.")) ready.resolve(printed);
    }
    ready.reject(new Error(`Demo exited before ready: ${await errors}`));
  })();
  try {
    const output = await deadline(ready.promise, 60_000);
    const origin = output.match(
      /Open (http:\/\/127\.0\.0\.1:\d+) and choose Sign in\./,
    )?.[1];
    assert(origin, output);
    await run(origin, output);
  } finally {
    await stop(child);
    await drained;
    await errors;
  }
}

describe("the portal demo", () => {
  const base = `portal_demo_${crypto.randomUUID().slice(0, 8)}_%61`;
  const demoName = `${base}_demo`;
  const neighbor = `${base.replace("%61", "a")}_demo`;
  const configured = new URL(Deno.env.get("DATABASE_URL")!);
  let admin: Client;

  function connection(name: string): Client {
    const url = new URL(configured);
    url.pathname = `/${encodeURIComponent(name)}`;
    return new Client({ connectionString: url.href });
  }

  async function drop(): Promise<void> {
    if (!admin) return;
    try {
      for (const name of [base, demoName, neighbor]) {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  }

  beforeAll(async () => {
    admin = connection("postgres");
    await admin.connect();
    try {
      for (const name of [base, neighbor]) {
        await admin.query(`CREATE DATABASE "${name}"`);
        const db = connection(name);
        await db.connect();
        try {
          await db.query(
            "CREATE TABLE sentinel (value text); INSERT INTO sentinel VALUES ('keep me')",
          );
        } finally {
          await db.end();
        }
      }
      configured.pathname = `/${encodeURIComponent(base)}`;
    } catch (error) {
      await drop();
      throw error;
    }
  });
  afterAll(drop);

  it("demonstrates document access, persistence and isolated reset", async () => {
    await withDemo(configured.href, ["ada"], async (origin, output) => {
      for (const name of ["ada", "carol", "dan", "eve"]) {
        assertStringIncludes(output, name);
      }
      const browser = new Browser();
      await browser.signIn(origin);
      const me = await browser.api(origin, "/me");
      assertEquals(me.status, 200);
      assertEquals(me.body.subject, "ada");
      const listing = await browser.api(origin, "/documents");
      assertEquals(listing.status, 200);
      assertEquals(
        listing.body.documents.map((document: { id: string }) => document.id)
          .sort(),
        ["apollo-brief", "apollo-invoice", "borealis-brief"],
      );
      assert(
        listing.body.documents.every((document: { canRevise: boolean }) =>
          document.canRevise
        ),
      );
      const revised = await browser.api(
        origin,
        "/documents/apollo-brief",
        "PATCH",
        {
          body: "A revised creative brief that survives restart.",
        },
      );
      assertEquals(revised.status, 200);
      assertEquals(
        revised.body.document.body,
        "A revised creative brief that survives restart.",
      );
    });
    for (
      const [persona, ids, via] of [
        ["carol", ["apollo-brief", "apollo-invoice"], "project"],
        ["dan", ["apollo-brief"], "document"],
        ["eve", [], null],
      ] as const
    ) {
      await withDemo(configured.href, [persona], async (origin) => {
        const browser = new Browser();
        await browser.signIn(origin);
        assertEquals((await browser.api(origin, "/me")).body.subject, persona);
        const listing = await browser.api(origin, "/documents");
        assertEquals(listing.status, 200);
        assertEquals(
          listing.body.documents.map((document: { id: string }) => document.id)
            .sort(),
          ids,
        );
        for (const document of listing.body.documents) {
          assertEquals(document.readableVia, via);
          assertEquals(document.canRevise, false);
          const refused = await browser.api(
            origin,
            `/documents/${document.id}`,
            "PATCH",
            { body: "Not allowed" },
          );
          assertEquals(refused.status, 403);
        }
        const hidden = await browser.api(origin, "/documents/borealis-brief");
        const unknown = await browser.api(origin, "/documents/not-a-document");
        assertEquals(hidden.status, 404);
        assertEquals(hidden, unknown);
        if (persona === "dan") {
          assertEquals(
            await browser.api(origin, "/documents/apollo-invoice"),
            unknown,
          );
        }
        if (persona === "eve") {
          assertEquals(
            await browser.api(origin, "/documents/apollo-brief"),
            unknown,
          );
        }
      });
    }
    await withDemo(configured.href, [], async (origin) => {
      const browser = new Browser();
      await browser.signIn(origin);
      const document = await browser.api(origin, "/documents/apollo-brief");
      assertEquals(document.status, 200);
      assertEquals(
        document.body.document.body,
        "A revised creative brief that survives restart.",
      );
    });
    await withDemo(configured.href, ["--reset"], async (origin) => {
      const browser = new Browser();
      await browser.signIn(origin);
      const document = await browser.api(origin, "/documents/apollo-brief");
      assertEquals(document.status, 200);
      assertEquals(
        document.body.document.body,
        "Three concepts, one of them safe.",
      );
      assertEquals(
        (await browser.api(origin, "/documents")).body.documents.length,
        3,
      );
    });
    for (const name of [base, neighbor]) {
      const db = connection(name);
      await db.connect();
      try {
        assertEquals((await db.query("SELECT value FROM sentinel")).rows, [{
          value: "keep me",
        }]);
        assertEquals(
          (await db.query(
            "SELECT to_regclass('public.documents') AS documents",
          ))
            .rows[0].documents,
          null,
        );
      } finally {
        await db.end();
      }
    }
  });
});

const REFUSAL_DEADLINE_MS = 30_000;

async function runDemoToExit(
  args: string[],
  databaseUrl: string,
): Promise<{ code: number; stderr: string }> {
  const signal = AbortSignal.timeout(REFUSAL_DEADLINE_MS);
  const { code, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-P=demo", "demo.ts", ...args],
    cwd: import.meta.dirname,
    env: { DATABASE_URL: databaseUrl, OTEL_DENO: "false" },
    stdin: "null",
    stdout: "null",
    stderr: "piped",
    signal,
  }).output();
  assertFalse(
    signal.aborted,
    `demo.ts ${args.join(" ")} did not exit within ${REFUSAL_DEADLINE_MS} ms`,
  );
  return { code, stderr: new TextDecoder().decode(stderr) };
}

Deno.test("rejects unsafe demo database names and unknown personas before connecting", async () => {
  for (const name of ["", "a".repeat(59), "界".repeat(20)]) {
    const result = await runDemoToExit(
      ["--reset"],
      `postgres://nobody@127.0.0.1:9/${encodeURIComponent(name)}`,
    );
    assertEquals(result.code, 1);
    assertStringIncludes(result.stderr, "1 to 58 UTF-8 bytes");
  }
  const result = await runDemoToExit(
    ["unknown", "--reset"],
    "postgres://nobody@127.0.0.1:9/demo",
  );
  assertEquals(result.code, 1);
  assertStringIncludes(result.stderr, "Usage: deno task demo");
});

Deno.test("exits nonzero without hanging when Postgres accepts the connection and never answers", async () => {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const held: Deno.Conn[] = [];
  const accepting = (async () => {
    try {
      for await (const connection of listener) held.push(connection);
    } catch (error) {
      if (!(error instanceof Deno.errors.BadResource)) throw error;
    }
  })();
  try {
    const result = await runDemoToExit(
      ["--reset"],
      `postgres://nobody@127.0.0.1:${listener.addr.port}/demo`,
    );
    assertEquals(result.code, 1);
    assertStringIncludes(result.stderr, "Cannot reach Postgres at");
  } finally {
    listener.close();
    await accepting;
    for (const connection of held) connection.close();
  }
});

Deno.test("the demo task runs without telemetry export, whose flush at exit can hold the process open", async () => {
  const { tasks } = JSON.parse(
    await Deno.readTextFile(new URL("./deno.json", import.meta.url)),
  );
  assertMatch(tasks.demo.command, /^OTEL_DENO=false /);
});
