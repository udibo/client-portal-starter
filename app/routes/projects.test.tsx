import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { renderPage, routeArgs } from "../../test/render.tsx";
import { pageRequest, routeContext } from "../../test/route-context.ts";
import { SUPPORT_EMAIL } from "../brand.ts";
import type { DocumentRow } from "../lib/documents.ts";
import Project, { loader as projectLoader } from "./project.tsx";
import Projects, { loader } from "./projects.tsx";

function row(
  id: string,
  projectId: string,
  projectName: string,
  title: string,
  canRevise: boolean,
): DocumentRow {
  return { id, title, projectId, projectName, readableVia: "document", canRevise, canShare: false };
}

const BRIEF = row("apollo-brief", "apollo", "Apollo rebrand", "Apollo creative brief", true);
const INVOICE = row("apollo-invoice", "apollo", "Apollo rebrand", "Apollo invoice 001", false);
const PLAN = row("borealis-brief", "borealis", "Borealis rollout", "Borealis rollout plan", false);

function listing(...documents: DocumentRow[]) {
  return routeContext(() => ({ status: 200, body: { documents, nextCursor: null } }));
}

describe("projects loader", () => {
  it("groups what the person can read into one entry per project", async () => {
    const { context } = listing(PLAN, INVOICE, BRIEF);
    expect(await loader(routeArgs(pageRequest("/projects"), context))).toEqual({
      projects: [
        { id: "apollo", name: "Apollo rebrand", count: 2 },
        { id: "borealis", name: "Borealis rollout", count: 1 },
      ],
    });
  });
});

describe("Projects page", () => {
  it("shows one card per project with its document count, linking to the project", async () => {
    renderPage(Projects, {
      loaderData: {
        projects: [
          { id: "apollo", name: "Apollo rebrand", count: 2 },
          { id: "borealis", name: "Borealis rollout", count: 1 },
        ],
      },
    });
    const [apollo, borealis] = screen.getAllByRole("listitem");
    expect(apollo).toHaveTextContent("Apollo rebrand2 documents");
    expect(within(borealis as HTMLElement).getByText("1 document", { exact: true })).toBeVisible();
    expect(within(apollo as HTMLElement).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/apollo",
    );
  });

  it("says nothing is shared yet, and how to reach the team, when the list is empty", async () => {
    renderPage(Projects, { loaderData: { projects: [] } });
    expect(screen.getByRole("heading", { name: "No projects shared yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact your team" })).toHaveAttribute(
      "href",
      `mailto:${SUPPORT_EMAIL}`,
    );
  });
});

describe("project loader", () => {
  it("keeps the project's own documents and names the project", async () => {
    const { context } = listing(BRIEF, INVOICE, PLAN);
    expect(
      await projectLoader(
        routeArgs(pageRequest("/projects/apollo"), context, { projectId: "apollo" }),
      ),
    ).toEqual({ name: "Apollo rebrand", documents: [BRIEF, INVOICE] });
  });

  it("answers a project with nothing shared exactly as one that does not exist", async () => {
    for (const projectId of ["borealis", "nosuchproject"]) {
      const { context } = listing(BRIEF, INVOICE);
      const refusal: unknown = await projectLoader(
        routeArgs(pageRequest(`/projects/${projectId}`), context, { projectId }),
      ).catch((error: unknown) => error);
      expect(refusal, projectId).toMatchObject({ init: { status: 404 } });
    }
  });

  it("labels a project whose document has no project name", async () => {
    const document = { ...BRIEF, projectName: null };
    const { context } = listing(document);
    expect(
      await projectLoader(
        routeArgs(pageRequest("/projects/apollo"), context, { projectId: "apollo" }),
      ),
    ).toEqual({ name: "Project", documents: [document] });
  });
});

describe("Project page", () => {
  it("keeps breadcrumb entries distinct when a project shares the index page's name", () => {
    using errors = vi.spyOn(console, "error");
    renderPage(Project, { loaderData: { name: "Projects", documents: [BRIEF] } });
    const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(trail.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(trail.getAllByRole("listitem")).toHaveLength(2);
    expect(
      trail.getAllByText("Projects").find((level) => level.hasAttribute("aria-current")),
    ).toBeVisible();
    expect(errors).not.toHaveBeenCalled();
  });

  it("lists each document with whether the person can edit it", async () => {
    renderPage(Project, {
      loaderData: { name: "Apollo rebrand", documents: [BRIEF, INVOICE] },
    });
    expect(screen.getByRole("heading", { level: 1, name: "Apollo rebrand" })).toBeInTheDocument();
    const [brief, invoice] = screen.getAllByRole("listitem").slice(-2);
    expect(brief).toHaveTextContent("Apollo creative briefCan edit");
    expect(invoice).toHaveTextContent("Apollo invoice 001View only");
    expect(screen.getByRole("link", { name: /Apollo creative brief/ })).toHaveAttribute(
      "href",
      "/documents/apollo-brief",
    );
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(trail.getByText("Apollo rebrand")).toHaveAttribute("aria-current", "page");
  });
});
