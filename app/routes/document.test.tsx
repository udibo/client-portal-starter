import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderPage, routeArgs } from "../../test/render.tsx";
import { formPost, pageRequest, routeContext } from "../../test/route-context.ts";
import type { DocumentBody } from "../lib/documents.ts";
import EditDocument, { EMPTY_BODY, action, loader as editLoader } from "./document-edit.tsx";
import DocumentPage, { loader } from "./document.tsx";

const OPENED: DocumentBody = {
  document: {
    id: "apollo-brief",
    title: "Apollo creative brief",
    body: "Three concepts, one of them safe.",
    projectId: "apollo",
    projectName: "Apollo rebrand",
    updatedAt: "2026-10-01T12:00:00.000Z",
  },
  readableVia: "document",
  canRevise: true,
  canShare: false,
};

const VIEW_ONLY: DocumentBody = { ...OPENED, readableVia: "project", canRevise: false };

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("document loader", () => {
  it("asks the API for the document by its encoded id and says whether it was just saved", async () => {
    const { context, calls } = routeContext(() => ({ status: 200, body: OPENED }));
    const loaded = await loader(
      routeArgs(pageRequest("/documents/a%2Fb?saved=1"), context, { documentId: "a/b" }),
    );
    expect(calls.map((call) => call.path)).toEqual(["/api/documents/a%2Fb"]);
    expect(loaded).toEqual({ ...OPENED, saved: true });
  });

  it("shows a document the person cannot read as not found, exactly like a missing one", async () => {
    const { context } = routeContext(() => ({ status: 404, body: { error: "not_found" } }));
    for (const load of [loader, editLoader]) {
      const refusal = await refusalOf(
        load(routeArgs(pageRequest("/documents/x"), context, { documentId: "x" })),
      );
      expect(refusal).toMatchObject({ init: { status: 404 } });
    }
  });

  it("sends a signed-out person to sign in, back to the document", async () => {
    const { context } = routeContext(() => ({ status: 401 }));
    const refusal = await refusalOf(
      loader(routeArgs(pageRequest("/documents/x?y=1"), context, { documentId: "x" })),
    );
    expect(refusal instanceof Response && refusal.headers.get("location")).toBe(
      `/auth/login?return_to=${encodeURIComponent("/documents/x?y=1")}`,
    );
  });
});

