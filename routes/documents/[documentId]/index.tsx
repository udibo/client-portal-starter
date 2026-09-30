import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { AnyParams, RouteProps } from "@udibo/juniper";
import { pageTitle } from "@/brand.ts";
import type { DocumentBody } from "@/components/documents.ts";
import { NotFound } from "@/components/not-found.tsx";
import { ResourceState } from "@/components/resource-state.tsx";
import { useResource } from "@/components/use-resource.ts";
import {
  Alert,
  Badge,
  Breadcrumb,
  Link,
  PageHeader,
  useAnnounce,
} from "@/components/ui.tsx";

export function DocumentView({ documentId }: { documentId: string }) {
  const resource = useResource<DocumentBody>(
    `/api/documents/${encodeURIComponent(documentId)}`,
    "Could not load this document.",
  );
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [saved] = useState(() => new URLSearchParams(search).has("saved"));
  const heading = useRef<HTMLDivElement>(null);
  const announce = useAnnounce();
  const data = resource.data;
  useEffect(() => {
    if (!data) return;
    const title = heading.current?.querySelector("h1");
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
    if (saved) {
      announce("Changes saved.");
      navigate(pathname, { replace: true });
    }
  }, [data, saved, announce, navigate, pathname]);
  if (resource.status === 404) return <NotFound title="Document not found" />;
  return (
    <>
      <title>{pageTitle(data?.document.title ?? "Document")}</title>
      <Breadcrumb
        items={[
          { label: "Projects", href: "/projects" },
          ...(data
            ? [{
              label: data.document.projectName ?? "Project",
              href: `/projects/${encodeURIComponent(data.document.projectId)}`,
            }]
            : []),
          { label: data?.document.title ?? "Document" },
        ]}
      />
      <div ref={heading}>
        <PageHeader
          title={data?.document.title ?? "Document"}
          actions={data && (
            <Badge variant={data.canRevise ? "default" : "outline"}>
              {data.canRevise ? "Can edit" : "View only"}
            </Badge>
          )}
        />
      </div>
      <ResourceState resource={resource} label="Loading document" />
      {data && (
        <>
          <p className="text-base text-ink-muted sm:text-sm">
            Updated{" "}
            <time dateTime={data.document.updatedAt}>
              {new Date(data.document.updatedAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })}
            </time>{" "}
            · {data.readableVia === "project"
              ? `Shared with you through ${
                data.document.projectName ?? "this project"
              }`
              : "Shared directly with you"}
          </p>
          {saved && <Alert variant="ok">Changes saved.</Alert>}
          <div className="max-w-prose whitespace-pre-wrap break-words text-base leading-7">
            {data.document.body}
          </div>
          {data.canRevise && (
            <p>
              <Link href={`/documents/${encodeURIComponent(documentId)}/edit`}>
                Edit document
              </Link>
            </p>
          )}
        </>
      )}
    </>
  );
}

export default function Document({ params }: RouteProps<AnyParams>) {
  return (
    <DocumentView key={params.documentId} documentId={params.documentId!} />
  );
}
