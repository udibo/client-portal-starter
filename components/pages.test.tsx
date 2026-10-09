import "@udibo/juniper/utils/global-jsdom";
import { assert, assertEquals, assertFalse } from "@std/assert";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  act,
  configure,
  fireEvent,
  render,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactElement } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useParams,
} from "react-router";
import type { ApiAnswer } from "@/api-client.ts";
import { AppContext } from "./app-context.tsx";
import { type ApiClient, ApiContext } from "./api-context.ts";
import type { DocumentBody, ListingBody } from "./documents.ts";
import { LiveRegion } from "./ui.tsx";
import Projects from "@/routes/projects/index.tsx";
import { ProjectView } from "@/routes/projects/[projectId].tsx";
import Document, {
  DocumentView,
} from "@/routes/documents/[documentId]/index.tsx";
import EditDocument, {
  EditDocumentView,
} from "@/routes/documents/[documentId]/edit.tsx";
import { ErrorBoundary } from "@/routes/main.tsx";
import { AppShell } from "./app-shell.tsx";
import { HttpError } from "@udibo/juniper";
import { SIGNED_OUT } from "@udibo/oauth2/client";
import { OAuth2Provider } from "@udibo/oauth2/react";
import { browserClient } from "@/oauth2/browser-client.ts";

configure({ asyncUtilTimeout: 10_000 });
const mounted: RenderResult[] = [];
afterEach(() => {
  for (const result of mounted.splice(0)) {
    result.unmount();
    result.container.remove();
  }
});

const BRIEF = {
  id: "apollo-brief",
  title: "Apollo creative brief",
  body: "Three concepts, one of them safe.",
  projectId: "apollo",
  projectName: "Apollo rebrand",
  updatedAt: "2026-09-01T10:00:00.000Z",
};
const INVOICE = {
  id: "apollo-invoice",
  title: "Apollo invoice 001",
  body: "Discovery phase, payable in thirty days.",
  projectId: "apollo",
  projectName: "Apollo rebrand",
  updatedAt: "2026-09-02T10:00:00.000Z",
};

function readable(
  document: typeof BRIEF,
  canRevise = true,
  readableVia = "project",
): DocumentBody {
  return { document, readableVia, canRevise, canShare: false };
}

function listing(...documents: (typeof BRIEF)[]): ListingBody {
  return {
    documents: documents.map((document) => ({
      id: document.id,
      title: document.title,
      projectId: document.projectId,
      projectName: document.projectName,
      readableVia: "project",
      canRevise: false,
      canShare: false,
    })),
  };
}

function ok(body: unknown): Promise<ApiAnswer> {
  return Promise.resolve({ status: 200, body });
}

function mount(
  page: ReactElement,
  callApi: ApiClient["callApi"],
  location = "/projects",
): RenderResult {
  const client: ApiClient = { callApi };
  const result = render(
    <MemoryRouter initialEntries={[location]}>
      <ApiContext.Provider value={client}>
        <LiveRegion>{page}</LiveRegion>
      </ApiContext.Provider>
    </MemoryRouter>,
  );
  mounted.push(result);
  return result;
}

function routeProps(documentId: string): Parameters<typeof EditDocument>[0] {
  return { params: { documentId } } as unknown as Parameters<
    typeof EditDocument
  >[0];
}

function EditRoute() {
  return <EditDocument {...routeProps(useParams().documentId!)} />;
}

function DocumentRoute() {
  return <Document {...routeProps(useParams().documentId!)} />;
}

function Location() {
  const { pathname, search } = useLocation();
  return <p data-testid="location">{pathname + search}</p>;
}

function textbox(): HTMLTextAreaElement {
  return screen.getByRole("textbox", {
    name: "Document text",
  }) as HTMLTextAreaElement;
}

function h1s(): string[] {
  return screen.getAllByRole("heading", { level: 1 }).map((heading) =>
    heading.textContent ?? ""
  );
}

