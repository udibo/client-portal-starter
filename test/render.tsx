import { render, screen } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import type { ComponentType } from "react";
import { createRoutesStub } from "react-router";
import type { ErrorResponse, RouterContextProvider } from "react-router";

/** The arguments React Router hands a loader or action, for calling one directly. */
export function routeArgs(
  request: Request,
  context: RouterContextProvider,
  params: Record<string, string> = {},
): never {
  const url = new URL(request.url);
  return { request, url, pattern: url.pathname, params, context } as never;
}

/**
 * The error a loader that threw `data(null, { status })` hands its error
 * boundary, for a test's `hydrationData.errors`: `isRouteErrorResponse`
 * accepts it.
 */
export function errorResponse(status: number, data: unknown = null): ErrorResponse {
  const response = { status, statusText: "", internal: false, data };
  return response;
}

/**
 * Renders a page as React Router would, with the props its generated types
 * give it, already in the document when it returns.
 */
export function renderPage<Props>(
  Page: ComponentType<Props>,
  props: Record<string, unknown>,
  options: { path?: string } = {},
): RenderResult {
  const Stub = createRoutesStub([
    {
      path: "*",
      Component: () => <Page {...(props as Props & object)} />,
      HydrateFallback: () => null,
    },
  ]);
  const result = render(<Stub initialEntries={[options.path ?? "/page"]} />);
  screen.getAllByRole("heading");
  return result;
}
