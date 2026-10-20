import type { ReactNode } from "react";
import { redirect } from "react-router";

import { APP_NAME, SUPPORT_EMAIL, TAGLINE, pageTitle } from "../brand.ts";
import { Logo } from "../components/logo.tsx";
import { Notice } from "../components/ui.tsx";
import { requestContext } from "../context.ts";
import type { Route } from "./+types/home";

/** What the landing says when a sign-in came back without completing. */
export const SIGN_IN_FAILED = "Sign-in did not complete. Please try again.";

export function meta(): Route.MetaDescriptors {
  return [{ title: pageTitle() }, { name: "description", content: TAGLINE }];
}

/** The public landing. A visitor with a session, live or ended, goes on to Projects. */
export function loader({ context, request }: Route.LoaderArgs): { notice: string | null } {
  const { session, sessionEnded } = context.get(requestContext);
  if (session.isAuthenticated || sessionEnded) throw redirect("/projects");
  const failed = new URL(request.url).searchParams.get("sign-in") === "failed";
  return { notice: failed ? SIGN_IN_FAILED : null };
}

export default function Home({ loaderData }: Route.ComponentProps): ReactNode {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-dvh max-w-xl flex-col items-center justify-center gap-6 px-6 py-16 text-center"
    >
      <Logo />
      {loaderData.notice ? <Notice tone="danger">{loaderData.notice}</Notice> : null}
      <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
        Your project workspace
      </h1>
      <p className="text-lg text-pretty text-ink-muted">{TAGLINE}</p>
      <p>
        <a
          href="/auth/login"
          className="text-accent-ink inline-flex min-h-10 items-center rounded-md bg-accent px-5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Sign in
        </a>
      </p>
      <p className="text-ink-muted">
        Need access to {APP_NAME}?{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline underline-offset-2">
          Email {SUPPORT_EMAIL}
        </a>
      </p>
    </main>
  );
}