describe("the editor", () => {
  it("starts from the opened document's own body, not a draft typed into another", async () => {
    const bodies: Record<string, DocumentBody> = {
      [BRIEF.id]: readable(BRIEF),
      [INVOICE.id]: readable(INVOICE),
    };
    const result = mount(
      <EditDocument {...routeProps(BRIEF.id)} />,
      (path) => ok(bodies[path.split("/").pop()!]),
    );
    await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
    await userEvent.setup().type(textbox(), " A draft for the brief.");
    assertEquals(textbox().value, `${BRIEF.body} A draft for the brief.`);
    result.rerender(
      <MemoryRouter initialEntries={["/projects"]}>
        <ApiContext.Provider
          value={{ callApi: (path) => ok(bodies[path.split("/").pop()!]) }}
        >
          <LiveRegion>
            <EditDocument {...routeProps(INVOICE.id)} />
          </LiveRegion>
        </ApiContext.Provider>
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: `Edit ${INVOICE.title}` });
    assertEquals(
      textbox().value,
      INVOICE.body,
      "B's field holds B's body",
    );
  });

  it("sends one revision however many times the form is submitted, and keeps the draft when saving fails", async () => {
    const sent = Promise.withResolvers<ApiAnswer>();
    let writes = 0;
    const result = mount(
      <EditDocumentView documentId={BRIEF.id} />,
      (_path, init) => {
        if (init?.method === "PATCH") {
          writes++;
          return sent.promise;
        }
        return ok(readable(BRIEF));
      },
    );
    try {
      await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
      await userEvent.setup().clear(textbox());
      await userEvent.setup().type(textbox(), "Two concepts now.");
      const form = result.container.querySelector("form");
      assert(form);
      fireEvent.submit(form);
      fireEvent.submit(form);
      assertEquals(writes, 1, "the second submit must not send another PATCH");
      const save = screen.getByRole("button", { name: "Saving…" });
      assertEquals(save.getAttribute("aria-disabled"), "true");
      assertFalse(save.hasAttribute("disabled"));
      await act(async () => {
        sent.resolve({ status: 502, body: { error: "bad_gateway" } });
        await sent.promise;
      });
      await screen.findAllByText(
        "Could not save your changes. Please try again.",
      );
      assertEquals(textbox().value, "Two concepts now.");
      assert(screen.getByRole("button", { name: "Save changes" }));
    } finally {
      sent.resolve({ status: 502, body: null });
    }
  });

  it("refuses an empty body in the field, moves focus there and sends nothing", async () => {
    let writes = 0;
    const result = mount(
      <EditDocumentView documentId={BRIEF.id} />,
      (_path, init) => {
        if (init?.method === "PATCH") writes++;
        return ok(readable(BRIEF));
      },
    );
    await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
    await userEvent.setup().clear(textbox());
    await userEvent.setup().type(textbox(), "   ");
    screen.getByRole("link", { name: "Cancel" }).focus();
    const form = result.container.querySelector("form");
    assert(form);
    fireEvent.submit(form);
    await screen.findByText("Enter some text before saving.");
    assertEquals(textbox().getAttribute("aria-invalid"), "true");
    assert(
      document.activeElement === textbox(),
      "focus moves to the empty field",
    );
    assertEquals(writes, 0);
  });

  for (
    const [status, body, message] of [
      [
        403,
        { error: "forbidden" },
        "You can view this document but not edit it.",
      ],
      [404, { error: "not_found" }, "This document is no longer available."],
    ] as const
  ) {
    it(`explains a ${status} refusal of the revision as a sentence and keeps the draft`, async () => {
      mount(
        <EditDocumentView documentId={BRIEF.id} />,
        (_path, init) =>
          init?.method === "PATCH"
            ? Promise.resolve({ status, body })
            : ok(readable(BRIEF)),
      );
      await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
      await userEvent.setup().type(textbox(), " Revised.");
      await userEvent.setup().click(
        screen.getByRole("button", { name: "Save changes" }),
      );
      await screen.findAllByText(message);
      assertEquals(textbox().value, `${BRIEF.body} Revised.`);
      assertFalse(screen.queryByText(/read-only|documents:|grant/));
    });
  }

  it("offers sign-in, back to this page, when the session ends mid-edit", async () => {
    mount(
      <EditDocumentView documentId={BRIEF.id} />,
      (_path, init) =>
        init?.method === "PATCH"
          ? Promise.resolve({ status: 401, body: null })
          : ok(readable(BRIEF)),
      `/documents/${BRIEF.id}/edit`,
    );
    await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
    await userEvent.setup().click(
      screen.getByRole("button", { name: "Save changes" }),
    );
    await screen.findAllByText(
      "Your session ended. Sign in to save your changes.",
    );
    assertEquals(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
      `/auth/login?return_to=${
        encodeURIComponent(`/documents/${BRIEF.id}/edit`)
      }`,
    );
    assertEquals(textbox().value, BRIEF.body);
  });

  it("shows a view-only document without an editor", async () => {
    mount(
      <EditDocumentView documentId={BRIEF.id} />,
      () => ok(readable(BRIEF, false)),
    );
    await screen.findByRole("heading", { name: BRIEF.title, level: 1 });
    await screen.findByText("You can view this document but not edit it.");
    assertFalse(screen.queryByRole("textbox"));
    assertFalse(screen.queryByRole("button", { name: "Save changes" }));
    assertEquals(
      screen.getByRole("link", { name: "Back to document" }).getAttribute(
        "href",
      ),
      `/documents/${BRIEF.id}`,
    );
  });

  it("returns to the document with the outcome announced after a save", async () => {
    let body = BRIEF.body;
    mount(
      <>
        <Routes>
          <Route path="/documents/:documentId/edit" element={<EditRoute />} />
          <Route path="/documents/:documentId" element={<DocumentRoute />} />
        </Routes>
        <Location />
      </>,
      async (_path, init) => {
        if (init?.method === "PATCH") {
          body = JSON.parse(String(init.body)).body;
          return { status: 200, body: { document: { ...BRIEF, body } } };
        }
        return await ok(readable({ ...BRIEF, body }));
      },
      `/documents/${BRIEF.id}/edit`,
    );
    await screen.findByRole("heading", { name: `Edit ${BRIEF.title}` });
    await userEvent.setup().clear(textbox());
    await userEvent.setup().type(textbox(), "Two concepts now.");
    await userEvent.setup().click(
      screen.getByRole("button", { name: "Save changes" }),
    );
    await screen.findAllByText("Changes saved.");
    await waitFor(() =>
      assertEquals(
        screen.getByRole("status").textContent?.trim(),
        "Changes saved.",
        "the outcome is announced through the live region that was already in the page",
      )
    );
    await waitFor(() =>
      assertEquals(
        screen.getByTestId("location").textContent,
        `/documents/${BRIEF.id}`,
        "the outcome parameter leaves the URL once announced, so a reload does not announce it again",
      )
    );
    assertEquals(
      screen.getAllByText("Changes saved.").length,
      2,
      "the notice stays on the page beside the live region's copy",
    );
    await screen.findByText("Two concepts now.");
    await waitFor(() =>
      assert(
        document.activeElement ===
          screen.getByRole("heading", { name: BRIEF.title, level: 1 }),
      )
    );
  });
});

