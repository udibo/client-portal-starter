import type { ReactNode } from "react";
import { NavLink, Outlet, useLocation } from "react-router";

import { SUPPORT_EMAIL, pageTitle } from "../brand.ts";
import { LoadError } from "../components/load-error.tsx";
import { Logo } from "../components/logo.tsx";
import { Notice, PendingIndicator } from "../components/ui.tsx";
import { requestContext } from "../context.ts";
import { signInRedirect } from "../lib/api.server.ts";
import type { Route } from "./+types/workspace";

/** What the signed-in shell shows about the person. */
export interface WorkspaceData {
  ended: false;
  name: string;
  accountUrl: string;
  /** Whether someone from support is signed in as the person, rather than the person. */
  supportSession: boolean;
}

export function meta(): Route.MetaDescriptors {
  return [{ title: pageTitle("Projects") }];
}

/**
 * The signed-in shell around every portal page. A visitor with no session goes
 * to sign in and comes back to the page; one whose session ended sees that,
 * with a way back in. A guard here is navigation only: the API still decides
 * every document on its own.
 */
export function loader({ context, request }: Route.LoaderArgs): WorkspaceData | { ended: true } {
  const { session, sessionEnded, accountUrl } = context.get(requestContext);
  if (!session.isAuthenticated || !session.user) {
    if (sessionEnded) return { ended: true };
    throw signInRedirect(request);
  }
  return {
    ended: false,
    name: session.user.name ?? "Your account",
    accountUrl,
    supportSession: session.actor !== undefined,
  };
}

function SessionEnded(): ReactNode {
  const { pathname, search } = useLocation();
  return (
    <main id="main" className="mx-auto flex max-w-xl flex-col gap-4 px-6 py-16">
      <Logo />
      <h1 className="text-2xl font-semibold">Your session ended</h1>
      <p className="text-ink-muted">Sign in to continue where you left off.</p>
      <p>
        <a
          href={`/auth/login?return_to=${encodeURIComponent(`${pathname}${search}`)}`}
          className="font-medium text-accent underline underline-offset-2"
        >
          Sign in again
        </a>
      </p>
    </main>
  );
}

const LINK = "rounded-md px-3 py-2 text-sm hover:bg-canvas";

export default function Workspace({ loaderData }: Route.ComponentProps): ReactNode {
  if (loaderData.ended) return <SessionEnded />;
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <a href="/projects">
            <Logo />
          </a>
          <nav aria-label="Primary">
            <NavLink
              to="/projects"
              className={({ isActive }) =>
                `${LINK} ${isActive ? "bg-accent/10 font-semibold text-accent" : ""}`
              }
            >
              Projects
            </NavLink>
          </nav>
          <nav aria-label="Account" className="flex flex-wrap items-center gap-1">
            <span className="px-3 text-sm font-medium">{loaderData.name}</span>
            <a href={loaderData.accountUrl} className={LINK}>
              Account
            </a>
            <a href="/auth/logout?return_to=%2F" className={LINK}>
              Sign out
            </a>
          </nav>
        </div>
      </header>
      <main id="main" className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-6 py-8">
        <PendingIndicator />
        {loaderData.supportSession ? (
          <Notice>
            Support session: you are signed in as {loaderData.name}, with their permission. It ends
            when your support session does.
          </Notice>
        ) : null}
        <Outlet />
      </main>
      <footer className="border-t border-border px-6 py-5 text-sm text-ink-muted">
        <div className="mx-auto max-w-5xl">
          <a href={`mailto:${SUPPORT_EMAIL}`} className="underline underline-offset-2">
            Contact support
          </a>
        </div>
      </footer>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps): ReactNode {
  return (
    <main id="main" className="mx-auto max-w-2xl p-8">
      <LoadError error={error} />
    </main>
  );
}
