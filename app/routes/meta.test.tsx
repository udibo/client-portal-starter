import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import { errorResponse } from "../../test/render.tsx";
import { APP_NAME, TAGLINE } from "../brand.ts";
import { ErrorBoundary as RootErrorBoundary } from "../root.tsx";
import { ErrorBoundary as EditErrorBoundary, meta as documentEdit } from "./document-edit.tsx";
import { ErrorBoundary as DocumentErrorBoundary, meta as documentPage } from "./document.tsx";
import DocumentsIndex, { loader as documentsIndex } from "./documents-index.tsx";
import { meta as home } from "./home.tsx";
import NotFound, { loader as notFoundLoader, meta as notFound } from "./not-found.tsx";
import { ErrorBoundary as ProjectErrorBoundary, meta as project } from "./project.tsx";
import { ErrorBoundary as ProjectsErrorBoundary, meta as projects } from "./projects.tsx";
import { meta as workspace } from "./workspace.tsx";

type Args<T extends (...args: never[]) => unknown> = Parameters<T>[0];

describe("page titles", () => {
  it("names each page, then the product", () => {
    expect([projects(), notFound(), workspace()].map((pageMeta) => pageMeta[0])).toEqual(
      ["Projects", "Page not found", "Projects"].map((page) => ({
        title: `${page} · ${APP_NAME}`,
      })),
    );
    expect(home()).toEqual([{ title: APP_NAME }, { name: "description", content: TAGLINE }]);
  });

  it("names a project or document page after what it shows, and falls back before it loads", () => {
    const opened = { document: { title: "Apollo creative brief" } };
    const cases: [unknown, string][] = [
      [
        project({ loaderData: { name: "Apollo rebrand" } } as unknown as Args<typeof project>),
        "Apollo rebrand",
      ],
      [project({ loaderData: undefined } as unknown as Args<typeof project>), "Project"],
      [
        documentPage({ loaderData: opened } as unknown as Args<typeof documentPage>),
        "Apollo creative brief",
      ],
      [documentPage({ loaderData: undefined } as unknown as Args<typeof documentPage>), "Document"],
      [
        documentEdit({ loaderData: opened } as unknown as Args<typeof documentEdit>),
        "Edit Apollo creative brief",
      ],
      [
        documentEdit({ loaderData: undefined } as unknown as Args<typeof documentEdit>),
        "Edit document",
      ],
    ];
    for (const [descriptors, page] of cases) {
      expect(descriptors).toEqual([{ title: `${page} · ${APP_NAME}` }]);
    }
  });

  it("sends /documents to Projects and answers an unknown path 404", () => {
    expect(documentsIndex().headers.get("location")).toBe("/projects");
    expect(DocumentsIndex()).toBeNull();
    expect(NotFound()).toBeNull();
    let thrown: unknown;
    try {
      notFoundLoader();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ init: { status: 404 } });
  });
});

describe("the root error boundary", () => {
  it("loads the page again when the person asks to try again", async () => {
    let loads = 0;
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        loader: () => {
          loads += 1;
          return null;
        },
        Component: () => <h1>Recovered</h1>,
        ErrorBoundary: RootErrorBoundary as never,
        HydrateFallback: () => null,
      },
    ]);
    render(
      <Stub initialEntries={["/"]} hydrationData={{ errors: { root: errorResponse(500) } }} />,
    );
    await userEvent.setup().click(screen.getByRole("link", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Recovered" })).toBeInTheDocument();
    expect(loads).toBe(1);
  });
});

describe("the page error boundaries", () => {
  it.each([
    ["projects", ProjectsErrorBoundary],
    ["project", ProjectErrorBoundary],
    ["document", DocumentErrorBoundary],
    ["edit", EditErrorBoundary],
  ] as const)(
    "shows the %s page's not-found as one that may simply not be shared",
    async (_, Boundary) => {
      const Stub = createRoutesStub([
        {
          id: "page",
          path: "/",
          Component: () => null,
          ErrorBoundary: Boundary as never,
          HydrateFallback: () => null,
        },
      ]);
      render(
        <Stub initialEntries={["/"]} hydrationData={{ errors: { page: errorResponse(404) } }} />,
      );
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
      expect(screen.getByText(/or you can't see it/)).toBeInTheDocument();
    },
  );
});
