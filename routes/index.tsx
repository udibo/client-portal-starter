/**
 * The portal. Signed out it offers the hosted sign-in; signed in it renders
 * the three things this starter exists to show: what the credential itself
 * carries, the documents the tenant says this person may see, and — on one
 * document — the read/revise/share answers that a per-resource role resolves
 * to.
 *
 * @module
 */

import { useEffect, useState } from "react";
import { useOAuth2 } from "@udibo/oauth2/react";

import { pageTitle } from "@/brand.ts";
import {
  Alert,
  Button,
  CardHeader,
  Code,
  Input,
  Label,
  useNotice,
} from "@/components/ui.tsx";

interface DocumentRow {
  id: string;
  title: string;
  projectId: string;
  projectName: string | null;
  readableVia: string | null;
  canRevise: boolean;
  canShare: boolean;
}

interface ListingBody {
  documents: DocumentRow[];
  levelsAsked: string[];
  questionsAsked: number;
  decidedBy: string;
}

interface OpenDocument {
  id: string;
  title: string;
  body: string;
  projectId: string;
  projectName: string | null;
}

interface DocumentBody {
  document: OpenDocument;
  readableVia: string | null;
  canRevise: boolean;
  canShare: boolean;
  decidedBy: string;
}

async function callApi(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: { "x-csrf": "1", ...init?.headers },
  });
  return {
    status: response.status,
    body: await response.json().catch(() => null),
  };
}

function Credential(
  { username, subject, permissions, organizationSlug }: {
    username: string;
    subject: string;
    permissions: string[];
    organizationSlug: string | null;
  },
) {
  return (
    <section className="rounded-lg border border-border bg-surface-raised">
      <CardHeader title="Your credential" />
      <div className="space-y-2 px-4 py-4">
        <p className="text-sm">
          Signed in as{" "}
          <strong className="font-semibold">{username || subject}</strong>,
          acting in{" "}
          <Code>{organizationSlug ?? "no organization"}</Code>, with the
          permissions claim <Code>{JSON.stringify(permissions)}</Code>.
        </p>
        <p className="text-xs text-ink-muted">
          Nothing below is decided from that claim. It answers for the tenant or
          for one organization, and every question this portal asks is about a
          single document or project.
        </p>
      </div>
    </section>
  );
}

