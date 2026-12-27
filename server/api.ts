/**
 * This app's own API at `/api/*`. Every route sits behind `bff.attachToken()`
 * (session cookie to `Authorization` header) and `resourceServer.protect()`
 * (introspect that token), so a handler reads the validated caller and
 * forwards the same token to the tenant.
 *
 * Nothing here authorizes from the `permissions` claim. Every question is
 * about one document or one project, and a grant on a resource never rides a
 * credential, so each decision is asked of the tenant live:
 *
 * - `GET /documents` first asks which documents and which projects the caller
 *   may read, one lookup per level of the hierarchy, and pages only the
 *   documents whose own id or whose project's id came back, so every page is
 *   full while readable documents remain. Then, for each hundred documents on
 *   the page, it asks one batched question over their ids and one over their
 *   projects' ids, at most four in flight, to say which level admitted the
 *   caller and whether they may revise or share. It reports how many requests
 *   it made of each kind. Its `nextCursor` is sealed all the same, because the
 *   order is secret.
 * - `GET` and `PATCH /documents/:documentId` ask about the document and its
 *   project and accept either answer. Neither level implies the other in the
 *   tenant, and this app is the only place their relationship is recorded.
 * - Reading and revising are separate: the same caller can get `200` from one
 *   and `403` from the other.
 * - `documents:share` is reported and never acted on. It is this app's own
 *   permission, deciding whom the app offers the option; it is not the
 *   authority that writes a grant, which is administrative over the tenant.
 * - A document the caller cannot read answers `404` with the same body as an
 *   unknown id. Both paths ask the same two access questions. A refused
 *   revision is `403`, because a caller who can read it knows it exists.
 * - A credential with no person behind it is refused before any question is
 *   asked: the tenant would refuse it too, and arriving there would turn a
 *   `403` this app can explain into a `502`.
 *
 * @module
 */

import { Hono } from "hono";
import type { Context } from "hono";

import type { Document, Readable, WorkspaceStore } from "./data/workspace.ts";
import type { ListingCursors } from "./listing-cursor.ts";
import type { Auth, ProtectedEnv, TenantUser } from "./oauth2.ts";
import { CANDIDATES_PER_QUESTION, TenantApiError, TenantCheckRefusedError } from "./tenant-api.ts";
import type {
  BatchedAnswers,
  CandidateSet,
  Lookup,
  PermissionAnswers,
  TenantApi,
} from "./tenant-api.ts";

/** What {@linkcode createApi} needs. */
export interface ApiDependencies {
  auth: Auth;
  tenant: TenantApi;
  workspace: WorkspaceStore;
  cursors: ListingCursors;
}

const DOCUMENT_TYPE = "document";
const PROJECT_TYPE = "project";

const READ = "documents:read";
const REVISE = "documents:write";
const SHARE = "documents:share";
const PORTAL_PERMISSIONS = [READ, REVISE, SHARE];

/** The page size `GET /api/documents` uses when the request names none. */
export const DEFAULT_PAGE = 100;
/** The largest page `GET /api/documents` serves. */
export const LARGEST_PAGE = 500;

/** What the tenant answered about a document, per level, so a route can say which level admitted the caller. */
interface DocumentDecision {
  onDocument: PermissionAnswers;
  onProject: PermissionAnswers;
}

function holds(decision: DocumentDecision, permission: string): boolean {
  return decision.onDocument[permission] === true || decision.onProject[permission] === true;
}

function readableVia(decision: DocumentDecision): string | null {
  if (decision.onDocument[READ] === true) return DOCUMENT_TYPE;
  if (decision.onProject[READ] === true) return PROJECT_TYPE;
  return null;
}

function pageSize(requested: string | undefined): number | null {
  if (requested === undefined) return DEFAULT_PAGE;
  if (!/^[1-9][0-9]*$/.test(requested)) return null;
  const size = Number(requested);
  return size <= LARGEST_PAGE ? size : null;
}

