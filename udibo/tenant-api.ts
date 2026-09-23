/**
 * The two authorization questions this app asks its tenant, both on
 * `{UDIBO_ISSUER}` — your tenant's own host — and both answered for the caller
 * and nobody else.
 *
 * Neither takes a scope. An identity scope is only ever issued to a credential
 * administering a tenant, which a customer's end user holds none of and never
 * will; answering only for the caller is what makes authentication a safe
 * floor. Neither can be reached with a machine credential either: the tenant
 * refuses one outright.
 *
 * These exist because a resource-level answer is the one thing a credential
 * cannot carry. A `permissions` claim is resolved for a scope the credential
 * names — the tenant, or one organization — and a grant on a single document
 * is neither. So a portal asks.
 *
 * @module
 */

import { UDIBO_ISSUER } from "@/config.ts";

/** A resource as both the tenant and this workspace name it. */
export interface ResourceRef {
  /** A resource type registered in your tenant, e.g. `document`. */
  type: string;
  /** The id your own system uses. */
  id: string;
}

/** Each asked permission, mapped to whether the caller holds it there. */
export type PermissionAnswers = Record<string, boolean>;

/**
 * Answers for many candidate resources, with the number of requests it took.
 * The count is reported rather than assumed so a route can state what it
 * actually did instead of what it was written to do.
 */
export interface BatchedAnswers {
  answers: Map<string, PermissionAnswers>;
  questions: number;
}

/** Raised when a tenant read did not answer as documented. */
export class TenantApiError extends Error {
  constructor(endpoint: string, status: number) {
    super(`${endpoint} answered ${status}`);
    this.name = "TenantApiError";
  }
}

/**
 * How many candidate ids one batched question may carry. The tenant refuses a
 * question naming more, so a longer candidate list is split rather than
 * truncated — truncating would silently hide rows the caller is entitled to.
 */
const CANDIDATES_PER_QUESTION = 100;

async function askTenant(
  path: string,
  authorization: string,
  body: unknown,
): Promise<unknown> {
  const response = await fetch(`${UDIBO_ISSUER}${path}`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new TenantApiError(`POST ${path}`, response.status);
  }
  return await response.json();
}

/**
 * Asks the tenant, live, which of these permissions the caller holds **on
 * this one resource**.
 *
 * The answer covers tenant-wide roles plus grants on that instance. It does
 * not include the caller's organization roles, so this is a different question
 * from the one the `permissions` claim answers rather than a fresher version
 * of it.
 *
 * @throws {TenantApiError} when the tenant does not answer `200`
 */
export async function checkResource(
  authorization: string,
  resource: ResourceRef,
  permissions: string[],
): Promise<PermissionAnswers> {
  const answer = await askTenant("/api/check", authorization, {
    permissions,
    resource,
  }) as { results: PermissionAnswers };
  return answer.results;
}

/**
 * The same question over many candidate resources of one type, keyed by id.
 * One request per {@linkcode CANDIDATES_PER_QUESTION} candidates, so rendering
 * a page of rows costs a call per page rather than a call per row.
 *
 * Candidates come from your own database. The tenant holds no list of what
 * exists — an id nobody has ever granted anything on is answered from the
 * tenant-wide set like any other — so asking it to enumerate is not an option
 * this replaces.
 *
 * @throws {TenantApiError} when the tenant does not answer `200`
 */
export async function checkResources(
  authorization: string,
  type: string,
  ids: string[],
  permissions: string[],
): Promise<BatchedAnswers> {
  const answers = new Map<string, PermissionAnswers>();
  let questions = 0;
  for (let from = 0; from < ids.length; from += CANDIDATES_PER_QUESTION) {
    const page = ids.slice(from, from + CANDIDATES_PER_QUESTION);
    const answer = await askTenant("/api/check/batch", authorization, {
      permissions,
      resource: { type, ids: page },
    }) as { results: Record<string, PermissionAnswers> };
    questions++;
    for (const id of page) {
      answers.set(id, answer.results[id] ?? {});
    }
  }
  return { answers, questions };
}
