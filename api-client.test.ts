import { assertEquals } from "@std/assert";
import { describe, it } from "@std/testing/bdd";

import { callApi } from "./api-client.ts";

async function withEchoServer(
  run: (origin: string) => Promise<void>,
): Promise<void> {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    async (request) =>
      Response.json({
        method: request.method,
        csrf: request.headers.get("x-csrf"),
        contentType: request.headers.get("content-type"),
        body: await request.text(),
      }),
  );
  try {
    await run(`http://127.0.0.1:${server.addr.port}`);
  } finally {
    await server.shutdown();
  }
}

describe("the API client", () => {
  it("sends the CSRF header the BFF requires on every request", async () => {
    await withEchoServer(async (origin) => {
      const read = await callApi(`${origin}/api/documents`);
      assertEquals(read.status, 200);
      assertEquals(
        (read.body as { csrf: string | null; method: string }).csrf,
        "1",
        "without x-csrf the BFF refuses the cookie-carrying request, so every page would read as signed out",
      );
      const patched = await callApi(`${origin}/api/documents/a`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "b" }),
      });
      assertEquals(
        patched.body,
        {
          method: "PATCH",
          csrf: "1",
          contentType: "application/json",
          body: '{"body":"b"}',
        },
      );
    });
  });
});
