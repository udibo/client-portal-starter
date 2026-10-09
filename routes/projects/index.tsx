import { Link as RouterLink } from "react-router";
import { pageTitle, SUPPORT_EMAIL } from "@/brand.ts";
import {
  groupByProject,
  LISTING_PATH,
  type ListingBody,
  loadEveryPage,
} from "@/components/documents.ts";
import { ResourceState } from "@/components/resource-state.tsx";
import { useResource } from "@/components/use-resource.ts";
import { EmptyState, Link, PageHeader } from "@/components/ui.tsx";

export default function Projects() {
  const listing = useResource<ListingBody>(
    LISTING_PATH,
    "Could not load your projects.",
    loadEveryPage,
  );
  const projects = groupByProject(listing.data?.documents ?? []);
  return (
    <>
      <title>{pageTitle("Projects")}</title>
      <PageHeader
        title="Projects"
        description="The work your team has shared with you."
      />
      <ResourceState resource={listing} label="Loading projects" />
      {listing.data && (projects.length
        ? (
          <ul role="list" className="grid gap-4 sm:grid-cols-2">
            {projects.map((project) => (
              <li key={project.id}>
                <RouterLink
                  to={`/projects/${encodeURIComponent(project.id)}`}
                  className="flex h-full flex-col gap-3 rounded-lg border border-border bg-surface-raised p-6 hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <h2 className="break-words text-xl font-semibold">
                    {project.name}
                  </h2>
                  <p className="text-ink-muted">
                    {project.count}{" "}
                    {project.count === 1 ? "document" : "documents"}
                  </p>
                  <span className="font-medium text-accent">
                    Open project →
                  </span>
                </RouterLink>
              </li>
            ))}
          </ul>
        )
        : (
          <EmptyState
            title="No projects shared yet"
            description="Your team will let you know when there is something to review."
            action={
              <Link href={`mailto:${SUPPORT_EMAIL}`} reloadDocument>
                Contact your team
              </Link>
            }
          />
        ))}
    </>
  );
}
