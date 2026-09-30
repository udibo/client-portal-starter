import { APP_NAME, pageTitle, SUPPORT_EMAIL, TAGLINE } from "@/brand.ts";
import { Logo } from "@/components/logo.tsx";
export default function Landing() {
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-6 py-16 text-center"
    >
      <title>{pageTitle()}</title>
      <Logo className="size-12 text-accent" />
      <p className="font-medium text-ink-muted">{APP_NAME}</p>
      <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
        Your project workspace
      </h1>
      <p className="text-pretty text-lg text-ink-muted">{TAGLINE}</p>
      <a
        href="/auth/login"
        className="inline-flex min-h-11 items-center rounded-md bg-accent px-5 py-2 font-medium text-accent-ink hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Sign in
      </a>
      <p className="text-ink-muted">
        Need access?{" "}
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className="rounded-sm underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Email {SUPPORT_EMAIL}
        </a>
      </p>
    </main>
  );
}
