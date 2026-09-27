# client-portal

A client portal for sharing project documents with your customers. It includes
sign-in, a Postgres workspace, and separate read and edit access for each
document. Built with [Juniper](https://github.com/udibo/juniper) on Deno.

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
pages and email are unavailable locally. The app reports sharing permission but
does not yet change who can access a document. Once you connect your own tenant,
delete the demo files using [FORK.md](FORK.md).

## Run it against your tenant

You need a Udibo Identity tenant. In the dashboard (`/identity/{tenantId}`):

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

And start the app:

```bash
UDIBO_ISSUER=https://<your-tenant-id>.udibo.com \
UDIBO_CLIENT_ID=<application id> \
UDIBO_CLIENT_SECRET=<client secret> \
deno task dev    # http://localhost:8009
```

`APP_ORIGIN` and `DATABASE_URL` are set in `.env` for local development.
`APP_ORIGIN` must be the origin your redirect URI is registered under;
`DATABASE_URL` is the Postgres this app keeps its own projects and documents in,
never anything of your tenant's. All five values are read at startup, so a
missing one fails the boot rather than the first request that needed it.

Sign in and the portal shows exactly the documents you were granted something
on, which level the answer came from, and whether you may revise or widen each
one. Grant somebody `portal-viewer` on one document of a two-document project
and watch the sibling stay invisible. "Answered at the document level" is not
proof that a document grant exists — a tenant-wide role unions into the same
answer, which is why step 3 says to assign none of these tenant-wide.

## Deploy it

Two paths, documented. Both take their configuration from the environment and
apply migrations as a release step, before the new version serves traffic.
Register the production origin's `{APP_ORIGIN}/auth/callback` redirect URI on
your tenant's application first.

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
  -e APP_ORIGIN=https://app.example.com \
  -e UDIBO_ISSUER=https://<your-tenant-id>.udibo.com \
  -e UDIBO_CLIENT_ID=<application id> \
  -e UDIBO_CLIENT_SECRET=<client secret> \
  -e DATABASE_URL=<postgres url> \
  client-portal
```

`.dockerignore` keeps `.env` out of the image, so a value you forget to set
fails the boot rather than falling back to the development default in `.env`.

### With Deno Deploy

1. Create an app in your Deno Deploy organization and set the values above in
   its environment. `DATABASE_URL` must be a Postgres that Deno Deploy can
   reach.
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
  `permissions` claim, why inheritance is yours. Read it before you change the
  parts it covers; delete it whenever you like.
- [`FORK.md`](FORK.md) — making it yours: what to rename, what to delete, and
  what to keep.