function Listing(
  { listing, onOpen }: {
    listing: ListingBody | null;
    onOpen: (documentId: string) => void;
  },
) {
  if (!listing) return null;
  return (
    <section className="rounded-lg border border-border bg-surface-raised">
      <CardHeader title="Shared with you" />
      <div className="space-y-3 px-4 py-4">
        <p className="text-xs text-ink-muted">
          Decided by{" "}
          <strong className="font-medium text-ink">{listing.decidedBy}</strong>
          : {listing.questionsAsked} question(s) over the levels{" "}
          <Code>{JSON.stringify(listing.levelsAsked)}</Code>{" "}
          — one per level, not one per row.
        </p>
        {listing.documents.length === 0
          ? (
            <p className="text-sm text-ink-muted">
              Nothing has been shared with you yet. Belonging to the tenant, or
              holding a role inside an organization, admits you to no document
              on its own.
            </p>
          )
          : (
            <ul className="divide-y divide-border border-y border-border">
              {listing.documents.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center gap-2 py-2.5 text-sm"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpen(row.id)}
                  >
                    {row.title}
                  </Button>{" "}
                  <Code>{row.projectName ?? row.projectId}</Code>{" "}
                  <span className="text-xs text-ink-muted">
                    — answered at the <Code>{row.readableVia}</Code> level
                    {row.canRevise ? ", you may revise it" : ", read-only"}
                    {row.canShare ? ", you may widen who else can" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </div>
    </section>
  );
}

function OpenDocumentPanel(
  { open, notice, onRevise }: {
    open: DocumentBody | null;
    notice: string | null;
    onRevise: (body: string) => void;
  },
) {
  const [draft, setDraft] = useState("");
  if (!open) return null;
  return (
    <section className="rounded-lg border border-border bg-surface-raised">
      <CardHeader title={open.document.title} />
      <div className="space-y-3 px-4 py-4">
        <p className="text-xs text-ink-muted">
          <Code>{open.document.projectId}</Code> — read answered at the{" "}
          <Code>{open.readableVia}</Code> level, decided by{" "}
          <strong className="font-medium text-ink">{open.decidedBy}</strong>
        </p>
        <p className="text-sm">{open.document.body}</p>
        {notice && <Alert>{notice}</Alert>}
        {open.canRevise
          ? (
            <div className="flex flex-wrap items-end gap-2">
              <Label className="flex flex-col gap-1">
                Revision
                <Input
                  name="body"
                  className="w-72"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Label>
              <Button type="button" onClick={() => onRevise(draft)}>
                Save revision
              </Button>
            </div>
          )
          : (
            <p className="text-xs text-ink-muted">
              Your access to this document is read-only. Widening it takes a new
              grant on this document. That is an administrative write on the
              tenant — a management-API call authorized by administrative
              authority over the tenant itself, not by{" "}
              <Code>documents:share</Code>, which this portal uses only to
              decide who is offered the option. No screen places one today; see
              the README.
            </p>
          )}
        {open.canShare && (
          <p className="text-xs text-ink-muted">
            You hold <Code>documents:share</Code>{" "}
            here — this portal's own answer about who may widen access. Writing
            the grant is a separate, administrative authority over the tenant,
            which this permission does not carry; the README says why.
          </p>
        )}
      </div>
    </section>
  );
}

export default function Portal() {
  const { isAuthenticated, isLoading, user, login, logout } = useOAuth2();
  const [listing, setListing] = useState<ListingBody | null>(null);
  const [open, setOpen] = useState<DocumentBody | null>(null);
  const [notice, setNotice] = useNotice();

  useEffect(() => {
    if (!isAuthenticated) return;
    callApi("/api/documents").then((result) => {
      if (result.status === 200) setListing(result.body as ListingBody);
    });
  }, [isAuthenticated]);

  if (isLoading) {
    return (
      <>
        <title>{pageTitle("Documents")}</title>
        <p className="text-sm text-ink-muted">Loading…</p>
      </>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        <title>{pageTitle("Documents")}</title>
        <p className="text-sm text-ink-muted">You are not signed in.</p>
        <Button type="button" onClick={() => login()}>
          Sign in
        </Button>
      </>
    );
  }

  const permissions = Array.isArray(user?.permissions)
    ? user.permissions as string[]
    : [];
  const organizationSlug = typeof user?.organizationSlug === "string"
    ? user.organizationSlug
    : null;

  async function openDocument(documentId: string): Promise<void> {
    setNotice(null);
    const result = await callApi(`/api/documents/${documentId}`);
    setOpen(result.status === 200 ? result.body as DocumentBody : null);
    if (result.status !== 200) {
      setNotice(`That document is not available to you (${result.status}).`);
    }
  }

  async function revise(body: string): Promise<void> {
    if (!open) return;
    const result = await callApi(`/api/documents/${open.document.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body }),
    });
    if (result.status === 200) {
      const saved = result.body as { document: OpenDocument };
      setOpen({ ...open, document: saved.document });
      setNotice("Saved.");
      return;
    }
    setNotice(`That revision was refused (${result.status}).`);
  }

  return (
    <>
      <title>{pageTitle("Documents")}</title>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => logout()}
        >
          Sign out
        </Button>
      </div>
      <Credential
        username={String(user?.username ?? "")}
        subject={String(user?.sub ?? "")}
        permissions={permissions}
        organizationSlug={organizationSlug}
      />
      <Listing listing={listing} onOpen={openDocument} />
      <OpenDocumentPanel open={open} notice={notice} onRevise={revise} />
    </>
  );
}
