import { pageTitle } from "@/brand.ts";
import { Link, PageHeader } from "@/components/ui.tsx";

/** A page-level not-found state: the page's one h1, a reason, and the way back. */
export function NotFound({ title }: { title: string }) {
  return (
    <>
      <title>{pageTitle(title)}</title>
      <PageHeader
        title={title}
        description="It may have been removed, or it has not been shared with you."
      />
      <p>
        <Link href="/projects">Back to projects</Link>
      </p>
    </>
  );
}
