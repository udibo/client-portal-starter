# Making client-portal yours

## Get a copy

This repository is private during beta. If you have access, clone it:

```bash
git clone https://github.com/udibo/client-portal-starter.git my-app
```

Its `deno.json` already carries the two settings Deno accepts only at a
repository root. Keep them:

```json
"minimumDependencyAge": { "age": "P3D", "exclude": ["jsr:@udibo/*"] },
"nodeModulesDir": "auto"
```

The first refuses a third-party release in its first three days, which is when a
compromised one is most often caught; the second gives the build the local
`node_modules` its Tailwind toolchain loads a native addon from.

Then, inside `my-app`, install it, check it and build it:

```bash
deno install
```

```bash
deno task check
```

```bash
deno task build
```

The repository's GitHub Actions workflow runs these three steps and the tests on
every push to `main`, so they are what a copy can do.

Then follow the [README](README.md) to try the local demo and connect your own
tenant.

## Make it look like yours

- **`brand.ts`** owns the product name, tagline, support address and page-title
  helper. The API realm is derived from the name and remains safe for headers.
- **`components/logo.tsx`** is the inline mark; it follows the surrounding text
  color through `currentColor`.
- **`public/favicon.svg`** is the browser-tab icon.
- **The `@theme` block in `main.css`** owns the palette and font stacks. Keep
  the system-dark and explicit `.dark` overrides in sync when changing colors.
  `components/ui.test.tsx` checks contrast in both themes.

The theme follows the visitor's OS setting. To pin light or dark, export
`htmlProps = { className: "light" }` or `htmlProps = { className: "dark" }` from
`routes/main.tsx`.

## First edit

In your standalone copy, change `APP_NAME` and `TAGLINE` in `brand.ts`, replace
both marks, and change the accent in `main.css` in all three palette blocks. Add
`routes/projects/help.tsx` for your clients' help page, using `pageTitle` and
`PageHeader` so it has a product title and one heading. The `/projects`
navigation guard covers it; keep anything a client must be granted to see behind
an authorized `/api` route.

Run `deno task check`, `deno task build`, and `deno task test`. Open the
landing, Projects, a project, a document and its editor at desktop and mobile
sizes in both themes. Check the browser titles, tab icon, support link, keyboard
focus, and a document you were not granted. A signed-out request to
`/projects/help` should redirect to sign-in with that page as its return
destination.

After connecting your tenant, remove the demo-only files listed below and run
the same checks, build and tests again. Keep the fake-tenant tests: they verify
your application independently of the optional demo launcher.

## Rename

- **The service name.** `OTEL_SERVICE_NAME` is `udibo-client-portal-starter` in
  `.env` and `client-portal` in the `Dockerfile`; the `dev` and `build` tasks in
  `deno.json` export their own (`dev`, `build`), which win over `.env`. The
  image tag in the README's `docker build` is `client-portal`.
- **The local database.** `POSTGRES_DB` in `compose.yaml` and the database in
  `.env`'s `DATABASE_URL` are both `client_portal`. Change them together.
- **Your permissions.** `documents:read`, `documents:write` and
  `documents:share` are constants at the top of `routes/api/main.ts` and appear
  in the README's tenant setup.

## Replace

- **`db/schema.ts`, `db/seed.ts`, `data/`, and `db/migrations/`.** The agency's
  projects and documents are examples, and the seed exists only for the
  demonstration. Write your tables, delete the committed migrations, and
  generate yours with `deno task db:generate initial`. Keep the `sessions` table
  and `data/session-store.ts`, which the BFF keeps your people's sessions in,
  and two shapes: a document has an **id you chose**, because that id is what a
  grant names, and a document belongs to a **project**, because that edge exists
  only in your database.
- **`routes/index.tsx`, `routes/projects/` and `routes/documents/`.** The first
  is the public landing; the other two are the signed-in product pages — project
  cards, a project's documents, a document and its editor. Replace them with
  your screens. Keep the `main.ts` in each app directory: it sends a visitor
  with no session cookie to sign-in and back, and `/api` still authorizes every
  request on its own.

## Delete after connecting your tenant

Delete `demo.ts` and `demo.test.ts`, the `demo` task and permission set in
`deno.json`, and `demo.test.ts` from the test command. They provide only the
local demonstration. Keep the app's authorization checks and `app.test.ts`. Keep
`db/seed.ts` while `app.test.ts` uses its fixtures. Replace those fixtures and
adapt the tests before deleting the seed file and its task.

## Keep

- **`oauth2/` and `routes/auth/`.** Hosted sign-in through the BFF.
- **`oauth2/session-page.ts`.** Each page request reads its session on the
  server, so a signed-in page renders signed in without JavaScript. It passes
  the page the person's id and username and nothing else from the session. If
  you show more, add display fields to `displayState`; never a token or a cookie
  value, and never something the page then authorizes from. Access stays decided
  per resource by `/api`. It skips only paths no page renders the session on
  (`/api`, `/auth`, `/build`, `/healthz`, and the files that exist in
  `public/`), decided on the decoded path routing uses. A missing path under one
  of those prefixes still reaches the catch-all not-found page, which renders
  signed out and carries no personal data.
- **`udibo/tenant-api.ts`.** The two authorization questions, asked with the
  person's own token. Nothing in this app decides access from the `permissions`
  claim, and a fork should not start.
- **`config.ts`.** A missing value fails the boot.
- **`data/session-store.ts` and the `sessions` table.** Sessions in your
  database, encrypted under `SESSION_SECRET`, so a restart keeps people signed
  in and sign-out ends the session on the server. Replace the store only with
  one that keeps those two properties.

## Production configuration

