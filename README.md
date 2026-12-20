# Client portal starter

A client portal for sharing project documents with your customers, on React
Router, Hono and Postgres, signing people in through your Udibo Identity tenant.
Each document has its own read and edit access, decided by your tenant one
document at a time. Connect your tenant, then replace the sample workspace with
your own data.

[Set up your tenant](#set-up-your-tenant) · [Run locally](#run-it) · [Make it yours](#make-it-yours) · [Walkthrough](https://www.udibo.com/docs/identity/client-portal-template)

## What you get

- **Sign-in on your tenant's hosted pages.** Sign-up, passwords, two-factor and
  social sign-in happen there, so this portal renders no credential form. The
  session lives on the server, sealed in this portal's Postgres behind an
  HttpOnly cookie, and tokens never reach the browser. It survives a restart,
  every instance on the database honours the same cookie, and signing out ends
  it. A signed-in page renders signed in before JavaScript runs.
- **A notice during a support session.** If your application turns on support
  sessions, a person on your team who is signed in as someone in the Udibo
  dashboard can open this app as them. The session's `act` claim names who is
  acting, the page session carries it as `actor`, and every signed-in page
  shows a notice. The session ends when the support session does. Read `actor`
  to limit what support may do here.
- **Access decided by your tenant, one document at a time.** You give someone a
  role on one document, or on a whole project. The portal asks your tenant about
  both and accepts either, because only this portal records which project a
  document belongs to.
- **Reading and editing kept separate.** The same person can read a document and
  be refused an edit. A document they cannot read answers `404`, the same as one
  that does not exist, and its page looks the same too.
- **A whole client company at once.** Give an organization a role on a project,
  and every accepted member can read it, including people who join later. You
  can narrow it to members who hold one organization role.
- **One question per level, not per row.** The document list first asks your
  tenant which documents and which projects the person may read
  (`POST /api/check/lookup`, one lookup per level), then pages through only the
  documents whose own id or whose project came back, 100 by default and up to
  500 at a time. So a page is full while readable documents remain. For each
  hundred documents on the page it asks two more questions
  (`POST /api/check/batch`), one about the documents and one about their
  projects, at most four at once, to say which level admitted the person and
  whether they may revise or share. It reports how many requests it made of
  each kind. Its cursor is sealed and bound to the person, because the order is
  secret.
- **A refused question is "not yet", not an error.** If your tenant answers one
  of those questions with `429`, the portal answers `429` too with the tenant's
  `Retry-After` and shows nothing. It never retries for you. A rate limit clears
  after the seconds `Retry-After` names, and a monthly or daily usage limit on
  hosted checks sets `Retry-After` to the reset itself, so a client should wait
  that long and not retry in a loop. Any other answer but `200` is still a `502`.
- **Pages to build on.** A public landing page, Projects, a project's documents
  labelled "Can edit" or "View only", a document page saying whether it was
  shared directly or through its project, and an editor only for people who may
  revise it. They come with empty, error and retry states, light and dark
  themes, and forms that work without JavaScript.

Not here yet: sharing. The portal asks your tenant who may read and edit, and
writes no grant itself, so it has no Share action. Someone gets access in your
tenant's dashboard (**Access control → Resources**), or through your own backend
calling `POST /api/resource-grants` with an application credential (below).
`GET /api/documents` reports `canShare`, from `documents:share`, so you can
decide whom to offer that option once you build it; the permission is yours and
does not itself authorize writing a grant.

## What you need

- Node.js 26 and pnpm.
- A Postgres database. With Postgres running locally, use
  `createdb -h localhost -U postgres client_portal` once or point `DATABASE_URL`
  at an existing empty database. The example uses `postgres:postgres@localhost:5432`.
- A Udibo Identity tenant. [udibo.com](https://www.udibo.com) shows how to get
  one.

## Set up your tenant

In your tenant's dashboard (`/identity/{tenantId}`):

1. **Developers → Applications → Create application**: first-party,
   confidential, grants `authorization_code` and `refresh_token`, opaque access
   tokens, redirect URI `{APP_ORIGIN}/auth/callback` (locally,
   `http://localhost:8009/auth/callback` with environment `development`).
   Under **Organization at sign-in**, choose **Use the session's
   organization** (_One organization per client_ says why). Create a client
   secret and keep both values.
2. **Access control → Permissions**: register `documents:read`,
   `documents:write` and `documents:share`.
3. **Access control → Roles**: create three roles: `portal-viewer`
   (`documents:read`), `portal-editor` (read and write) and `portal-owner`
   (read, write and share). Assign none of them tenant-wide to a client: a
   tenant-wide assignment counts on every document. To place grants through the
   API, copy each role's id from its page; a grant names a role by id.
4. **Access control → Resources**: register the resource types `document` and
   `project`. You never register single documents: a grant on
   `{ type, id }` creates the record on first use, and the `id` is whatever
   your own data calls it.

Then place grants. In the dashboard, open **Access control → Resources**, pick
the type, enter the id under **Open a resource by id**, and use **Grant role**:
it takes a person by email, username or id, or an organization by slug or id,
plus which of its members hold the grant. With the sample workspace, try:

- `portal-editor` for a person on `document` / `apollo-brief`;
- `portal-owner` for your own account on `project` / `apollo`, which reaches
  both Apollo documents because this portal asks about the project too;
- `portal-viewer` for a client organization on `document` / `borealis-brief`.

Your own backend can place the same grants. On your tenant's host,
`POST /api/resource-grants` accepts the `client_credentials` token of one of
your applications once a tenant owner or administrator has assigned it
`resource_grants.write` and the token carries `identity:organizations:write`.
A person's token is refused.

```
POST https://<your-tenant-id>.udibo.com/api/resource-grants
{ "subject": { "type": "user", "id": "<user uuid>" },
  "roleId": "<the portal-editor role's uuid>",
  "resource": { "type": "document", "id": "apollo-brief" } }
```

For an organization, name it as the subject. Without `subject.role` every
accepted member holds the grant; with `"role": "admin"` only the members whose
membership satisfies `admin` do:

```
{ "subject": { "type": "organization", "id": "<organization uuid>", "role": "admin" },
  "roleId": "<the portal-viewer role's uuid>",
  "resource": { "type": "document", "id": "borealis-brief" } }
```

### One organization per client

Make one organization on your tenant for each client company and grant it the
project. Every accepted member reads it, and someone who joins the client later
needs no grant of their own. A grant to a person is for the exception, such as
an outside reviewer; it stays with that person if they change employers. Your
own staff hold a tenant-wide role such as `portal-editor`, which counts on every
document; keep them out of your clients' organizations, and give no client a
tenant-wide role.

With that setting, this portal's sign-in does not show your tenant's
organization picker. An organization grant reaches every accepted member
whichever organization their token acts in, and the portal reads nothing else
from that organization, so
asking a client's member to choose one would change nothing they see. That is
why the application uses **Use the session's organization**. Left on the
default, **Remember last used**, someone in one client organization would be
asked once to choose between it and Personal, and the portal would show them
the same documents either way. If you add a feature that reads the token's
organization, switch to **Remember last used**; turn **Allow personal use** off
only if nobody outside a client organization, such as your staff or an outside
reviewer, signs in here, since without it a person in no organization cannot
sign in.

## Run it

```bash
pnpm install --frozen-lockfile
pnpm env:init
```

`pnpm env:init` creates `.env` from `.env.example` and leaves an existing
file untouched. It generates a fresh
`SESSION_SECRET` for this app. Check `DATABASE_URL` and fill in the tenant
settings below before starting the server. Keep `.env` out of Git.

```bash
pnpm db:migrate
pnpm db:seed            # optional: the sample workspace the grants above name
pnpm dev                # http://localhost:8009
```

| Variable              | Value                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `UDIBO_ISSUER`        | Your tenant's issuer origin, `https://<tenant-id>.udibo.com`                                                  |
| `APP_ORIGIN`          | This app's origin; its registered callback is `{APP_ORIGIN}/auth/callback`                                    |
| `UDIBO_CLIENT_ID`     | The application's client ID                                                                                   |
| `UDIBO_CLIENT_SECRET` | Its client secret                                                                                             |
| `DATABASE_URL`        | The Postgres this app keeps its projects, documents and sessions in, never your tenant's                      |
| `SESSION_SECRET`      | At least 32 bytes of entropy that seals sessions, sign-ins in progress and page cursors; `new,old` rotates it |
| `PORT`                | Optional. Where the server listens; `8009` by default                                                         |

Startup lists missing or malformed settings. Use HTTPS for both `APP_ORIGIN`
and `UDIBO_ISSUER`. Local development also accepts HTTP on `localhost`, its
subdomains, `127.0.0.1` and `[::1]`. Generate a session secret with
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.
To rotate it without signing everyone out, set `SESSION_SECRET=<new>,<old>`:
new sessions use the first, existing ones still open under the second, and after
14 days (the session lifetime) you can drop the old one. The document list's
order and cursors follow the first entry, so a rotation reshuffles the order and
a half-read list starts again.

A sign-in in progress (between **Sign in** and your tenant's redirect back)
is kept in an encrypted cookie in the browser, not on the server: any
instance with the same `SESSION_SECRET` finishes a sign-in another one
started, a deploy mid sign-in loses none, and a browser holds at most three
at once. Its key comes from the first entry, so a sign-in started before a
rotation and finished after it fails and the person signs in again. While
instances with the old and the new first entry serve at once, as in a rolling
deploy, a sign-in that starts on one and finishes on another fails on every
retry until every instance has the new order.

When several instances refresh one session's tokens at the same moment,
`server/session-store.ts` lets one of them refresh under a Postgres advisory
lock and hands the others its result, so the session's refresh token is spent
once. A request that waits longer than `refreshLockWaitMs` (5 seconds) for
another instance's refresh answers `502` and keeps the session; the next
request retries.

Each refresh in flight holds one database connection for as long as it waits
plus the token exchange: up to 5 seconds of waiting, and up to about 30
seconds of exchange when the tenant's discovery document is not cached yet.
Refreshes hold at most half the pool, so the rest stays free for the
refreshes' own reads and writes and for every other request. The pool opens
at most 10 connections per instance (the `pg` default), so 5 sessions refresh
at once and the next waits its turn within the same 5 seconds before it
answers `502`. If you expect more, pass a larger `max` to the pool in
`server/db/client.ts`, within what your Postgres allows across every instance.
A query that finds every connection busy fails after 10 seconds instead of
waiting forever; `connect`'s `connectionTimeoutMs` in the same file sets that.

Sign in and Projects shows one card per project you can read something in. A
project lists its documents with "Can edit" or "View only"; a document page
offers Edit only when you may revise it. Grant somebody `portal-viewer` on one
document of a two-document project and watch the other stay hidden.

## Deploy it

Any host that runs Node 26 and reaches Postgres works:

```bash
pnpm install --frozen-lockfile
pnpm build
DATABASE_URL=<postgres url> pnpm db:migrate   # a release step, before traffic
node build/server/index.js                     # with the variables above set
```

Register the production origin's `{APP_ORIGIN}/auth/callback` redirect URI on
your tenant first. `/healthz` answers `ok` without contacting your tenant or
database. Cookies are `Secure` whenever `APP_ORIGIN` is `https`. An unexpected
error answers a bare `500` and is logged on the server, never shown. No route
reads a request body past 1 MiB (the body limit in `server/app.ts`): a larger
one answers `413` before any session, token or action reads it. Raise it if
your documents run longer.

## Test it

```bash
pnpm test
```

The server tests create a throwaway `test_<hex>` schema in the Postgres
`TEST_DATABASE_URL` (else `DATABASE_URL`) names, apply the migrations, and drop
it afterwards; the page tests need nothing. `pnpm check` runs the linter, the
formatter check and the type checker.

## Make it yours

- Change the name, headline, tagline and support address in `app/brand.ts`.
  Swap the mark in `app/components/logo.tsx` and `public/favicon.svg`.
- Edit `--accent` and `--accent-ink` in both colour schemes in `app/app.css`.
  Tailwind uses them for links, buttons and focus rings. Check contrast in
  both modes. Restyle shared controls in `app/components/ui.tsx`.
- Start with `app/routes/home.tsx` for the landing page. Replace its
  `Illustration` or remove it and its import. If you change the artwork,
  update the decorative SVG check in `app/routes/workspace.test.tsx`.
  The signed-in layout lives in
  `app/routes/workspace.tsx`.
- `server/db/schema.ts` holds the tables. Replace `projects` and `documents`
  with yours, keep an id of your choosing on every row an access question
  names, and run `pnpm db:generate` for a migration. drizzle-kit writes a
  foreign key against `"public"`; drop that qualifier, as
  `server/db/migrations/20261012025805_initial/migration.sql` does, if your `DATABASE_URL` sets a
  `search_path`. Delete `server/db/seed.ts` once you have real data.
- `server/api.ts` is where access is decided. Keep its per-document questions,
  its identical answer for a hidden and a missing document, and their tests
  when you change it. A page guard does not protect the API.
- `server/session-store.ts` and the `sessions` table go together; nothing in
  them is specific to documents.
- `pnpm-workspace.yaml` refuses any dependency version published less than
  three days ago, `@udibo/oauth2` included: when you raise a version, pick a
  release at least that old, then commit the updated `pnpm-lock.yaml`.
- Delete `LICENSE`, or replace it with your own if you plan to open-source
  your project. This starter is MIT-0, so you owe Udibo no attribution, and a
  private project needs no license file: without one, your code stays all
  rights reserved.