describe("Document page", () => {
  it("shows the document, its date, how it was shared, and Edit for someone who may revise it", async () => {
    renderPage(DocumentPage, { loaderData: { ...OPENED, saved: false } });
    expect(screen.getByRole("heading", { level: 1, name: "Apollo creative brief" })).toBeVisible();
    expect(screen.getByText("Can edit")).toHaveClass("bg-accent", "text-accent-ink");
    const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(trail.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(trail.getByText("Apollo creative brief")).toHaveAttribute("aria-current", "page");
    const levels = trail.getAllByRole("listitem");
    expect(levels.map((level) => level.querySelector("[aria-hidden]")?.textContent)).toEqual([
      undefined,
      "/",
      "/",
    ]);
    expect(screen.getByRole("time").parentElement?.textContent).toMatch(
      /^Updated .+ · Shared directly with you$/,
    );
    expect(screen.getByText(/Shared directly with you/)).toBeInTheDocument();
    expect(screen.getByText("Oct 1, 2026")).toHaveAttribute("datetime", OPENED.document.updatedAt);
    expect(screen.getByText("Three concepts, one of them safe.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit document" })).toHaveAttribute(
      "href",
      "/documents/apollo-brief/edit",
    );
    expect(screen.getByRole("link", { name: "Apollo rebrand" })).toHaveAttribute(
      "href",
      "/projects/apollo",
    );
    expect(screen.queryByText("Changes saved.")).not.toBeInTheDocument();
  });

  it("labels a document shared through its project as view only, with no Edit", async () => {
    renderPage(DocumentPage, { loaderData: { ...VIEW_ONLY, saved: false } });
    expect(screen.getByText("View only")).toHaveClass("border-border", "text-ink-muted");
    expect(screen.getByText(/Shared with you through Apollo rebrand/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit document" })).not.toBeInTheDocument();
  });

  it("names the project link and share context when the API has no project name", () => {
    renderPage(DocumentPage, {
      loaderData: {
        ...VIEW_ONLY,
        document: { ...OPENED.document, projectName: null },
        saved: false,
      },
    });
    expect(screen.getByRole("link", { name: "Project" })).toHaveAttribute(
      "href",
      "/projects/apollo",
    );
    expect(screen.getByText(/Shared with you through this project/)).toBeVisible();
  });

  it("says the changes were saved when it was reached from a save", async () => {
    renderPage(DocumentPage, { loaderData: { ...OPENED, saved: true } });
    expect(screen.getByText("Changes saved.")).toBeInTheDocument();
  });
});

describe("edit action", () => {
  const path = "/documents/apollo-brief/edit";
  const params = { documentId: "apollo-brief" };

  it("loads the editor through the encoded document API and preserves a missing or ended result on save", async () => {
    const { context, calls } = routeContext(() => ({ status: 200, body: OPENED }));
    expect(
      await editLoader(routeArgs(pageRequest(path), context, { documentId: "team/a" })),
    ).toEqual(OPENED);
    expect(calls.map(({ path: called }) => called)).toEqual(["/api/documents/team%2Fa"]);
    for (const [status, expected] of [
      [401, { status: 302 }],
      [404, { init: { status: 404 } }],
    ] as const) {
      const failed = routeContext(() => ({ status }));
      const refusal = await refusalOf(
        action(routeArgs(formPost(path, { body: "revision" }), failed.context, params)),
      );
      expect(refusal).toMatchObject(expected);
    }
  });

  it("refuses an empty body in the field and sends nothing", async () => {
    const { context, calls } = routeContext(() => ({ status: 200 }));
    expect(await action(routeArgs(formPost(path, { body: "   " }), context, params))).toEqual({
      draft: "",
      fieldError: EMPTY_BODY,
    });
    expect(calls).toEqual([]);
  });

  it("sends the trimmed revision once and returns to the document, saying it was saved", async () => {
    const { context, calls } = routeContext(() => ({ status: 200, body: { document: {} } }));
    const response = await action(
      routeArgs(formPost(path, { body: " Two concepts now. " }), context, params),
    );
    expect(calls.map(({ method, path: called, body }) => [method, called, body])).toEqual([
      ["PATCH", "/api/documents/apollo-brief", { body: "Two concepts now." }],
    ]);
    expect(calls[0]?.headers.get("x-csrf")).toBe("1");
    expect(response instanceof Response && response.headers.get("location")).toBe(
      "/documents/apollo-brief?saved=1",
    );
  });

  it.each([
    [400, { draft: "Draft", fieldError: EMPTY_BODY }],
    [403, { draft: "Draft", error: "You can view this document but not edit it any more." }],
    [502, { draft: "Draft", error: "Could not save your changes. Please try again." }],
  ])("explains a %i refusal in a sentence and keeps the draft", async (status, expected) => {
    const { context } = routeContext(() => ({ status, body: { error: "refused" } }));
    expect(await action(routeArgs(formPost(path, { body: "Draft" }), context, params))).toEqual(
      expected,
    );
  });

  it.each([
    ["30", "Too many requests right now. Try again in 30 seconds."],
    [undefined, "Too many requests right now. Try again shortly."],
  ])(
    "tells a person whose save was refused with 429 to wait (Retry-After %s) and keeps the draft",
    async (retryAfter, error) => {
      const { context } = routeContext(() => ({
        status: 429,
        body: {},
        ...(retryAfter === undefined ? {} : { headers: { "retry-after": retryAfter } }),
      }));
      expect(await action(routeArgs(formPost(path, { body: "Draft" }), context, params))).toEqual({
        draft: "Draft",
        error,
      });
    },
  );

  it("shows a document that disappeared as not found", async () => {
    const { context } = routeContext(() => ({ status: 404, body: { error: "not_found" } }));
    const refusal = await refusalOf(
      action(routeArgs(formPost(path, { body: "Draft" }), context, params)),
    );
    expect(refusal).toMatchObject({ init: { status: 404 } });
  });
});

describe("Edit page", () => {
  it("starts the editor from the document's own body, with Save and Cancel", async () => {
    renderPage(EditDocument, { loaderData: OPENED });
    expect(
      screen.getByRole("heading", { level: 1, name: "Edit Apollo creative brief" }),
    ).toBeVisible();
    const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(trail.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(trail.getByRole("link", { name: "Apollo creative brief" })).toHaveAttribute(
      "href",
      "/documents/apollo-brief",
    );
    expect(trail.getByText("Edit")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("textbox", { name: "Document text" })).toHaveValue(
      "Three concepts, one of them safe.",
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/documents/apollo-brief",
    );
  });

  it("keeps the draft and marks the field when a save was refused", async () => {
    renderPage(EditDocument, {
      loaderData: OPENED,
      actionData: { draft: "", fieldError: EMPTY_BODY },
    });
    const field = screen.getByRole("textbox", { name: "Document text" });
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(EMPTY_BODY);
  });

  it("shows a view-only document without an editor", async () => {
    renderPage(EditDocument, { loaderData: VIEW_ONLY });
    expect(screen.getByText("You can view this document but not edit it.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to document" })).toHaveAttribute(
      "href",
      "/documents/apollo-brief",
    );
  });
});