/**
 * Per hundred documents on the page, one question about them and one about
 * their own projects, so the count follows the page's size alone.
 */
function questionsFor(candidates: Document[]): CandidateSet[] {
  const sets: CandidateSet[] = [];
  for (let from = 0; from < candidates.length; from += CANDIDATES_PER_QUESTION) {
    const window = candidates.slice(from, from + CANDIDATES_PER_QUESTION);
    sets.push(
      { type: DOCUMENT_TYPE, ids: window.map((document) => document.id) },
      { type: PROJECT_TYPE, ids: [...new Set(window.map((document) => document.projectId))] },
    );
  }
  return sets;
}

function readableFrom(onDocuments: Lookup, onProjects: Lookup): Readable {
  if (onDocuments.tenantWide || onProjects.tenantWide) return "all";
  return { documentIds: onDocuments.ids, projectIds: onProjects.ids };
}

function merged(parts: BatchedAnswers[]): BatchedAnswers {
  return {
    answers: new Map(parts.flatMap((part) => [...part.answers])),
    questions: parts.reduce((sum, part) => sum + part.questions, 0),
  };
}

function textField(body: unknown, field: string): string {
  if (typeof body !== "object" || body === null) return "";
  const value: unknown = Reflect.get(body, field);
  return typeof value === "string" ? value.trim() : "";
}

