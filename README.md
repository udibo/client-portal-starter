# client-portal

A client portal for sharing project documents with your customers. It includes
sign-in, a Postgres workspace, and separate read and edit access for each
document. Built with [Juniper](https://github.com/udibo/juniper) on Deno.

![The signed-in Projects page, as `deno task demo` serves it: two project cards, Apollo rebrand and Borealis rollout, each with its document count, under a header with the signed-in person's name.](docs/screenshot.png)

## What you get

- **A demo that needs no account.** `deno task demo` runs the portal against a
  stand-in identity tenant on your machine, with four people: agency staff, a
  member of a client company, a person given one document, and a person given
  nothing.
- **Sign-in on your tenant's hosted pages.** Sign-up, passwords, two-factor and
  social sign-in happen there, so this portal renders no credential form. The
  session lives on the server, encrypted in this portal's Postgres behind an
  HttpOnly cookie. It survives a restart, and signing out ends it. A signed-in
  page renders signed in before JavaScript runs (see
  [`docs/why.md`](docs/why.md#product-pages)).
- **Access decided by your tenant, one document at a time.** You give someone a
  role on one document, or on a whole project. The portal asks your tenant about
  both and combines the answers, because only this portal records which project
  a document belongs to.
- **Reading and editing kept separate.** The same person can read a document and
  be refused an edit. A document they cannot read answers `404`, the same as one
  that does not exist.
- **A whole client company at once.** Give an organization a role on a project,
  and every accepted member can read it, including people who join later. You
  can narrow it to members who hold one organization role.
- **One question per level, not per row.** The document list pages through your
  documents, 100 by default and up to 500 at a time. For each hundred documents
  it considers, it asks your tenant two questions, one about the documents and
  one about their projects, and reports how many requests it made. A page can
  come back short, or empty with more to follow (see
  [`docs/why.md`](docs/why.md#pages-and-why-one-can-come-back-short)).
- **Pages to build on.** A public landing page, Projects, a project's documents
  labelled "Can edit" or "View only", and a document page with an editor only
  for people who may revise it. They come with loading, empty, error and retry
  states and a theme that follows the visitor's light or dark setting. Your
  product name, tagline and support address live in `brand.ts`, your mark in
  `components/logo.tsx`, and your colors in `main.css`.
- **Two deploy paths.** A Dockerfile that runs as an unprivileged user with a
  health check, and the steps for Deno Deploy. A missing setting stops the app
  at startup.
- **Tested.** `deno task test` runs this portal's own suite against a stand-in
  identity tenant and throwaway Postgres databases, with Docker and no account.
  This repository's GitHub Actions workflow runs `deno task check`,
  `deno task build` and `deno task test` on every push to `main` and every pull
  request; the runs are at
  [github.com/udibo/client-portal-starter/actions](https://github.com/udibo/client-portal-starter/actions).
  Upstream, where the starter is developed, its access checks are also
  mutation-tested: each listed check is broken on purpose, and the build fails
  unless a named test catches the break.

Not here yet: sharing. The portal asks your tenant who may read and edit, and
writes no role assignment itself, so it has no Share action and no "shared with"
panel. Someone gets access in your tenant's dashboard (**Access control →
Resources**), or through your own backend calling `POST /api/resource-grants`
with an application credential.

## Try it locally

You need Deno and Docker. No hosted account or client credentials are needed:

```bash
deno install
docker compose up -d
deno task demo
```

Open the printed URL and choose **Sign in**. The default person is Ada. Stop the
demo and restart with another name to see how access changes:

```bash
deno task demo carol
```

| Person  | What you can try                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------- |
| `ada`   | Agency staff: read and revise all three documents.                                                            |
| `carol` | Acme client: read Apollo's two documents through her organization; Borealis is hidden and editing is refused. |
| `dan`   | Direct recipient: read only the Apollo creative brief; its sibling and Borealis are hidden.                   |
| `eve`   | No shares: an empty workspace, with no document accessible by guessing its address.                           |

Revisions persist across restarts. `deno task demo --reset` recreates and seeds
only the `<DATABASE_URL database>_demo` database; the configured database is
untouched. Identity changes reset with the local stand-in tenant. Both listeners
bind only to loopback on available ports. To use another local Postgres, set
`DATABASE_URL` in an untracked `.env.local`.

The demo supports the sign-in and access checks this portal uses. Hosted account
pages and email are unavailable locally. The portal shows each person what was
shared with them and whether they may edit it; who can see a document is decided
on your tenant, not in the app. Once you connect your own tenant, delete the
demo files using [FORK.md](FORK.md).

## Run it against your tenant

You need a Udibo Identity tenant. [udibo.com](https://www.udibo.com) shows
whether sign-up is open and how to get an account. Until you have one, the demo
above runs on your machine. Once you do, in the dashboard
(`/identity/{tenantId}`):

1. **Developers → Applications → Create application**: type first-party,
   confidential, grants `authorization_code` + `refresh_token`, redirect URI
   `{your app origin}/auth/callback` (for local development, environment
   `development` and `http://localhost:8009/auth/callback`). Create a client
   secret and keep both values.
2. **Access control → Permissions**: register `documents:read`,
   `documents:write` and `documents:share`.
3. **Access control → Roles**: create three tenant-wide roles — `portal-viewer`
   (`documents:read`), `portal-editor` (read + write), `portal-owner` (read +
   write + share). These are the per-resource vocabulary. Assign none of them
   tenant-wide: a tenant-wide assignment counts on every resource, which is the
   opposite of what a portal wants. To place grants through the API, **copy each
   role's id out of its page** — the grant body below names a role by id, not by
   slug.
4. **Access control → Resources**: register the resource types `document` and
   `project`. You never register individual documents — a grant against
   `{ type, id }` creates the record on first use, and the `id` is whatever your
   own system calls it.

Then place the grants. In the dashboard, open **Access control → Resources**,
pick the type, enter the resource's id under **Open a resource by id**, and use
**Grant role**: it takes a user by email, username or id, or an organization by
slug or id, plus which of its members hold the grant.

Your application can place the same grants itself. On your tenant's own origin,
`POST /api/resource-grants` accepts the client-credentials token of one of your
applications, once a tenant owner or administrator has assigned that application
`resource_grants.write` and the token carries `identity:organizations:write`. An
end user's token is refused. The
[permissions guide](https://www.udibo.com/docs/identity/permissions) covers
assigning that permission. This template places no grants itself; the body is:

```
POST https://<your-tenant-id>.udibo.com/api/resource-grants
{ "subject": { "type": "user", "id": "<user uuid>" },
  "roleId": "<the portal-editor role's uuid>",
  "resource": { "type": "document", "id": "apollo-brief" } }
```

In the API body both ids are uuids the dashboard shows you; a slug is refused.
Place three to see the whole template:

- `portal-editor` for a person on `document` / `apollo-brief`.
- `portal-owner` for your own account on `project` / `apollo` — the grant the
  inheritance section is about.
- One whose subject is a whole client company, which is the cross-organization
  case:

```
{ "subject": { "type": "organization", "id": "<organization uuid>" },
  "roleId": "<the portal-viewer role's uuid>",
  "resource": { "type": "document", "id": "borealis-brief" } }
```

Omit `subject.role` and every accepted member of that organization holds the
grant. Add `"role": "admin"` inside `subject` and only the members whose
membership satisfies `admin` do — the userset grant, which this template's suite
drives both ways.

Then start a database, create the tables, and write the demonstration workspace.
`compose.yaml` runs Postgres locally, and `DATABASE_URL` in `.env` already
points at it; to use another Postgres, set `DATABASE_URL` instead:

```bash
docker compose up -d
```

```bash
deno task db:migrate && deno task db:seed
```

Create an untracked `.env.local` file with your tenant configuration:

```dotenv
UDIBO_ISSUER=https://<your-tenant-id>.udibo.com
UDIBO_CLIENT_ID=<application id>
UDIBO_CLIENT_SECRET=<client secret>
SESSION_SECRET=<session secret>
```

`SESSION_SECRET` is yours to generate — at least 32 bytes of real entropy, for
example:

```bash
deno eval "console.log(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))))"
```

It encrypts the signed-in sessions this app keeps in its database, tokens
included. To rotate it without signing everyone out, set
`SESSION_SECRET=<new secret>,<old secret>`: new sessions use the first entry,
existing ones still open under the second, and after 14 days — the session
lifetime — every session sealed under the old one has expired and you can drop
it. [docs/why.md](docs/why.md#sessions-that-survive-a-restart) says why sessions
live in the database.

Keep secrets in `.env.local`; `.env` contains only local development defaults.
The development, migration and seed tasks load both files, with `.env.local`
taking precedence. Environment variables you already exported take precedence
over both files. `.env.local` is excluded from Git and the container image.

Then start the app at `http://localhost:8009`:

```bash
deno task dev
```

`APP_ORIGIN` and `DATABASE_URL` are set in `.env` for local development.
`APP_ORIGIN` must be the origin your redirect URI is registered under;
`DATABASE_URL` is the Postgres this app keeps its own projects, documents and
signed-in sessions in, never anything of your tenant's. All six values are read
at startup, so a missing one fails the boot rather than the first request that
needed it.

Sign in and Projects shows one card per project you were granted something on.
Each project lists its documents with an access label, "Can edit" or "View
only"; a document page says whether it was shared with you directly or through
its project, and offers Edit only when you may revise it. Grant somebody
`portal-viewer` on one document of a two-document project and watch the sibling
stay invisible. The API behind these pages answers a page at a time, and a page
can come back short or empty with more to follow
([docs/why.md](docs/why.md#pages-and-why-one-can-come-back-short) says why). It
also reports whether the caller may widen access (`canShare`) and which level
answered; "answered at the document level" is not proof that a document grant
exists — a tenant-wide role unions into the same answer, which is why step 3
says to assign none of these tenant-wide. [docs/why.md](docs/why.md) explains
the model.

### One organization per client

Make one organization on your tenant for each client company, and grant it the
project. Every accepted member of that organization then reads the project, and
a person who joins the client later needs no grant of their own: invite them to
the organization and they see what it sees. A grant to a person is for the
exception — an outside reviewer, an accountant who needs one invoice — and it
stays with that person when they change employers. The demo shows both: `carol`
reads Apollo because Acme holds the project, and `dan` reads one document
because he holds it himself.

Inviting someone to an organization happens on your tenant, not in this app: in
the dashboard, or through the organization API with your application's own
credential. This app never writes a grant or a membership.

### Your team vs your clients

Your own staff hold a tenant-wide role such as `portal-editor`, which counts on
every document; that is what `ada` shows in the demo. A client's organization
holds grants on the projects it is engaged on and nothing else. Keep the two
apart: put none of your staff in a client's organization, and assign no
tenant-wide role to a client. The app treats both the same way — it asks the
tenant about the document and its project and shows what comes back — so the
difference lives entirely in what you granted where.

## Telemetry

`.env` turns on Deno's built-in
[OpenTelemetry](https://docs.deno.com/runtime/fundamentals/open_telemetry/)
export (`OTEL_DENO=true`). It sends traces, metrics and logs over OTLP/HTTP to
the `OTEL_EXPORTER_OTLP_ENDPOINT` it sets, `http://localhost:4318`. This starter
bundles no collector, so nothing receives them until you run one. To see them
locally, start Grafana's all-in-one collector, then open Grafana at
<http://localhost:3000>:

```bash
docker run -p 3000:3000 -p 4317:4317 -p 4318:4318 grafana/otel-lgtm:0.8.1
```

Set `OTEL_DENO=false` in `.env.local` to turn it off. `deno task demo` always
runs with it off.

## Deploy it

Two paths, documented. Both take their configuration from the environment and
apply migrations as a release step, before the new version serves traffic.
Register the production origin's `{APP_ORIGIN}/auth/callback` redirect URI on
your tenant's application first.

`serve:prod` reads no env file, so production takes every `OTEL_*` value from
its environment, not from `.env`. The image sets `OTEL_DENO=true`: add
`-e OTEL_EXPORTER_OTLP_ENDPOINT=<your collector's OTLP/HTTP URL>` to receive the
telemetry, or `-e OTEL_DENO=false` to export none. On Deno Deploy, set the same
variables in the app's environment, or leave `OTEL_DENO` unset.

### With Docker

The `Dockerfile` builds an image that serves on port 8009:

```bash
docker build -t client-portal .
```

Apply migrations against the production database, then start it:

```bash
docker run --rm -e DATABASE_URL=<postgres url> client-portal deno task db:migrate
```

For the demonstration workspace only, write it the same way:

```bash
docker run --rm -e DATABASE_URL=<postgres url> client-portal deno task db:seed
```

```bash
docker run -p 8009:8009 \
  -e APP_ENV=production \
  -e APP_ORIGIN=https://app.example.com \
  -e UDIBO_ISSUER=https://<your-tenant-id>.udibo.com \
  -e UDIBO_CLIENT_ID=<application id> \
  -e UDIBO_CLIENT_SECRET=<client secret> \
  -e SESSION_SECRET=<session secret> \
  -e DATABASE_URL=<postgres url> \
  client-portal
```

The image runs as the unprivileged `deno` user. Its health check calls
`/healthz`, which returns `ok` without contacting your tenant or database. The
image sets production mode and runs `serve:prod`'s command, which loads no env
files; `.dockerignore` keeps both `.env` and `.env.local` out of the image.
Missing required values fail at startup, and unexpected server error details
stay out of browser responses. The build caches every dependency, and the
container starts with `--cached-only`, so it boots without network access to a
package registry. A dependency the build did not cache fails the boot and names
the module.

### With Deno Deploy

1. Create an app in your Deno Deploy organization and set the seven values above
   in its environment. `DATABASE_URL` must be a Postgres that Deno Deploy can
   reach. Set `APP_ENV=production` explicitly; use `deno task serve:prod` as the
   runtime command.
2. Build for production:

   ```bash
   deno task build:prod
   ```

3. Remove `public/build` from `.gitignore` in the environment you deploy from.
   The build output is generated, and the Deploy CLI uploads what `.gitignore`
   does not exclude, so without this the app deploys with no client bundle.
4. Apply migrations:

   ```bash
   DATABASE_URL=<postgres url> deno task db:migrate
   ```

5. Deploy:

   ```bash
   deno run -A jsr:@deno/deploy@0.0.9904 --org <your org> --app <your app> --prod
   ```

## Next

- [`docs/why.md`](docs/why.md) — why it is built this way: why nothing reads the
  `permissions` claim, why inheritance is yours, and how the product pages
  relate to the API. Read it before you change the parts it covers; delete it
  whenever you like.
- [`FORK.md`](FORK.md) — making it yours: what to rename, what to delete, and
  what to keep.
