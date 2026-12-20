import { render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import { errorResponse, routeArgs } from "../../test/render.tsx";
import { SIGNED_OUT, pageRequest, routeContext } from "../../test/route-context.ts";
import { APP_NAME, HEADLINE, TAGLINE, SUPPORT_EMAIL } from "../brand.ts";
import Home, { SIGN_IN_FAILED, loader as homeLoader } from "./home.tsx";
import Workspace, { ErrorBoundary, loader } from "./workspace.tsx";

type WorkspaceProps = Parameters<typeof Workspace>[0];
type HomeProps = Parameters<typeof Home>[0];

function renderAt(path: string, Component: () => React.ReactNode): void {
  const Stub = createRoutesStub([
    {
      path: "*",
      Component,
      HydrateFallback: () => null,
      children: [{ path: "*", Component: () => <h2>The page</h2> }],
    },
  ]);
  render(<Stub initialEntries={[path]} />);
}

describe("workspace loader", () => {
  it("names the signed-in person and links their account", () => {
    const { context } = routeContext(() => ({ status: 200 }));
    expect(loader(routeArgs(pageRequest("/projects"), context))).toEqual({
      ended: false,
      name: "Ada Lovelace",
      accountUrl: "https://tenant.example/security",
      supportSession: false,
    });
  });

  it("says when someone from support is signed in as the person", () => {
    const { context } = routeContext(() => ({ status: 200 }), {
      session: {
        isAuthenticated: true,
        user: { sub: "u1", name: "Ada Lovelace" },
        actor: { sub: "operator-1" },
      },
    });
    expect(loader(routeArgs(pageRequest("/projects"), context))).toMatchObject({
      supportSession: true,
    });
  });

  it("uses an account label when the session has only a subject", () => {
    const { context } = routeContext(() => ({ status: 200 }), {
      session: { isAuthenticated: true, user: { sub: "u1" } },
    });
    expect(loader(routeArgs(pageRequest("/projects"), context))).toMatchObject({
      ended: false,
      name: "Your account",
    });
  });

  it("returns to sign-in when the session has no user profile", () => {
    const { context } = routeContext(() => ({ status: 200 }), {
      session: { isAuthenticated: true, user: null },
    });
    let redirected: unknown;
    try {
      loader(routeArgs(pageRequest("/projects"), context));
    } catch (error) {
      redirected = error;
    }
    expect(redirected instanceof Response && redirected.headers.get("location")).toBe(
      "/auth/login?return_to=%2Fprojects",
    );
  });

  it("sends a visitor with no session to sign in, coming back to the page they asked for", () => {
    const { context } = routeContext(() => ({ status: 200 }), { session: SIGNED_OUT });
    let thrown: unknown;
    try {
      loader(routeArgs(pageRequest("/documents/apollo-brief/edit?x=1"), context));
    } catch (error) {
      thrown = error;
    }
    expect(thrown instanceof Response && thrown.status).toBe(302);
    expect(thrown instanceof Response && thrown.headers.get("location")).toBe(
      `/auth/login?return_to=${encodeURIComponent("/documents/apollo-brief/edit?x=1")}`,
    );
  });

  it("says the session ended when the cookie no longer opens one", () => {
    const { context } = routeContext(() => ({ status: 200 }), {
      session: SIGNED_OUT,
      sessionEnded: true,
    });
    expect(loader(routeArgs(pageRequest("/projects"), context))).toEqual({ ended: true });
  });
});

describe("Workspace shell", () => {
  it("uses the ordinary navigation style for Projects when a document is open", () => {
    renderAt("/documents/brief", () => (
      <Workspace
        {...({
          loaderData: { ended: false, name: "Ada", accountUrl: "https://t.example/security" },
        } as unknown as WorkspaceProps)}
      />
    ));
    const projects = screen.getByRole("link", { name: "Projects" });
    expect(projects).not.toHaveAttribute("aria-current");
    expect([...projects.classList]).toEqual([
      ...screen.getByRole("link", { name: "Account" }).classList,
    ]);
  });
  it("tells someone from support whose account they are signed in to", () => {
    renderAt("/projects", () => (
      <Workspace
        {...({
          loaderData: {
            ended: false,
            name: "Ada Lovelace",
            accountUrl: "https://t.example/security",
            supportSession: true,
          },
        } as unknown as WorkspaceProps)}
      />
    ));
    expect(
      screen.getByText(/Support session: you are signed in as Ada Lovelace, with their permission/),
    ).toBeVisible();
  });

  it("shows the person's name, the primary navigation, their account and sign-out", async () => {
    renderAt("/projects", () => (
      <Workspace
        {...({
          loaderData: {
            ended: false,
            name: "Ada Lovelace",
            accountUrl: "https://t.example/security",
          },
        } as unknown as WorkspaceProps)}
      />
    ));
    screen.getByRole("heading", { name: "The page" });
    expect(screen.queryByText(/Support session/)).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Primary" })).toHaveTextContent("Projects");
    const account = screen.getByRole("navigation", { name: "Account" });
    expect(account).toHaveTextContent("Ada Lovelace");
    expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute(
      "href",
      "https://t.example/security",
    );
    expect(screen.getByRole("link", { name: "Sign out" })).toHaveAttribute(
      "href",
      "/auth/logout?return_to=%2F",
    );
    expect(screen.getByRole("link", { name: "Contact support" })).toHaveAttribute(
      "href",
      `mailto:${SUPPORT_EMAIL}`,
    );
    expect(screen.getByRole("link", { name: "Projects" })).toHaveClass(
      "font-semibold",
      "rounded-md",
    );
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
    expect(screen.queryByText("Your session ended")).not.toBeInTheDocument();
  });

  it("gives a page that answered not found its heading and the skip link's target", async () => {
    const Stub = createRoutesStub([
      {
        id: "page",
        path: "/projects",
        Component: () => null,
        ErrorBoundary: ErrorBoundary as never,
      },
    ]);
    render(
      <Stub
        initialEntries={["/projects"]}
        hydrationData={{ errors: { page: errorResponse(404) } }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
  });

  it("says a session that ended while a page was open ended, with sign-in back to it", async () => {
    const Stub = createRoutesStub([
      {
        id: "page",
        path: "/projects",
        Component: () => null,
        ErrorBoundary: ErrorBoundary as never,
      },
    ]);
    render(
      <Stub
        initialEntries={["/projects?status=open"]}
        hydrationData={{ errors: { page: errorResponse(401) } }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Your session ended" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      `/auth/login?return_to=${encodeURIComponent("/projects?status=open")}`,
    );
  });

  it("renders the session-ended page in place of the shell, with sign-in back to this page", async () => {
    renderAt("/documents/apollo-brief?from=project", () => (
      <Workspace {...({ loaderData: { ended: true } } as unknown as WorkspaceProps)} />
    ));
    expect(
      screen.getByRole("heading", { level: 1, name: "Your session ended" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      `/auth/login?return_to=${encodeURIComponent("/documents/apollo-brief?from=project")}`,
    );
    expect(screen.queryByRole("link", { name: "Sign out" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "The page" })).not.toBeInTheDocument();
  });
});

describe("home", () => {
  it("sends a visitor with a session, live or ended, on to Projects", () => {
    for (const overrides of [{}, { session: SIGNED_OUT, sessionEnded: true }]) {
      const { context } = routeContext(() => ({ status: 200 }), overrides);
      let thrown: unknown;
      try {
        homeLoader(routeArgs(pageRequest("/"), context));
      } catch (error) {
        thrown = error;
      }
      expect(thrown instanceof Response && thrown.headers.get("location")).toBe("/projects");
    }
  });

  it("offers sign-in, and says so when a sign-in came back without completing", async () => {
    const { context } = routeContext(() => ({ status: 200 }), { session: SIGNED_OUT });
    expect(homeLoader(routeArgs(pageRequest("/"), context))).toEqual({ notice: null });
    const failed = homeLoader(routeArgs(pageRequest("/?sign-in=failed"), context));
    expect(failed).toEqual({ notice: SIGN_IN_FAILED });
    renderAt("/", () => <Home {...({ loaderData: failed } as unknown as HomeProps)} />);
    expect(screen.getByText(APP_NAME, { exact: true })).toBeVisible();
    expect(screen.getByRole("link", { name: SUPPORT_EMAIL })).toHaveAttribute(
      "href",
      `mailto:${SUPPORT_EMAIL}`,
    );
    const heading = screen.getByRole("heading", { level: 1, name: HEADLINE });
    expect(heading).toBeVisible();
    expect(heading).toHaveAccessibleName(/\S/);
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("main").querySelector('svg[aria-hidden="true"]')).toBeVisible();
    expect(screen.getByRole("contentinfo")).toHaveTextContent(`Need help? ${SUPPORT_EMAIL}`);
    expect(screen.getByText(TAGLINE)).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/login");
    expect(screen.getByText(SIGN_IN_FAILED)).toBeInTheDocument();
  });
});
