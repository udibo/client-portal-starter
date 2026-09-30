import { pageTitle } from "@/brand.ts";
import { Link, PageHeader } from "@/components/ui.tsx";

/** The page for a path this app does not serve; the server answers it with 404. */
export function PageNotFound() {
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-12"
    >
      <title>{pageTitle("Page not found")}</title>
      <PageHeader
        title="Page not found"
        description="This page may have moved or no longer exists."
      />
      <p>
        <Link href="/">Go home</Link>
      </p>
    </main>
  );
}

export default PageNotFound;