/** The `/api` routes; mount them at `/api`. */
export function createApi(deps: ApiDependencies): Hono<ProtectedEnv> {
  const { auth, tenant, workspace, cursors } = deps;
  const app = new Hono<ProtectedEnv>();

  app.use(auth.bff.attachToken(), auth.resourceServer.protect());

  app.use(async (c, next) => {
    if (!auth.resourceServer.getContext(c).user) {
      return c.json(
        {
          error: "forbidden",
          detail: "This portal acts for a signed-in person, and a machine credential has no self.",
        },
        403,
      );
    }
    return await next();
  });

  app.onError((error, c) => {
    if (error instanceof TenantCheckRefusedError) {
      if (error.retryAfter !== undefined) c.header("Retry-After", error.retryAfter);
      return c.json(
        {
          error: "permission_check_refused",
          detail: "The permission check is temporarily refused; try again after Retry-After.",
        },
        429,
      );
    }
    if (error instanceof TenantApiError) {
      return c.json({ error: "bad_gateway", detail: error.message }, 502);
    }
    throw error;
  });

  const person = (c: Context<ProtectedEnv>): TenantUser => {
    const user = auth.resourceServer.getContext(c).user;
    if (!user) throw new Error("The person guard above did not run.");
    return user;
  };
  const authorization = (c: Context<ProtectedEnv>): string => c.req.header("authorization") ?? "";

  const noSuchDocument = (c: Context<ProtectedEnv>): Response =>
    c.json({ error: "not_found", detail: "No such document." }, 404);

  const invalidRequest = (c: Context<ProtectedEnv>, detail: string): Response =>
    c.json({ error: "invalid_request", detail }, 400);

  async function readableDocument(c: Context<ProtectedEnv>, documentId: string) {
    const document = await workspace.find(documentId);
    // A miss still makes both tenant calls, including when the tenant refuses
    // a check. Keep unrecognized path input local and discard any stand-in grant.
    const { id, projectId } = document ?? { id: "missing-document", projectId: "missing-project" };
    const [onDocument, onProject] = await Promise.all([
      tenant.check(authorization(c), { type: DOCUMENT_TYPE, id }, PORTAL_PERMISSIONS),
      tenant.check(authorization(c), { type: PROJECT_TYPE, id: projectId }, PORTAL_PERMISSIONS),
    ]);
    const decision = { onDocument, onProject };
    return document && holds(decision, READ) ? { document, decision } : undefined;
  }

  app.get("/documents", async (c) => {
    const limit = pageSize(c.req.query("limit"));
    if (limit === null) {
      return invalidRequest(c, `limit is a whole number from 1 to ${LARGEST_PAGE}.`);
    }
    const cursor = c.req.query("cursor");
    const after = cursor === undefined ? undefined : await cursors.open(person(c).id, cursor);
    if (after === null) {
      return invalidRequest(c, "That cursor is not from this listing. Start again without it.");
    }

    const [readOnDocuments, readOnProjects] = await Promise.all([
      tenant.lookup(authorization(c), DOCUMENT_TYPE, READ),
      tenant.lookup(authorization(c), PROJECT_TYPE, READ),
    ]);
    const page = await workspace.page({
      orderKey: cursors.orderKey,
      after,
      limit,
      readable: readableFrom(readOnDocuments, readOnProjects),
    });
    const candidates = page.documents;
    const questions = questionsFor(candidates);
    const [names, answered] = await Promise.all([
      workspace.projectNames([...new Set(candidates.map((document) => document.projectId))]),
      tenant.checkMany(authorization(c), questions, PORTAL_PERMISSIONS),
    ]);
    const onDocuments = merged(answered.filter((_, set) => questions[set]?.type === DOCUMENT_TYPE));
    const onProjects = merged(answered.filter((_, set) => questions[set]?.type === PROJECT_TYPE));

    const visible = candidates
      .map((document) => ({
        document,
        decision: {
          onDocument: onDocuments.answers.get(document.id) ?? {},
          onProject: onProjects.answers.get(document.projectId) ?? {},
        },
      }))
      .filter(({ decision }) => holds(decision, READ));

    return c.json({
      documents: visible.map(({ document, decision }) => ({
        id: document.id,
        title: document.title,
        projectId: document.projectId,
        projectName: names.get(document.projectId) ?? null,
        readableVia: readableVia(decision),
        canRevise: holds(decision, REVISE),
        canShare: holds(decision, SHARE),
      })),
      levelsAsked: [DOCUMENT_TYPE, PROJECT_TYPE],
      lookupsAsked: readOnDocuments.questions + readOnProjects.questions,
      questionsAsked: onDocuments.questions + onProjects.questions,
      listedBy: "POST /api/check/lookup",
      decidedBy: "POST /api/check/batch",
      nextCursor: page.next === undefined ? null : await cursors.seal(person(c).id, page.next),
    });
  });

  app.get("/documents/:documentId", async (c) => {
    const readable = await readableDocument(c, c.req.param("documentId"));
    if (!readable) return noSuchDocument(c);
    const { document, decision } = readable;

    const names = await workspace.projectNames([document.projectId]);
    return c.json({
      document: {
        id: document.id,
        title: document.title,
        body: document.body,
        updatedAt: document.updatedAt,
        projectId: document.projectId,
        projectName: names.get(document.projectId) ?? null,
      },
      readableVia: readableVia(decision),
      canRevise: holds(decision, REVISE),
      canShare: holds(decision, SHARE),
      decidedBy: "POST /api/check",
    });
  });

  app.patch("/documents/:documentId", async (c) => {
    const readable = await readableDocument(c, c.req.param("documentId"));
    if (!readable) return noSuchDocument(c);
    const { document, decision } = readable;
    if (!holds(decision, REVISE)) {
      return c.json(
        {
          error: "forbidden",
          detail: `Your access to this document is read-only. Widening it takes a new grant on the document, which is an administrative write on the tenant and is not something ${SHARE} confers; this portal uses that permission only to decide who is offered the option.`,
          decidedBy: "POST /api/check",
        },
        403,
      );
    }

    const body = textField(await c.req.json().catch(() => null), "body");
    if (!body) return invalidRequest(c, "A revision needs a body.");

    return c.json({
      document: await workspace.revise(document.id, body),
      decidedBy: "POST /api/check",
    });
  });

  app.get("/me", (c) => {
    const user = person(c);
    return c.json({
      subject: user.id,
      username: user.username ?? null,
      permissions: user.permissions,
      organizationSlug: user.organizationSlug ?? null,
    });
  });

  return app;
}
