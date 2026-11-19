import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import { routeContext } from "../test/route-context.ts";
import { APP_NAME } from "./brand.ts";
import App, { Layout, links, meta, middleware } from "./root.tsx";

function metaArgs(error: unknown): Parameters<typeof meta>[0] {
  return { error } as unknown as Parameters<typeof meta>[0];
}

describe("root", () => {
  it("relays the API's cookies onto the response and marks it as one person's", async () => {
    const { context, setCookies } = routeContext(() => ({ status: 200 }));
    setCookies.push("oauth2_session=; Max-Age=0; Path=/");
    const [relay] = middleware;
    const response = await relay?.(
      {
        context,
        request: new Request("http://localhost:8009/"),
        params: {},
        url: new URL("http://localhost:8009/"),
        pattern: "/",
      },
      () => Promise.resolve(new Response("page")),
    );
    expect(response?.headers.get("set-cookie")).toBe("oauth2_session=; Max-Age=0; Path=/");
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
  });

  it("carries the API's Retry-After on a 429 document, and on no other status", async () => {
    const [relay] = middleware;
    const run = async (status: number): Promise<Response> => {
      const { context } = routeContext(() => ({ status: 200 }), { retryAfter: "30" });
      const response = await relay?.(
        {
          context,
          request: new Request("http://localhost:8009/"),
          params: {},
          url: new URL("http://localhost:8009/"),
          pattern: "/",
        },
        () => Promise.resolve(new Response("page", { status })),
      );
      if (!(response instanceof Response)) throw new Error("the middleware returned no response");
      return response;
    };
    expect((await run(429)).headers.get("retry-after")).toBe("30");
    expect((await run(200)).headers.get("retry-after")).toBeNull();
  });

  it("carries no Retry-After on a 429 the API gave none for", async () => {
    const { context } = routeContext(() => ({ status: 200 }));
    const [relay] = middleware;
    const response = await relay?.(
      {
        context,
        request: new Request("http://localhost:8009/"),
        params: {},
        url: new URL("http://localhost:8009/"),
        pattern: "/",
      },
      () => Promise.resolve(new Response("page", { status: 429 })),
    );
    if (!(response instanceof Response)) throw new Error("the middleware returned no response");
    expect(response.headers.get("retry-after")).toBeNull();
  });

  it("names the product and its icon", () => {
    expect(meta(metaArgs(undefined))).toEqual([{ title: APP_NAME }]);
    expect(links()).toEqual([{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }]);
  });

  it("renders the active page's outlet", () => {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: App,
        children: [{ index: true, Component: () => <h1>Project details</h1> }],
      },
    ]);
    render(<Stub />);
    expect(screen.getByRole("heading", { name: "Project details" })).toBeVisible();
  });

  it("serves an English document with a skip target link and a persistent announcement region", () => {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => (
          <Layout>
            <main id="main">Workspace</main>
          </Layout>
        ),
      },
    ]);
    const page = new DOMParser().parseFromString(renderToStaticMarkup(<Stub />), "text/html");
    expect(page.documentElement.lang).toBe("en");
    expect(page.querySelector("a[href='#main']")?.textContent).toBe("Skip to content");
    expect(page.querySelector("[aria-live=polite]")).toBeTruthy();
    expect(page.querySelector("main")?.textContent).toBe("Workspace");
  });

  it("titles an error page by what stopped it, so a missing page never shares the landing's title", () => {
    const status = (code: number) => ({
      status: code,
      statusText: "",
      internal: false,
      data: null,
    });
    expect(meta(metaArgs(status(404)))).toEqual([{ title: `Page not found · ${APP_NAME}` }]);
    expect(meta(metaArgs(status(403)))).toEqual([{ title: `Not available · ${APP_NAME}` }]);
    expect(meta(metaArgs(new Error("boom")))).toEqual([
      { title: `Something went wrong · ${APP_NAME}` },
    ]);
  });
});
