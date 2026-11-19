import type { ReactNode } from "react";
import { Form, Link, redirect } from "react-router";

import { pageTitle } from "../brand.ts";
import { LoadError, rateLimitedMessage } from "../components/load-error.tsx";
import { Breadcrumb } from "../components/portal.tsx";
import { Notice, PageHeader, SubmitButton, useFocusFirstInvalid } from "../components/ui.tsx";
import { callApi, expectOk } from "../lib/api.server.ts";
import type { DocumentBody } from "../lib/documents.ts";
import { formText } from "../lib/forms.ts";
import type { Route } from "./+types/document-edit";

/** What the editor says when a save is refused, keeping what the person typed. */
export interface EditResult {
  draft: string;
  fieldError?: string;
  error?: string;
}

/** The field error for a revision with no text. */
export const EMPTY_BODY = "Enter some text before saving.";

export function meta({ loaderData }: Route.MetaArgs): Route.MetaDescriptors {
  return [{ title: pageTitle(loaderData ? `Edit ${loaderData.document.title}` : "Edit document") }];
}

/** The document to edit, when the person may read it; the page itself says whether they may edit it. */
export async function loader({
  context,
  params,
  request,
}: Route.LoaderArgs): Promise<DocumentBody> {
  return expectOk(
    request,
    await callApi<DocumentBody>(
      request,
      context,
      `/api/documents/${encodeURIComponent(params.documentId)}`,
    ),
  );
}

/** Saves the revision through the API, which decides again whether this person may revise it. */
export async function action({
  context,
  params,
  request,
}: Route.ActionArgs): Promise<EditResult | Response> {
  const draft = formText(await request.formData(), "body");
  if (!draft) return { draft, fieldError: EMPTY_BODY };
  const path = `/documents/${encodeURIComponent(params.documentId)}`;
  const answer = await callApi(request, context, `/api${path}`, {
    method: "PATCH",
    body: { body: draft },
  });
  if (answer.status === 200) return redirect(`${path}?saved=1`);
  if (answer.status === 400) return { draft, fieldError: EMPTY_BODY };
  if (answer.status === 403) {
    return { draft, error: "You can view this document but not edit it any more." };
  }
  if (answer.status === 429) return { draft, error: rateLimitedMessage(answer.retryAfter) };
  if (answer.status === 401 || answer.status === 404) expectOk(request, answer);
  return { draft, error: "Could not save your changes. Please try again." };
}

export default function EditDocument({ loaderData, actionData }: Route.ComponentProps): ReactNode {
  const { document, canRevise } = loaderData;
  const result: EditResult | undefined = actionData;
  const form = useFocusFirstInvalid(result);
  const href = `/documents/${encodeURIComponent(document.id)}`;
  const fieldError = result?.fieldError;
  return (
    <>
      <Breadcrumb
        items={[
          { label: "Projects", href: "/projects" },
          { label: document.title, href },
          { label: "Edit" },
        ]}
      />
      {canRevise ? (
        <>
          <PageHeader title={`Edit ${document.title}`} />
          {result?.error ? <Notice tone="danger">{result.error}</Notice> : null}
          <Form method="post" ref={form} noValidate className="flex max-w-prose flex-col gap-4">
            <div className="space-y-1">
              <label htmlFor="field-body" className="block text-sm font-medium">
                Document text
              </label>
              <textarea
                id="field-body"
                name="body"
                rows={12}
                required
                defaultValue={result?.draft ?? document.body}
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? "field-body-error" : undefined}
                className="border-control-border block w-full rounded-md border bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent"
              />
              {fieldError ? (
                <p id="field-body-error" className="text-sm text-danger">
                  {fieldError}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <SubmitButton>Save changes</SubmitButton>
              <Link to={href} className="font-medium text-accent underline underline-offset-2">
                Cancel
              </Link>
            </div>
          </Form>
        </>
      ) : (
        <>
          <PageHeader title={document.title} />
          <Notice>You can view this document but not edit it.</Notice>
          <p>
            <Link to={href} className="font-medium text-accent underline underline-offset-2">
              Back to document
            </Link>
          </p>
        </>
      )}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps): ReactNode {
  return <LoadError error={error} />;
}
