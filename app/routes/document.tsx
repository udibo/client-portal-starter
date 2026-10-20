import type { ReactNode } from "react";
import { Link } from "react-router";

import { pageTitle } from "../brand.ts";
import { LoadError } from "../components/load-error.tsx";
import { AccessBadge, Breadcrumb } from "../components/portal.tsx";
import { Notice, PageHeader } from "../components/ui.tsx";
import { callApi, expectOk } from "../lib/api.server.ts";
import type { DocumentBody } from "../lib/documents.ts";
import type { Route } from "./+types/document";

const UPDATED = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** The document, and whether the page was reached right after saving it. */
export interface DocumentData extends DocumentBody {
  saved: boolean;
}

export function meta({ loaderData }: Route.MetaArgs): Route.MetaDescriptors {
  return [{ title: pageTitle(loaderData?.document.title ?? "Document") }];
}

/** The document, when the person may read it; not found otherwise, exactly like a missing one. */
export async function loader({
  context,
  params,
  request,
}: Route.LoaderArgs): Promise<DocumentData> {
  const body = expectOk(
    request,
    await callApi<DocumentBody>(
      request,
      context,
      `/api/documents/${encodeURIComponent(params.documentId)}`,
    ),
  );
  return { ...body, saved: new URL(request.url).searchParams.has("saved") };
}

export default function DocumentPage({ loaderData }: Route.ComponentProps): ReactNode {
  const { document, readableVia, canRevise, saved } = loaderData;
  const project = document.projectName ?? "this project";
  return (
    <>
      <Breadcrumb
        items={[
          { label: "Projects", href: "/projects" },
          {
            label: document.projectName ?? "Project",
            href: `/projects/${encodeURIComponent(document.projectId)}`,
          },
          { label: document.title },
        ]}
      />
      <PageHeader title={document.title} action={<AccessBadge canRevise={canRevise} />} />
      <p className="text-sm text-ink-muted">
        Updated{" "}
        <time dateTime={document.updatedAt}>{UPDATED.format(new Date(document.updatedAt))}</time> ·{" "}
        {readableVia === "project"
          ? `Shared with you through ${project}`
          : "Shared directly with you"}
      </p>
      {saved ? <Notice tone="ok">Changes saved.</Notice> : null}
      <div className="max-w-prose leading-7 break-words whitespace-pre-wrap">{document.body}</div>
      {canRevise ? (
        <p>
          <Link
            to={`/documents/${encodeURIComponent(document.id)}/edit`}
            className="font-medium text-accent underline underline-offset-2"
          >
            Edit document
          </Link>
        </p>
      ) : null}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps): ReactNode {
  return <LoadError error={error} />;
}
