import type { ReactNode } from "react";
import { Link, data } from "react-router";

import { pageTitle } from "../brand.ts";
import { LoadError } from "../components/load-error.tsx";
import { AccessBadge, Breadcrumb } from "../components/portal.tsx";
import { PageHeader } from "../components/ui.tsx";
import { loadEveryDocument } from "../lib/documents.server.ts";
import type { DocumentRow } from "../lib/documents.ts";
import type { Route } from "./+types/project";

/** A project page: its name and the documents in it the person may read. */
export interface ProjectData {
  name: string;
  documents: DocumentRow[];
}

export function meta({ loaderData }: Route.MetaArgs): Route.MetaDescriptors {
  return [{ title: pageTitle(loaderData?.name ?? "Project") }];
}

/**
 * The project's readable documents, from the same listing Projects reads. A
 * project with nothing shared is not found, exactly like one that does not
 * exist.
 */
export async function loader({ context, params, request }: Route.LoaderArgs): Promise<ProjectData> {
  const documents = (await loadEveryDocument(request, context)).filter(
    (document) => document.projectId === params.projectId,
  );
  const first = documents[0];
  if (!first) throw data(null, { status: 404 });
  return { name: first.projectName ?? "Project", documents };
}

export default function Project({ loaderData }: Route.ComponentProps): ReactNode {
  const { name, documents } = loaderData;
  return (
    <>
      <Breadcrumb items={[{ label: "Projects", href: "/projects" }, { label: name }]} />
      <PageHeader title={name} description="Documents shared for this project." />
      <ul className="divide-y divide-border border-y border-border">
        {documents.map((document) => (
          <li key={document.id}>
            <Link
              to={`/documents/${encodeURIComponent(document.id)}`}
              className="flex min-h-16 flex-wrap items-center justify-between gap-3 py-4 font-medium hover:underline"
            >
              <span className="min-w-0 break-words">{document.title}</span>
              <AccessBadge canRevise={document.canRevise} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps): ReactNode {
  return <LoadError error={error} />;
}