Put development secrets in `.env.local`; keep `.env` limited to non-secret local
defaults. Production uses environment variables and `deno task serve:prod`.
Preserve `/healthz`, the container's unprivileged user and its health check.
`production.test.ts` runs the production task with a failing test loader and an
unknown page, and verifies that private error details and server file paths do
not reach the response.

## Tests

Keep `app.test.ts`: `deno task test` runs this starter's own tests, and they
come with the fork. They start the app against a fake tenant from
`@udibo/oauth2/testing`, on a throwaway database created on `DATABASE_URL`'s
server, and cover sign-in, the landing and its navigation guard, and every level
a document grant can sit on. They need a running Postgres —
`docker compose up -d` — and nothing else. `components/pages.test.tsx` tests
loading, failures, retries, empty and not-found states, the editor's draft
handling, duplicate submissions and keyboard focus. Its API transport is scoped
to each React tree through `ApiContext`; it never replaces global fetch. Grow
these tests with your routes.

The fake answers what an app asks a tenant for — sign-in, introspection,
UserInfo, memberships and `/api/check` — and Udibo runs one contract suite
against both it and the real identity service, so the two answer alike.

## Leaving

What your clients rely on lives in two places:

- **In your tenant:** the people, the client organizations and their members,
  the permissions `documents:read`, `documents:write` and `documents:share`, the
  roles carrying them, the resource types `document` and `project`, and who
  holds which role on which document or project. The dashboard's **Export**
  page, **Download directory export**, returns all of it in one NDJSON file:
  `user`, `organization`, `organization_membership`, `organization_role`,
  `permission`, `resource_type`, `resource` and `role_assignment` records, and
  your `application` records. It holds no password hashes; the
  [export guide](https://www.udibo.com/docs/identity/export) says what it does
  and does not carry, and what to plan for sign-in after a move.
- **In this portal's own database:** every project and document, under the ids
  you chose, because those ids are what the tenant's role assignments name, and
  which project each document belongs to, which only this database records. It
  is your Postgres; `pg_dump` takes it. The `sessions` table holds only
  signed-in browsers, so leaving it behind just signs people out.

A move keeps your documents and needs an answer, from the new service, to
whether one person may read or revise one document or one project, in place of
the `/api/check` and `/api/check/batch` calls to your tenant today
(`udibo/tenant-api.ts`). Keep the ids stable, or map them.

## What is where

```text
demo.ts              # local personas and isolated demo database; delete after connecting
demo.test.ts         # demo sign-in, refusals and reset isolation; delete with demo.ts
config.ts            # the six environment values, read once at startup
brand.ts             # the product's name, tagline and support address
api-client.ts        # how pages call /api: cookie, CSRF header, refusal codes to sentences
auth-navigation.ts   # is the session cookie present? navigation only, never authorization
listing-cursor.ts    # the listing's secret order, and its next-page cursor sealed to one person
oauth2/
  server.ts          # server-only: discovery client + BFF + introspection resource server
  session-page.ts    # server-only: reads the session for each page, display fields only
  browser-client.ts  # browser-safe: the BffClient for the React provider
udibo/
  tenant-api.ts      # the two authorization questions, with the caller's own token
db/
  schema.ts          # this app's own tables — replace them with yours
  mod.ts             # the Drizzle client on DATABASE_URL
  migrate.ts         # applies db/migrations            -> deno task db:migrate
  seed.ts            # the demonstration workspace       -> deno task db:seed
  migrations/        # generated by `deno task db:generate <name>`
data/
  workspace.ts       # this app's projects and documents, on Postgres
  session-store.ts   # the BFF's sessions, encrypted in the sessions table
components/
  ui.tsx             # the shared kit: fields, buttons, dialogs, menus, live region
  app-shell.tsx      # the signed-in header, navigation and account menu
  app-context.tsx    # what the root loader tells every page: the session to display, account URL, development
  api-context.ts     # the /api transport for a React tree; tests swap it, pages never fetch directly
  use-resource.ts    # loads one /api resource with loading, error and retry
  resource-state.tsx # the skeleton and the error-with-Retry for a resource
  load-error.tsx     # an error message with Retry, or Sign in when the session ended
  document-list.tsx  # a project's documents with their access labels
  documents.ts       # the /api response shapes the pages read
  not-found.tsx      # a page-level not-found state with the way back
  sign-in-link.tsx   # Sign in, returning to the current page
  pages.test.tsx     # the product pages' states, drafts and focus
routes/
  main.tsx           # root layout — <OAuth2Provider> wraps the app
  main.ts            # request logging, the session read; the loader hands the session to the layout
  index.tsx          # the public landing              -> /
  index.ts           # a visitor with a cookie goes to /projects
  [...].tsx          # Page not found
  healthz.ts         # the container health check: ok, with no tenant or database call -> /healthz
  projects/          # project cards and a project's documents   -> /projects/*
  documents/         # a document and its editor                  -> /documents/*
  auth/main.ts       # the BFF's browser endpoints        -> /auth/*
  api/main.ts        # this app's protected API            -> /api/*
main.ts, main.tsx    # auto-generated by `deno task build`
compose.yaml         # a local Postgres                  -> docker compose up -d
Dockerfile           # the production image              -> docker build
production.test.ts   # the production task hides server error details
drizzle.config.ts    # where db:generate reads the schema and writes migrations
```

There is no sign-in, sign-up, profile or organization page here — those are your
tenant's, on your tenant's host, under your branding.

`routes/main.ts` uses `requestLogger()` from `@udibo/oauth2/hono/log`. Both
request and response lines keep the path and parameter names while replacing
every query value with `[redacted]`, including callback `code` and `state`.
Configure reverse-proxy logs and tracing separately; this middleware controls
only the lines it emits.
