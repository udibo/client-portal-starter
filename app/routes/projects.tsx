import type { ReactNode } from "react";
import { Link } from "react-router";

import { SUPPORT_EMAIL, pageTitle } from "../brand.ts";
import { LoadError } from "../components/load-error.tsx";
import { EmptyState, PageHeader } from "../components/ui.tsx";
import { loadEveryDocument } from "../lib/documents.server.ts";
import { groupByProject } from "../lib/documents.ts";
import type { ProjectGroup } from "../lib/documents.ts";
import type { Route } from "./+types/projects";

export function meta(): Route.MetaDescriptors {
  return [{ title: pageTitle("Projects") }];
}

/** One card per project the person can read something in. */
export async function loader({
  context,
  request,
}: Route.LoaderArgs): Promise<{ projects: ProjectGroup[] }> {
  return { projects: groupByProject(await loadEveryDocument(request, context)) };
}

export default function Projects({ loaderData }: Route.ComponentProps): ReactNode {
  const { projects } = loaderData;
  return (
    <>
      <PageHeader title="Projects" description="The work your team has shared with you." />
      {projects.length === 0 ? (
        <EmptyState
          title="No projects shared yet"
          description="Your team will let you know when there is something to review."
          action={
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="font-medium text-accent underline underline-offset-2"
            >
              Contact your team
            </a>
          }
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {projects.map((project) => (
            <li key={project.id}>
              <Link
                to={`/projects/${encodeURIComponent(project.id)}`}
                className="flex h-full flex-col gap-2 rounded-xl border border-border bg-surface p-5 shadow-xs hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:p-6"
              >
                <h2 className="text-xl font-semibold break-words">{project.name}</h2>
                <p className="text-ink-muted">
                  {project.count} {project.count === 1 ? "document" : "documents"}
                </p>
                <span className="font-medium text-accent">Open project</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps): ReactNode {
  return <LoadError error={error} />;
}
