import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { AnyParams, RouteProps } from "@udibo/juniper";
import { errorCodeOf, problemFor } from "@/api-client.ts";
import { pageTitle } from "@/brand.ts";
import { useApiClient } from "@/components/api-context.ts";
import type { DocumentBody } from "@/components/documents.ts";
import { NotFound } from "@/components/not-found.tsx";
import { ResourceState } from "@/components/resource-state.tsx";
import { SignInLink } from "@/components/sign-in-link.tsx";
import { useResource } from "@/components/use-resource.ts";
import {
  Alert,
  Breadcrumb,
  Button,
  Field,
  Link,
  PageHeader,
  Textarea,
  useNotice,
} from "@/components/ui.tsx";

const EMPTY_BODY = "Enter some text before saving.";

function Editor({ data }: { data: DocumentBody }) {
  const [body, setBody] = useState(data.document.body);
  const [pending, setPending] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const [status, setStatus] = useState<number | null>(null);
  const busy = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const { callApi } = useApiClient();
  const navigate = useNavigate();
  const href = `/documents/${encodeURIComponent(data.document.id)}`;

  async function save(): Promise<void> {
    if (busy.current) return;
    if (!body.trim()) {
      setFieldError(EMPTY_BODY);
      input.current?.focus();
      return;
    }
    busy.current = true;
    setPending(true);
    setNotice(null);
    setFieldError(null);
    setStatus(null);
    try {
      const result = await callApi(
        `/api/documents/${encodeURIComponent(data.document.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body }),
        },
      );
      if (result.status === 200) {
        navigate(`${href}?saved=1`);
        return;
      }
      setStatus(result.status);
      if (
        result.status === 400 || errorCodeOf(result.body) === "invalid_request"
      ) {
        setFieldError(EMPTY_BODY);
        input.current?.focus();
        return;
      }
      setNotice(
        result.status === 401
          ? "Your session ended. Sign in to save your changes."
          : problemFor(
            result.body,
            "Could not save your changes. Please try again.",
          ),
      );
    } catch {
      setNotice("Could not save your changes. Please try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <Breadcrumb
        items={[{ label: "Projects", href: "/projects" }, {
          label: data.document.title,
          href,
        }, { label: "Edit" }]}
      />
      <PageHeader title={`Edit ${data.document.title}`} />
      <form
        noValidate
        className="flex max-w-prose flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Document text" error={fieldError}>
          {(control) => (
            <Textarea
              {...control}
              ref={input}
              name="body"
              rows={12}
              required
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" pending={pending}>
            {pending ? "Saving…" : "Save changes"}
          </Button>
          <Link href={href}>Cancel</Link>
        </div>
        {notice && (
          <Alert variant="danger">
            {notice}
            {status === 401 && (
              <p>
                <SignInLink className="font-medium underline underline-offset-2" />
              </p>
            )}
          </Alert>
        )}
      </form>
    </>
  );
}

export function EditDocumentView({ documentId }: { documentId: string }) {
  const resource = useResource<DocumentBody>(
    `/api/documents/${encodeURIComponent(documentId)}`,
    "Could not load this document.",
  );
  if (resource.status === 404) return <NotFound title="Document not found" />;
  return (
    <>
      <title>
        {pageTitle(
          resource.data
            ? `Edit ${resource.data.document.title}`
            : "Edit document",
        )}
      </title>
      {!resource.data?.canRevise && (
        <PageHeader
          title={resource.data ? resource.data.document.title : "Edit document"}
        />
      )}
      <ResourceState resource={resource} label="Loading document" />
      {resource.data &&
        (resource.data.canRevise ? <Editor data={resource.data} /> : (
          <>
            <Alert>You can view this document but not edit it.</Alert>
            <p>
              <Link href={`/documents/${encodeURIComponent(documentId)}`}>
                Back to document
              </Link>
            </p>
          </>
        ))}
    </>
  );
}

export default function EditDocument({ params }: RouteProps<AnyParams>) {
  return (
    <EditDocumentView key={params.documentId} documentId={params.documentId!} />
  );
}
