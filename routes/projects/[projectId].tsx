import type { AnyParams, RouteProps } from "@udibo/juniper";
import { pageTitle } from "@/brand.ts";
import { DocumentList } from "@/components/document-list.tsx";
import {
  LISTING_PATH,
  type ListingBody,
  loadEveryPage,
} from "@/components/documents.ts";
import { NotFound } from "@/components/not-found.tsx";
import { ResourceState } from "@/components/resource-state.tsx";
import { useResource } from "@/components/use-resource.ts";
import { Breadcrumb, PageHeader } from "@/components/ui.tsx";

export function ProjectView({ projectId }: { projectId: string }) {
  const listing = useResource<ListingBody>(
    LISTING_PATH,
    "Could not load this project.",
    loadEveryPage,
  );
  const documents =
    listing.data?.documents.filter((document) =>
      document.projectId === projectId
    ) ?? [];
  const name = documents[0]?.projectName ?? "Project";
  if (listing.data && documents.length === 0) {
    return <NotFound title="Project not found" />;
  }
  return (
    <>
      <title>{pageTitle(name)}</title>
      <Breadcrumb
        items={[{ label: "Projects", href: "/projects" }, { label: name }]}
      />
      <PageHeader
        title={name}
        description={listing.data ? "Documents shared for this project." : null}
      />
      <ResourceState resource={listing} label="Loading project" />
      {listing.data && <DocumentList documents={documents} />}
    </>
  );
}

export default function Project({ params }: RouteProps<AnyParams>) {
  return <ProjectView key={params.projectId} projectId={params.projectId!} />;
}
