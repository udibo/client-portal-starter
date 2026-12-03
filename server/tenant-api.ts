/**
 * The access questions this app asks your tenant, on its own host and with
 * the signed-in person's own token. Each answers for that person and nobody
 * else, needs no scope, and is refused to a machine credential by the tenant.
 *
 * They exist because a grant on one document is the one thing a credential
 * cannot carry: the `permissions` claim answers for the tenant or one
 * organization, and a document is neither, so a portal asks.
 *
 * @module
 */

/** A resource as both the tenant and this workspace name it. */
export interface ResourceRef {
  /** A resource type registered in your tenant, such as `document`. */
  type: string;
  /** The id your own data uses. */
  id: string;
}

/** Each asked permission, mapped to whether the caller holds it there. */
export type PermissionAnswers = Record<string, boolean>;

/** Candidate ids of one resource type, asked about together. */
export interface CandidateSet {
  type: string;
  ids: string[];
}

/**
 * The answers for one {@linkcode CandidateSet}, keyed by id, with the number of
 * requests they took. The count is reported rather than assumed, so a route can
 * state what it did instead of what it was written to do.
 */
export interface BatchedAnswers {
  answers: Map<string, PermissionAnswers>;
  questions: number;
}

/**
 * What {@linkcode TenantApi.lookup} found: the ids of one type the caller holds
 * a permission on through a grant, and whether a tenant-wide role gives it on
 * every id of the type, with the number of requests the answer took.
 */
export interface Lookup {
  tenantWide: boolean;
  ids: string[];
  questions: number;
}

/** Thrown when the tenant did not answer an access question with a 200; the API answers 502. */
export class TenantApiError extends Error {
  constructor(endpoint: string, status: number) {
    super(`${endpoint} answered ${status}`);
    this.name = "TenantApiError";
  }
}

/** Thrown when the tenant refuses an access question for now (429); the API answers 429 with the same `Retry-After`. */
export class TenantCheckRefusedError extends TenantApiError {
  retryAfter: string | undefined;
  constructor(endpoint: string, retryAfter: string | null) {
    super(endpoint, 429);
    this.name = "TenantCheckRefusedError";
    this.retryAfter =
      retryAfter !== null && /^[0-9]{1,9}$/.test(retryAfter) ? retryAfter : undefined;
  }
}

/**
 * How many candidate ids one batched question carries. The tenant refuses a
 * question naming more, so a longer list is split rather than truncated:
 * truncating would hide rows the caller is entitled to.
 */
export const CANDIDATES_PER_QUESTION = 100;

/**
 * How many batched questions are in flight at once. One at a time makes a large
 * page as slow as its chain of answers; all at once is a burst the tenant may
 * rate-limit.
 */
export const QUESTIONS_IN_FLIGHT = 4;

/** How many ids one lookup request asks for, the most the tenant serves in a page. */
export const IDS_PER_LOOKUP = 1000;

/** The access questions, bound to one issuer. */
export interface TenantApi {
  /**
   * Which of `permissions` the caller holds on this one resource: tenant-wide
   * roles plus grants on that instance, with no organization half.
   *
   * @throws {TenantApiError} when the tenant does not answer 200
   */
  check(
    authorization: string,
    resource: ResourceRef,
    permissions: string[],
  ): Promise<PermissionAnswers>;
  /**
   * The same question over many candidates, answered per set in the order
   * given: one request per {@linkcode CANDIDATES_PER_QUESTION} candidates of a
   * set, at most {@linkcode QUESTIONS_IN_FLIGHT} in flight across every set.
   * The candidates come from your own data; the tenant keeps no list of what
   * exists.
   *
   * @throws {TenantApiError} when the tenant does not answer 200
   */
  checkMany(
    authorization: string,
    sets: CandidateSet[],
    permissions: string[],
  ): Promise<BatchedAnswers[]>;
  /**
   * The reverse question: which ids of `type` the caller holds `permission`
   * on, following the tenant's pages of {@linkcode IDS_PER_LOOKUP} until the
   * last. It stops at the first page that reports `tenantWide`, since then
   * every id qualifies and the list filters nothing.
   *
   * @throws {TenantApiError} when the tenant does not answer 200
   */
  lookup(authorization: string, type: string, permission: string): Promise<Lookup>;
}

async function inPool<T>(limit: number, tasks: (() => Promise<T>)[]): Promise<T[]> {
  const results: T[] = Array.from({ length: tasks.length });
  let next = 0;
  let failed = false;
  async function worker(): Promise<void> {
    while (!failed && next < tasks.length) {
      const index = next++;
      const task = tasks[index];
      if (!task) return;
      try {
        results[index] = await task();
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

/** The {@linkcode TenantApi} on `issuer`, your tenant's own host. */
export function createTenantApi(issuer: string): TenantApi {
  async function ask<T>(path: string, authorization: string, body: unknown): Promise<T> {
    const response = await fetch(`${issuer}${path}`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        throw new TenantCheckRefusedError(`POST ${path}`, response.headers.get("retry-after"));
      }
      throw new TenantApiError(`POST ${path}`, response.status);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shape the tenant's check API documents (/docs/identity/permissions)
    return (await response.json()) as T;
  }

  return {
    async check(authorization, resource, permissions) {
      const { results } = await ask<{ results: PermissionAnswers }>("/api/check", authorization, {
        permissions,
        resource,
      });
      return results;
    },
    async checkMany(authorization, sets, permissions) {
      const questions = sets.flatMap(({ type, ids }, set) => {
        const windows: { set: number; type: string; ids: string[] }[] = [];
        for (let from = 0; from < ids.length; from += CANDIDATES_PER_QUESTION) {
          windows.push({ set, type, ids: ids.slice(from, from + CANDIDATES_PER_QUESTION) });
        }
        return windows;
      });
      const answered = await inPool(
        QUESTIONS_IN_FLIGHT,
        questions.map((question) => async () => {
          const { results } = await ask<{ results: Record<string, PermissionAnswers> }>(
            "/api/check/batch",
            authorization,
            { permissions, resource: { type: question.type, ids: question.ids } },
          );
          return { ...question, results };
        }),
      );
      const batched: BatchedAnswers[] = sets.map(() => ({ answers: new Map(), questions: 0 }));
      for (const { set, ids, results } of answered) {
        const target = batched[set];
        if (!target) continue;
        target.questions++;
        for (const id of ids) target.answers.set(id, results[id] ?? {});
      }
      return batched;
    },
    async lookup(authorization, type, permission) {
      const found: Lookup = { tenantWide: false, ids: [], questions: 0 };
      let cursor: string | undefined;
      do {
        const page = await ask<{ tenantWide?: unknown; ids?: unknown; nextCursor?: unknown }>(
          "/api/check/lookup",
          authorization,
          { permission, resource: { type }, limit: IDS_PER_LOOKUP, cursor },
        );
        found.questions++;
        if (page.tenantWide === true) return { ...found, tenantWide: true };
        if (Array.isArray(page.ids)) {
          for (const id of page.ids) if (typeof id === "string") found.ids.push(id);
        }
        cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
      } while (cursor !== undefined);
      return found;
    },
  };
}
