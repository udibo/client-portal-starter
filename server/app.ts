/**
 * The server half of the app as one Hono app: the health check, the sign-in
 * routes and this app's API. `server/index.ts` mounts it ahead of React
 * Router; tests drive it directly.
 *
 * @module
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import type { SessionState } from "@udibo/oauth2/client";
import { requestLogger } from "@udibo/oauth2/hono/log";

import { createApi } from "./api.ts";
import type { Config } from "./config.ts";
import { workspaceStore } from "./data/workspace.ts";
import type { Database } from "./db/client.ts";
import { ListingCursors } from "./listing-cursor.ts";
import { createAuth } from "./oauth2.ts";
import type { Auth } from "./oauth2.ts";
import { createTenantApi } from "./tenant-api.ts";
import { receiveUnreadBody } from "./unread-body.ts";

/** What a page may show about the signed-in person: no token, no permissions. */
export interface PageSession {
  isAuthenticated: boolean;
  user: { sub: string; name?: string } | null;
  /**
   * Who is acting for the person, when this is a support session: the token's
   * RFC 8693 `act` claim. Absent for the person's own sign-in.
   */
  actor?: { sub: string };
}

/** The server app and what the page layer needs from it. */
export interface ServerApp {
  app: Hono;
  auth: Auth;
  /** Where the signed-in person manages their own account, on your tenant's host. */
  accountUrl: string;
  /** The signed-in state for a page request, stripped to {@linkcode PageSession}. */
  readPageSession: (c: Context) => Promise<PageSession>;
  /** Whether the request carries this app's session cookie, live or not. */
  carriesSession: (cookieHeader: string | null) => boolean;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The largest request body the server reads, on every route and before any
 * credential is checked: a document revision is the largest body this app
 * expects. Raise it if your documents run longer.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

/** The fields of a session a page may render. */
export function pageSessionOf(session: SessionState): PageSession {
  const user = session.user;
  if (!session.isAuthenticated || !user || typeof user.sub !== "string") {
    return { isAuthenticated: false, user: null };
  }
  const actor = actorOf(user.act);
  return {
    isAuthenticated: true,
    user: { sub: user.sub, ...(typeof user.name === "string" ? { name: user.name } : {}) },
    ...(actor ? { actor } : {}),
  };
}

function actorOf(act: unknown): { sub: string } | undefined {
  if (typeof act !== "object" || act === null) return undefined;
  const sub = (act as { sub?: unknown }).sub;
  return typeof sub === "string" && sub !== "" ? { sub } : undefined;
}

/**
 * Whether a state-changing request came from this app's own pages: the
 * browser's `Sec-Fetch-Site`, else `Origin`, must name this origin. A form post
 * from another site is refused before any action runs.
 */
export function isSameOriginRequest(request: Request, appOrigin: string): boolean {
  if (SAFE_METHODS.has(request.method)) return true;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "same-origin";
  return request.headers.get("origin") === appOrigin;
}

/** Where the server writes its request log and unexpected errors; stdout and stderr by default. */
export interface ServerLog {
  request: (line: string) => void;
  error: (error: unknown) => void;
}

const DEFAULT_LOG: ServerLog = {
  request: (line) => process.stdout.write(`${line}\n`),
  error: (error) =>
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    ),
};

/**
 * Builds the server app for `config` on `db`. Every request is logged with its
 * query values redacted, because sign-in callbacks carry codes and state
 * there. Every answer, pages included, forbids framing. No body past
 * {@linkcode MAX_BODY_BYTES} is read, ahead of the session and the token. An unexpected error
 * answers a bare 500 and is logged, never shown.
 */
export function createServerApp(
  config: Config,
  db: Database,
  log: ServerLog = DEFAULT_LOG,
): ServerApp {
  const [cursorSecret] = config.sessionSecrets;
  if (!cursorSecret) throw new Error("SESSION_SECRET is not set (README.md).");
  const auth = createAuth(config, db);
  const app = new Hono();
  app.use(receiveUnreadBody());

  app.use(requestLogger(log.request));
  app.use(async (c, next) => {
    await next();
    c.res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    c.res.headers.set("X-Frame-Options", "DENY");
  });
  app.onError((error, c) => {
    log.error(error);
    return c.json(
      { error: "server_error", detail: "The server could not complete the request." },
      500,
    );
  });

  app.get("/healthz", (c) => c.text("ok"));

  app.use("*", async (c, next) => {
    const page = !/^\/(?:api|auth)(?:\/|$)/.test(c.req.path);
    if (page && !isSameOriginRequest(c.req.raw, config.appOrigin)) {
      return c.text("This form was sent from another site and was refused.", 403);
    }
    return await next();
  });
  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.text("The request was too large to process.", 413),
    }),
  );

  app.route("/auth", auth.bff.routes());
  app.route(
    "/api",
    createApi({
      auth,
      tenant: createTenantApi(config.issuer),
      workspace: workspaceStore(db),
      cursors: new ListingCursors(cursorSecret),
    }),
  );

  return {
    app,
    auth,
    accountUrl: `${config.issuer}/security`,
    readPageSession: async (c) => pageSessionOf(await auth.bff.readSession(c)),
    carriesSession: (cookieHeader) =>
      (cookieHeader ?? "")
        .split(";")
        .some((entry) => entry.split("=")[0]?.trim() === auth.bff.cookieName),
  };
}