describe("the document reader", () => {
  it("moves focus to the title once the document opens, and labels the access", async () => {
    mount(<DocumentView documentId={BRIEF.id} />, () => ok(readable(BRIEF)));
    await screen.findByText(BRIEF.body);
    await waitFor(() =>
      assert(
        document.activeElement ===
          screen.getByRole("heading", { name: BRIEF.title, level: 1 }),
        "focus lands on the h1, not on <body>",
      )
    );
    assert(screen.getByText("Can edit"));
    assert(screen.getByText(/Shared with you through Apollo rebrand/));
    assertEquals(
      screen.getByRole("link", { name: "Edit document" }).getAttribute("href"),
      `/documents/${BRIEF.id}/edit`,
    );
    assertEquals(
      screen.getByRole("link", { name: "Apollo rebrand" }).getAttribute("href"),
      "/projects/apollo",
    );
  });

  it("labels a view-only document and offers no edit link", async () => {
    mount(
      <DocumentView documentId={BRIEF.id} />,
      () => ok(readable(BRIEF, false, "document")),
    );
    await screen.findByText(BRIEF.body);
    assert(screen.getByText("View only"));
    assert(screen.getByText(/Shared directly with you/));
    assertFalse(screen.queryByRole("link", { name: "Edit document" }));
  });

  it("retries a failed load into the document", async () => {
    let calls = 0;
    const second = Promise.withResolvers<ApiAnswer>();
    const result = mount(
      <DocumentView documentId={BRIEF.id} />,
      () =>
        ++calls === 1
          ? Promise.resolve({ status: 502, body: { error: "bad_gateway" } })
          : second.promise,
    );
    try {
      assert(result.container.querySelector('[aria-busy="true"]'));
      assertEquals(h1s(), ["Document"], "one h1 while loading");
      const retry = await screen.findByRole("button", { name: "Retry" });
      assertEquals(h1s(), ["Document"], "one h1 in the error state");
      await waitFor(() =>
        assertEquals(
          screen.getByRole("status").textContent?.trim(),
          "Could not load this document.",
          "the load error is announced",
        )
      );
      await userEvent.setup().click(retry);
      assert(result.container.querySelector('[aria-busy="true"]'));
      assert(
        document.activeElement ===
          screen.getByRole("heading", { level: 1, name: "Document" }),
        "Retry leaves the page, so focus moves to the h1 rather than to <body>",
      );
      await act(async () => {
        second.resolve({ status: 200, body: readable(BRIEF) });
        await second.promise;
      });
      await screen.findByText(BRIEF.body);
      assertEquals(calls, 2);
      assertFalse(result.container.querySelector('[aria-busy="true"]'));
      assertEquals(h1s(), [BRIEF.title]);
    } finally {
      second.resolve({ status: 502, body: null });
    }
  });

  for (
    const { name, page } of [
      {
        name: "the reader",
        page: <DocumentView documentId="apollo-invoice" />,
      },
      {
        name: "the editor",
        page: <EditDocumentView documentId="apollo-invoice" />,
      },
    ]
  ) {
    it(`${name} shows an unshared document as not found, exactly like a missing one`, async () => {
      mount(
        page,
        () => Promise.resolve({ status: 404, body: { error: "not_found" } }),
      );
      await screen.findByRole("heading", {
        name: "Document not found",
        level: 1,
      });
      assertEquals(
        screen.getByRole("link", { name: "Back to projects" }).getAttribute(
          "href",
        ),
        "/projects",
      );
      assertFalse(screen.queryByRole("button", { name: "Retry" }));
    });

    it(`${name} offers sign-in back to this page when the session is gone`, async () => {
      mount(
        page,
        () => Promise.resolve({ status: 401, body: null }),
        "/documents/apollo-invoice",
      );
      await screen.findByText("Your session ended.");
      assertEquals(
        h1s(),
        [name === "the reader" ? "Document" : "Edit document"],
        "one h1 even when the session is gone",
      );
      assertEquals(
        screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
        "/auth/login?return_to=%2Fdocuments%2Fapollo-invoice",
      );
      assertFalse(screen.queryByRole("button", { name: "Retry" }));
    });
  }
});

