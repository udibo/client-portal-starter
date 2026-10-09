/**
 * This app's own API, mounted at `/api/*`. Every route sits behind
 * `bff.attachToken()` (session cookie → `Authorization` header) +
 * `resourceServer.protect()` (introspect that token against the tenant), so a
 * handler can both read the introspected claims and forward the same token to
 * the tenant's own APIs.
 *
 * Nothing here authorizes from a claim. A portal's questions are all about one
 * document or one project, and a resource-level grant never rides a
 * credential, so every decision below is a live question to the tenant. The
 * README walks through what that buys:
 *
 * - `GET /documents` asks **one question per level of the hierarchy**, not one
 *   per row: for each hundred of the page's candidate documents, one batched
 *   question over their ids and a second over their projects' ids, at most
 *   four in flight at once. It reports the number of
 *   requests it actually made rather than the number it was written to make,
 *   so the claim is checkable from outside. The candidates come from this
 *   app's own workspace, a page at a time, because the tenant holds no list of
 *   what exists. A page holds the candidates the caller may read, so it can be
 *   short or empty with more to follow, and its `nextCursor` is sealed: it can
 *   stop at a document the caller may not see.
 * - `GET /documents/:documentId` and `PATCH /documents/:documentId` ask about
 *   the document **and** its project and union the two answers. Neither level
 *   implies the other in the tenant's model, and this app is the only place
 *   the relationship between them is recorded.
 * - The read/revise split is the whole of what per-resource roles buy: the
 *   same credential holding `documents:read` on a document and not
 *   `documents:write` gets `200` on one route and `403` on the other.
 * - `documents:share` is read and reported and never acted on. It is this
 *   app's own permission, so it answers who this app offers the option to —
 *   and it is not the authority that writes a grant, which is administrative
 *   over the tenant. Conflating a customer permission with an authority is the
 *   mistake this template exists to teach against, so it must not appear in
 *   the template's own copy.
 * - A document the caller holds no read on answers `404` with the same body
 *   as an unknown id, so the response cannot be used to learn which ids exist;
 *   the two still differ in timing, by the tenant questions. The revise
 *   refusal is a `403` instead, because a caller who already holds read
 *   knows the document exists and the status tells them nothing new.
 * - Every route refuses a credential with no person behind it, before asking
 *   the tenant an authorization question. What identifies one is the shape of
 *   the introspection response, not an absent owner: a machine credential in
 *   this tenant always has one, and the tenant omits `sub` for the
 *   `client_credentials` grant anyway. Note the precondition — RFC 7662 makes
 *   `sub` optional rather than forbidden, so an issuer that returns it for a
 *   machine grant would leave this guard acting as the application's owner.
 *   Against any other issuer, read the grant type. The refusal is here rather
 *   than left to the tenant because `/api/check` refuses a machine credential
 *   too, and arriving there would turn a `403` this app can explain into a
 *   bad-gateway it cannot.
 *
 * @module
 */

import { type Context, Hono } from "hono";

import type { HonoResourceServerVariables } from "@udibo/oauth2/hono/resource-server";

import { SESSION_SECRETS } from "@/config.ts";
import {
  type Document,
  documents,
  findDocument,
  projectNames,
  reviseDocument,
} from "@/data/workspace.ts";
import { ListingCursors } from "@/listing-cursor.ts";
import {
  bff,
  resourceServer,
  type TenantClient,
  type TenantUser,
} from "@/oauth2/server.ts";
import {
  type BatchedAnswers,
  CANDIDATES_PER_QUESTION,
  type CandidateSet,
  checkResource,
  checkResources,
  type PermissionAnswers,
  TenantApiError,
} from "@/udibo/tenant-api.ts";

const DOCUMENT_TYPE = "document";
const PROJECT_TYPE = "project";

const READ = "documents:read";
const REVISE = "documents:write";
const SHARE = "documents:share";
const PORTAL_PERMISSIONS = [READ, REVISE, SHARE];

const DEFAULT_PAGE = 100;
const LARGEST_PAGE = 500;

const cursors = new ListingCursors(SESSION_SECRETS[0]);

type ApiEnv = {
  Variables: HonoResourceServerVariables<TenantClient, TenantUser>;
};

const app = new Hono<ApiEnv>();

app.use(bff.attachToken(), resourceServer.protect());

app.use(async (c, next) => {
  if (!resourceServer.getContext(c).user) {
    return c.json({
      error: "forbidden",
      detail:
        "This portal acts for a signed-in person, and a machine credential has no self.",
    }, 403);
  }
  await next();
});

app.onError((error, c) => {
  if (error instanceof TenantApiError) {
    return c.json({ error: "bad_gateway", detail: error.message }, 502);
  }
  throw error;
});

/** The signed-in person, guaranteed by the middleware above. */
function person(c: Context<ApiEnv>): TenantUser {
  return resourceServer.getContext(c).user!;
}

function authorization(c: Context<ApiEnv>): string {
  return c.req.header("authorization") ?? "";
}

/**
 * What the tenant answered about a document, kept per level rather than
 * flattened, so a route can report which level admitted the caller.
 */
interface DocumentDecision {
  onDocument: PermissionAnswers;
  onProject: PermissionAnswers;
}

function holds(decision: DocumentDecision, permission: string): boolean {
  return decision.onDocument[permission] === true ||
    decision.onProject[permission] === true;
}

