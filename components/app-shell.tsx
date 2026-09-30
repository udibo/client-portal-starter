import { NavLink, Outlet } from "react-router";
import { useOAuth2 } from "@udibo/oauth2/react";
import { APP_NAME, pageTitle } from "@/brand.ts";
import { useAppSettings } from "@/components/app-context.tsx";
import { Logo } from "@/components/logo.tsx";
import { SignInLink } from "@/components/sign-in-link.tsx";
import { Avatar, Menu, PageHeader } from "@/components/ui.tsx";
export function AppShell() {
  const { isAuthenticated, isLoading, user } = useOAuth2();
  const { accountUrl } = useAppSettings();
  const name = String(user?.username ?? user?.name ?? "Your account");
  if (!isLoading && !isAuthenticated) {
    return (
      <main
        id="main"
        className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-12"
      >
        <title>{pageTitle("Session ended")}</title>
        <PageHeader
          title="Your session ended"
          description="Sign in to continue where you left off."
        />
        <SignInLink />
      </main>
    );
  }
  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <NavLink
            to="/projects"
            className="flex min-w-0 items-center gap-2 rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Logo className="size-6 shrink-0 text-accent" />
            <span className="break-words">{APP_NAME}</span>
          </NavLink>
          <nav aria-label="Primary">
            <NavLink
              to="/projects"
              className="flex min-h-11 items-center rounded-md px-3 font-medium hover:bg-border/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              Projects
            </NavLink>
          </nav>
          <Menu
            aria-label={`${name}, account menu`}
            label={
              <>
                <Avatar name={name} />
                <span className="max-w-36 truncate">{name}</span>
              </>
            }
          >
            <a
              href={accountUrl}
              className="flex min-h-11 items-center rounded px-3 py-2 hover:bg-border/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              Account
            </a>
            <a
              href="/auth/logout"
              className="flex min-h-11 items-center rounded px-3 py-2 hover:bg-border/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              Sign out
            </a>
          </Menu>
        </div>
      </header>
      <main
        id="main"
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-6 py-8"
      >
        <Outlet />
      </main>
    </>
  );
}