describe("the project pages", () => {
  it("shows loading, retries a failed listing, and lands on the empty state", async () => {
    const first = Promise.withResolvers<ApiAnswer>();
    let calls = 0;
    const result = mount(<Projects />, (path) => {
      assertEquals(path, "/api/documents?limit=500");
      return ++calls === 1 ? first.promise : ok(listing());
    });
    try {
      assert(result.container.querySelector('[aria-busy="true"]'));
      await act(async () => {
        first.resolve({ status: 502, body: { error: "bad_gateway" } });
        await first.promise;
      });
      const retry = await screen.findByRole("button", { name: "Retry" });
      await waitFor(() =>
        assertEquals(
          screen.getByRole("status").textContent?.trim(),
          "Could not load your projects.",
        )
      );
      await userEvent.setup().click(retry);
      assert(
        document.activeElement ===
          screen.getByRole("heading", { level: 1, name: "Projects" }),
      );
      await screen.findByRole("heading", { name: "No projects shared yet" });
      assertEquals(calls, 2);
      assertFalse(result.container.querySelector('[aria-busy="true"]'));
      assertEquals(
        screen.getByRole("link", { name: "Contact your team" }).getAttribute(
          "href",
        ),
        "mailto:support@example.com",
      );
    } finally {
      first.resolve({ status: 502, body: null });
    }
  });

  it("groups the listing into one card per project with its document count", async () => {
    mount(<Projects />, () => ok(listing(BRIEF, INVOICE)));
    const card = await screen.findByRole("link", { name: /Apollo rebrand/ });
    assertEquals(card.getAttribute("href"), "/projects/apollo");
    assert(card.textContent?.includes("2 documents"));
    assertEquals(screen.getAllByRole("listitem").length, 1);
  });

  function pages(
    ...answers: ApiAnswer[]
  ): { callApi: ApiClient["callApi"]; paths: string[] } {
    const paths: string[] = [];
    return {
      paths,
      callApi: (path) => {
        paths.push(path);
        return Promise.resolve(answers[paths.length - 1]);
      },
    };
  }

  it("follows the listing's cursor across short and empty pages to its last page", async () => {
    const listingPages = pages(
      { status: 200, body: { ...listing(BRIEF), nextCursor: "first" } },
      { status: 200, body: { ...listing(), nextCursor: "a/b+c" } },
      { status: 200, body: { ...listing(INVOICE), nextCursor: null } },
    );
    mount(<Projects />, listingPages.callApi);
    const card = await screen.findByRole("link", { name: /Apollo rebrand/ });
    assert(card.textContent?.includes("2 documents"));
    assertEquals(listingPages.paths, [
      "/api/documents?limit=500",
      "/api/documents?limit=500&cursor=first",
      "/api/documents?limit=500&cursor=a%2Fb%2Bc",
    ]);
  });

  const BOREALIS = {
    ...BRIEF,
    id: "borealis-brief",
    title: "Borealis rollout plan",
    projectId: "borealis",
    projectName: "Borealis rollout",
  };

  it("lists projects by name, whatever order the pages came in", async () => {
    mount(
      <Projects />,
      pages(
        { status: 200, body: { ...listing(BOREALIS), nextCursor: "first" } },
        { status: 200, body: { ...listing(INVOICE, BRIEF), nextCursor: null } },
      ).callApi,
    );
    await screen.findByRole("link", { name: /Apollo rebrand/ });
    assertEquals(
      screen.getAllByRole("heading", { level: 2 }).map((heading) =>
        heading.textContent
      ),
      ["Apollo rebrand", "Borealis rollout"],
    );
  });

  it("lists a project's documents by title, whatever order the pages came in", async () => {
    mount(
      <ProjectView projectId="apollo" />,
      pages(
        { status: 200, body: { ...listing(INVOICE), nextCursor: "first" } },
        { status: 200, body: { ...listing(BRIEF), nextCursor: null } },
      ).callApi,
    );
    await screen.findByRole("heading", { name: "Apollo rebrand", level: 1 });
    const brief = screen.getByRole("link", { name: /Apollo creative brief/ });
    const invoice = screen.getByRole("link", { name: /Apollo invoice 001/ });
    assert(
      brief.compareDocumentPosition(invoice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "the brief is listed before the invoice",
    );
  });

  it("finds a project whose documents are all on a later page", async () => {
    const listingPages = pages(
      { status: 200, body: { ...listing(), nextCursor: "first" } },
      { status: 200, body: { ...listing(INVOICE), nextCursor: null } },
    );
    mount(<ProjectView projectId="apollo" />, listingPages.callApi);
    await screen.findByRole("heading", { name: "Apollo rebrand", level: 1 });
    assertEquals(screen.getAllByText("View only").length, 1);
  });

  it("shows the error state, not a partial listing, when a later page fails", async () => {
    const listingPages = pages(
      { status: 200, body: { ...listing(BRIEF), nextCursor: "first" } },
      { status: 502, body: { error: "bad_gateway" } },
    );
    mount(<Projects />, listingPages.callApi);
    await screen.findByRole("button", { name: "Retry" });
    assertFalse(screen.queryByRole("link", { name: /Apollo rebrand/ }));
    assertFalse(
      screen.queryByRole("heading", { name: "No projects shared yet" }),
    );
  });

  it("lists a project's documents with product-focused access labels", async () => {
    mount(
      <ProjectView projectId="apollo" />,
      () => ok(listing(BRIEF, INVOICE)),
    );
    await screen.findByRole("heading", { name: "Apollo rebrand", level: 1 });
    assertEquals(
      screen.getByRole("link", { name: /Apollo creative brief/ }).getAttribute(
        "href",
      ),
      `/documents/${BRIEF.id}`,
    );
    assertEquals(screen.getAllByText("View only").length, 2);
  });

  it("retries a failed project load and treats a project with nothing shared as not found", async () => {
    let calls = 0;
    const second = Promise.withResolvers<ApiAnswer>();
    mount(
      <ProjectView projectId="borealis" />,
      () =>
        ++calls === 1
          ? Promise.resolve({ status: 502, body: { error: "bad_gateway" } })
          : second.promise,
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    assertEquals(h1s(), ["Project"], "one h1 in the error state");
    await userEvent.setup().click(retry);
    assert(
      document.activeElement ===
        screen.getByRole("heading", { level: 1, name: "Project" }),
    );
    await act(async () => {
      second.resolve({ status: 200, body: listing(BRIEF) });
      await second.promise;
    });
    await screen.findByRole("heading", { name: "Project not found", level: 1 });
    assertEquals(calls, 2);
    assertEquals(
      screen.getByRole("link", { name: "Back to projects" }).getAttribute(
        "href",
      ),
      "/projects",
    );
  });

  it("sends a signed-out person to sign in, back to the projects page", async () => {
    mount(
      <Projects />,
      () => Promise.resolve({ status: 401, body: null }),
      "/projects",
    );
    await screen.findByText("Your session ended.");
    assertEquals(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
      "/auth/login?return_to=%2Fprojects",
    );
  });
});

describe("product copy", () => {
  for (
    const { name, page, callApi } of [
      {
        name: "Projects",
        page: <Projects />,
        callApi: () => ok(listing(BRIEF, INVOICE)),
      },
      {
        name: "a project",
        page: <ProjectView projectId="apollo" />,
        callApi: () => ok(listing(BRIEF, INVOICE)),
      },
      {
        name: "a document",
        page: <DocumentView documentId={BRIEF.id} />,
        callApi: () => ok(readable(BRIEF)),
      },
      {
        name: "the editor",
        page: <EditDocumentView documentId={BRIEF.id} />,
        callApi: () => ok(readable(BRIEF)),
      },
    ]
  ) {
    it(`${name} explains no authorization, even in development`, async () => {
      const result = mount(
        <AppContext.Provider
          value={{
            session: {
              isAuthenticated: true,
              user: { sub: "viewer" },
              sessionExpiresIn: null,
              logoutUrl: null,
            },
            accountUrl: "",
            isDevelopment: true,
          }}
        >
          {page}
        </AppContext.Provider>,
        callApi,
      );
      await screen.findByRole("heading", { level: 1 });
      assertFalse(result.container.querySelector("details"));
      assertFalse(
        screen.queryByText(/authorized|tenant|token|claim|Udibo|documents:/i),
      );
    });
  }
});

describe("the app shell", () => {
  it("names the account menu by the person and its purpose", async () => {
    mount(
      <OAuth2Provider
        client={browserClient}
        initialState={{
          isAuthenticated: true,
          isLoading: false,
          user: { sub: "ada", username: "ada", permissions: [] },
        }}
      >
        <AppShell />
      </OAuth2Provider>,
      () => ok(listing()),
    );
    const menu = await screen.findByRole("button", {
      name: "ada, account menu",
    });
    assertEquals(menu.getAttribute("aria-expanded"), "false");
    assertFalse(screen.queryByLabelText("Homepage"));
  });
});

describe("the error boundary", () => {
  function boundary(error: unknown, isDevelopment: boolean) {
    return (
      <ErrorBoundary
        {...({
          error,
          loaderData: { session: SIGNED_OUT, accountUrl: "", isDevelopment },
          resetErrorBoundary: () => {},
          params: {},
        } as unknown as Parameters<typeof ErrorBoundary>[0])}
      />
    );
  }

  it("renders the not-found page for a 404, with one h1", async () => {
    mount(
      boundary(new HttpError(404, "Page not found"), false),
      () => Promise.reject(new Error("unused")),
    );
    await screen.findByRole("heading", { level: 1, name: "Page not found" });
    assertEquals(h1s(), ["Page not found"]);
    assertFalse(screen.queryByText("Something went wrong"));
  });

  it("keeps a server error's text off the page unless development is explicit", async () => {
    const result = mount(
      boundary(new Error("upstream detail"), false),
      () => Promise.reject(new Error("unused")),
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "Something went wrong",
    });
    assertFalse(screen.queryByText("upstream detail"));
    assert(screen.getByRole("button", { name: "Try again" }));
    result.unmount();
    mount(
      boundary(new Error("upstream detail"), true),
      () => Promise.reject(new Error("unused")),
    );
    await screen.findByText("upstream detail");
  });
});