function readableVia(decision: DocumentDecision): string | null {
  if (decision.onDocument[READ] === true) return DOCUMENT_TYPE;
  if (decision.onProject[READ] === true) return PROJECT_TYPE;
  return null;
}

async function decide(
  c: Context<ApiEnv>,
  document: Document,
): Promise<DocumentDecision> {
  const [onDocument, onProject] = await Promise.all([
    checkResource(
      authorization(c),
      { type: DOCUMENT_TYPE, id: document.id },
      PORTAL_PERMISSIONS,
    ),
    checkResource(
      authorization(c),
      { type: PROJECT_TYPE, id: document.projectId },
      PORTAL_PERMISSIONS,
    ),
  ]);
  return { onDocument, onProject };
}

function noSuchDocument(c: Context<ApiEnv>): Response {
  return c.json({ error: "not_found", detail: "No such document." }, 404);
}

function pageSize(requested: string | undefined): number | null {
  if (requested === undefined) return DEFAULT_PAGE;
  if (!/^[1-9][0-9]*$/.test(requested)) return null;
  const size = Number(requested);
  return size <= LARGEST_PAGE ? size : null;
}

/**
 * The questions for a page: per hundred candidate documents, one about them and
 * one about their own projects. Asking about the page's projects all at once
 * would make the question count depend on how many projects the documents the
 * caller cannot see belong to.
 */
function questionsFor(candidates: Document[]): CandidateSet[] {
  const sets: CandidateSet[] = [];
  for (
    let from = 0;
    from < candidates.length;
    from += CANDIDATES_PER_QUESTION
  ) {
    const window = candidates.slice(from, from + CANDIDATES_PER_QUESTION);
    sets.push(
      { type: DOCUMENT_TYPE, ids: window.map((document) => document.id) },
      {
        type: PROJECT_TYPE,
        ids: [...new Set(window.map((document) => document.projectId))],
      },
    );
  }
  return sets;
}

function merged(parts: BatchedAnswers[]): BatchedAnswers {
  return {
    answers: new Map(parts.flatMap((part) => [...part.answers])),
    questions: parts.reduce((sum, part) => sum + part.questions, 0),
  };
}

function invalidRequest(c: Context<ApiEnv>, detail: string): Response {
  return c.json({ error: "invalid_request", detail }, 400);
}

app.get("/documents", async (c) => {
  const limit = pageSize(c.req.query("limit"));
  if (limit === null) {
    return invalidRequest(
      c,
      `limit is a whole number from 1 to ${LARGEST_PAGE}.`,
    );
  }
  const cursor = c.req.query("cursor");
  const after = cursor === undefined
    ? undefined
    : await cursors.open(person(c).id, cursor);
  if (after === null) {
    return invalidRequest(
      c,
      "That cursor is not from this listing. Start again without it.",
    );
  }

  const page = await documents({
    orderKey: await cursors.orderKey,
    after,
    limit,
  });
  const candidates = page.documents;
  const projectIds = [
    ...new Set(candidates.map((document) => document.projectId)),
  ];
  const questions = questionsFor(candidates);
  const [names, answered] = await Promise.all([
    projectNames(projectIds),
    checkResources(authorization(c), questions, PORTAL_PERMISSIONS),
  ]);
  const onDocuments = merged(
    answered.filter((_, set) => questions[set].type === DOCUMENT_TYPE),
  );
  const onProjects = merged(
    answered.filter((_, set) => questions[set].type === PROJECT_TYPE),
  );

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
    questionsAsked: onDocuments.questions + onProjects.questions,
    decidedBy: "POST /api/check/batch",
    nextCursor: page.next === undefined
      ? null
      : await cursors.seal(person(c).id, page.next),
  });
});

app.get("/documents/:documentId", async (c) => {
  const document = await findDocument(c.req.param("documentId"));
  if (!document) return noSuchDocument(c);

  const decision = await decide(c, document);
  if (!holds(decision, READ)) return noSuchDocument(c);

  return c.json({
    document: {
      id: document.id,
      title: document.title,
      body: document.body,
      updatedAt: document.updatedAt,
      projectId: document.projectId,
      projectName: (await projectNames([document.projectId])).get(
        document.projectId,
      ) ?? null,
    },
    readableVia: readableVia(decision),
    canRevise: holds(decision, REVISE),
    canShare: holds(decision, SHARE),
    decidedBy: "POST /api/check",
  });
});

app.patch("/documents/:documentId", async (c) => {
  const document = await findDocument(c.req.param("documentId"));
  if (!document) return noSuchDocument(c);

  const decision = await decide(c, document);
  if (!holds(decision, READ)) return noSuchDocument(c);
  if (!holds(decision, REVISE)) {
    return c.json({
      error: "forbidden",
      detail:
        `Your access to this document is read-only. Widening it takes a new grant on the document, which is an administrative write on the tenant and is not something ${SHARE} confers — this portal uses that permission only to decide who is offered the option.`,
      decidedBy: "POST /api/check",
    }, 403);
  }

  const submitted = await c.req.json().catch(() => null) as {
    body?: unknown;
  } | null;
  const body = typeof submitted?.body === "string" ? submitted.body.trim() : "";
  if (!body) {
    return c.json({
      error: "invalid_request",
      detail: "A revision needs a body.",
    }, 400);
  }

  return c.json({
    document: await reviseDocument(document, body),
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

export default app;
