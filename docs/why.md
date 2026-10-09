# Why client-portal is built this way

The reasoning behind this starter, kept out of the [README](../README.md) so
that one stays a quickstart. It is yours to keep, rewrite or delete.

## What the app actually does

- **Hosted sign-in through a BFF.** A confidential OAuth2 client resolves your
  tenant's endpoints from
  `{UDIBO_ISSUER}/.well-known/oauth-authorization-server` (RFC 8414) and runs
  the authorization-code flow through `@udibo/oauth2`'s Hono BFF. Tokens live
  server-side, encrypted in this app's own database behind an HttpOnly cookie,
  and never reach the browser. Sessions survive a restart, every instance on the
  database honours the same cookie, and signing out ends the session on the
  server.
- **Renders a page of documents with one question per level, not one per row.**
  `GET /api/documents` takes a page of candidate ids from this app's own
  workspace and asks `POST {UDIBO_ISSUER}/api/check/batch` once for the
  documents and once for their projects. The batch answers up to 100 candidate
  ids, each one exactly as a single check would, so a page of a hundred rows
  costs the same two requests a page of three does — and one more per level per
  additional hundred, with at most four of those requests in flight at once. The
  route reports the count the code actually made rather than the one it was
  written to make, and its suite asserts that number. _Pages, and why one can
  come back short_ below says how a page is bounded.
- **Separates reading from revising on the same credential.**
  `GET /api/documents/:documentId` and `PATCH /api/documents/:documentId` ask
  `POST {UDIBO_ISSUER}/api/check` about the document and its project. A person
  holding `documents:read` and not `documents:write` gets `200` on one and `403`
  on the other. That difference is the whole of what a per-resource role buys.
- **Reaches a project's grant down onto its documents — because this app
  asked.** Your tenant derives nothing across resources: a grant on
  `project:apollo` is not a grant on `document:apollo-brief`. This app knows the
  relationship, so it asks about both levels and unions the answers. See
  _Inheritance is yours_ below.
- **Admits a whole client organization through one grant.** A grant's subject
  can be an organization instead of a person, so sharing a document with a
  client company is one tuple, and a member nobody named reads it. Not a line of
  this app changes for it.
- **Answers an unshared document like a missing one.** A document the caller
  holds no read on answers `404` with the same body as an unknown id, so the
  response cannot be used to learn which of the business's documents exist. The
  two still differ in timing: an unknown id answers after one database read, an
  unshared one after two questions to your tenant. The revise refusal is a `403`
  instead — a caller who already holds read knows the document exists, so the
  status tells them nothing new.
- **Refuses a credential with no person behind it.** A `client_credentials`
  token authenticates fine, and in this product it always carries an application
  owner — the tenant refuses to create such an application without one. What
  makes it recognisable is that your tenant deliberately omits `sub` from the
  introspection response for that grant, so this app sees no person. Every route
  under `/api` refuses it before asking the tenant an authorization question:
  `/api/check` refuses a machine credential too, and forwarding one would turn a
  `403` this app can explain into a bad gateway it cannot. **Note the
  precondition:** RFC 7662 makes `sub` optional rather than forbidden, so an
  issuer that returns it for a machine grant would leave this guard admitting
  the credential as its application's owner. Against any other issuer, read the
  grant type.

## Why nothing here reads the `permissions` claim

The claim is projected onto the session and shown on the page, and no decision
is made from it. It is resolved for the scope the credential names — your
tenant, or one organization — and a resource grant is neither of those. The
consequence is worth seeing rather than reading about: this app's suite signs in
a client who holds no role at all — so the credential carries **no**
`permissions` claim, which your tenant omits rather than sending empty, and
which this app's own projection turns into `[]` — and shows them the document
they were granted. It also drives the shared negative-actor matrix, where an
actor whose claim reads `["documents:read"]` sees **nothing**, because that
permission is held inside an organization and no document was ever granted to
them.

Two more things follow, and both are properties of the tenant's model rather
than of this app:

- **A resource answer has no organization half.** It covers your tenant-wide
  roles plus the grants on that one instance. What pins it is the negative-actor
  matrix: two of its actors hold `documents:read` through an organization-scoped
  assignment and are required to see nothing. Add an organization half and both
  would see every document.
- **Switching the active organization changes nothing about a document.** A
  separate test drives one person's three credentials — naming no organization,
  then each of the two they belong to — and requires the same answer from all
  three.
- **An organization's grant resolves through membership**, not through the
  credential's active organization. A member of the client company reads the
  shared document whether or not their token names that company.

## Inheritance is yours

Your tenant is deliberately not the place your hierarchy lives — your database
is. It therefore cannot derive: a grant on a project reaches that project's own
resource instance and nothing else.

This app owns the edge from a document to its project, so it asks about both and
unions what comes back. That is one extra question per level, and a page of rows
costs one batched question per level rather than one per row. The alternative is
fanning a grant out to every document when somebody joins a project, which makes
the write proportional to the document count and leaves your app owning
revocation consistency — a trade, and this template takes the read-side cost
instead. The tenant does not yet hold the edge itself, and one request cannot
yet name several resources.

## Pages, and why one can come back short

`GET /api/documents` answers a page at a time. A page is a stretch of the
workspace's documents — `limit` of them, 100 unless the request asks for between
1 and 500 — and the answer lists the ones in that stretch the caller may read.
When documents remain after the stretch, the answer carries a `nextCursor`: pass
it back as `cursor` for the next page, and stop when it is `null`.

So a page can come back short, or empty, with more to follow. Your tenant
answers whether the caller holds a permission on ids this app names; it cannot
yet answer which ids they hold it on. The app therefore asks about a stretch of
candidates and drops the refused ones, and a client who can read three of an
agency's thousand documents sees mostly empty pages until theirs come up. What a
page costs is set by its stretch, not by how much of it the caller can read. For
each hundred candidates it asks one question about the documents and one about
their projects, so a page of 500 asks ten, however sparse it is and however the
documents the caller cannot see are spread across projects. Asking about the
whole page's projects at once would cost fewer questions when projects are few,
and the count would tell a client how many projects their hidden documents
belong to. Follow `nextCursor` until it is `null`, never until a page comes back
empty. The projects pages do exactly that, then sort what they collected by
project and title, so a project whose documents sit on a later page still opens.

The stretches run in a secret order, not by id: a document's place is the
SHA-256 of a key derived from `SESSION_SECRET` followed by its id. In id order,
a page of one would tell a client whether any hidden document sorts between two
they can read, and so whether a guessed id exists. In the secret order, where a
document falls says nothing about its id. The cost is that every page hashes
every document, which is cheap at thousands of rows. Past that, add a column of
random values, backfill it for the documents you already have, index it, and
order by it instead.

The cursor holds a position in that order, never an id, so every cursor has the
same length. It is sealed with AES-256-GCM under another key derived from
`SESSION_SECRET`, because a page can stop at a document the caller cannot read.
It is bound to the person it was issued to: a cursor this app did not seal for
the caller is refused with `400` — malformed, forged, altered, or someone else's
alike — and so is a `limit` outside 1 to 500, before the tenant is asked
anything. It is not bound to the organization the person acts in, because a
document answer has no organization half. Rotating `SESSION_SECRET` reshuffles
the order and ends the cursors sealed under the old first entry: a listing that
was part-way through answers `400`, and the projects page shows its error with
Retry, which starts again from the first page.

Paging does let a reader count the documents they cannot see: page with
`limit=1`, and every empty page is one of them. It never tells them which ones.
Opened by id, a document they cannot read answers with the same status and body
as one that does not exist.

## Sessions that survive a restart

The BFF keeps its sessions in this app's own `sessions` table, through
`data/session-store.ts`, rather than in the toolkit's encrypted cookie. The
cookie-only store needs no database, and that is the whole of its appeal: its
`destroy` cannot end a session, because the cookie _is_ the session and a copy
of it keeps working until it expires — sign-out clears one browser and nothing
else, and a deployment cannot end a session it has learned is compromised. A row
in your database can be deleted, so here sign-out is a server-side fact, a
restart keeps everyone signed in, and every instance on the database answers the
same cookie. The table is built so that reading it gains an attacker little: the
cookie value is a 256-bit random secret stored only as its SHA-256, so the rows
cannot be turned into working cookies, and the session — tokens, claims and all
— is one AES-256-GCM ciphertext under a key derived from `SESSION_SECRET` with a
fresh nonce per write, bound to its own row, so the rows cannot be turned into
tokens either. `SESSION_SECRET` accepts a list so the key can rotate without a
sign-out: the first entry seals, every entry opens, and the old one can go once
the 14-day session lifetime has passed. Expired rows are simply ignored by every
read and purged on the next sign-in, so there is no job to schedule.

## Product pages

The public landing renders its heading and sign-in link on the server. A cookie
redirects `/` into `/projects`; `/projects` and `/documents` send visitors
without one to sign-in and preserve their destination. Cookie presence helps
navigation only. API routes continue to authenticate and authorize every
request, so a page reached with a stale cookie shows a sign-in link once its
first request answers 401. The session cookie is `SameSite=Lax` rather than the
BFF's default `Strict`: a `Strict` cookie is withheld on the cross-site redirect
chain back from the tenant, which these guards read before the page renders, so
sign-in would loop back to itself. `Lax` still keeps the cookie off a cross-site
POST, and the `x-csrf` header the BFF requires on every credentialed request is
the layer behind it. What `Lax` does let through is a top-level `GET`, and Sign
out is one (`components/app-shell.tsx`): another site can link a signed-in
person to `/auth/logout` and end their session. That is forced sign-out, not
access, and it is the trade this app makes knowingly.

A signed-in page also renders its shell on the server. The root middleware
(`oauth2/session-page.ts`) calls `bff.readSession(c)`, which answers what
`GET /auth/session` answers the browser: whether the session is live, and who it
is for. A session past its lifetime, or one whose row is gone, reads as signed
out. The root loader returns that state, and `routes/main.tsx` passes it to the
provider as `initialState`, so the first response carries the header, the
navigation and the person's name, and a cookie whose session ended gets "Your
session ended" with a Sign in link rather than a blank shell. The state is
display-only: the person's id and username, whether a session is live, and when
its access token lapses. It carries no token, no cookie value and no copy of the
`permissions` claim, and nothing authorizes from it. The guards above still test
only that the cookie is present, and every document and project is still decided
per resource by `/api`. Pages built from it are sent
`Cache-Control: private, no-store`.

Signed-in pages load after hydration. Projects follows `GET /api/documents` to
its last page and groups the documents by project in the browser, so no API
changes for it; a project with nothing readable in it, and a document the caller
cannot read, both render the not-found page, because the API answers the two the
same way. Access is labelled in product words — "Can edit", "View only", "Shared
with you through Apollo rebrand" — and no page explains how it was authorized.
Loading, empty, error and retry states sit alongside the content they affect.
The editor is mounted per document and starts from that document's body, so a
draft typed into one never carries into another; it keeps what was typed when a
save fails, sends one request however many times Save is activated, and moves
focus to the field when the body is empty. Opening a document moves focus to its
title, and a saved revision is announced through the page's live region.

A refused write is explained from the stable `error` code the API answers with,
never from its `detail`, which is written for the person reading the logs. Every
response field the suite asserts stays as it was: `decidedBy`, `questionsAsked`
and `levelsAsked` on the listing, now beside its `nextCursor`, and `updatedAt`
on a document, which the page renders as when it was last revised.

## What this app leaves to you

**It does not share anything.** That is the half of a client portal a customer
would reach for first, and your tenant gives your application the surface for
it, but this starter does not call it:

- **Placing or revoking a grant** is `POST /api/resource-grants` and
  `POST /api/resource-grants/revoke` on your tenant's own origin, called with
  your application's own client-credentials token. A tenant owner or
  administrator must first assign that application `resource_grants.write`, and
  the token must carry `identity:organizations:write`. An end user's token is
  refused `403`, so a person cannot grant themselves anything: your backend
  decides who may share and places the grant for them.
- **Listing who already holds a grant** is `GET /api/resource-grants` with the
  resource as `type` and `id` query parameters, on the same terms with
  `resource_grants.read` and `identity:organizations:read`. An end user's token
  is refused here too, because whether that person may see the list is your
  application's decision. This starter has no "shared with" panel.
  `POST /api/check` answers for the caller and takes no subject, on purpose.

So this app does the part it owns: it asks whether the caller holds
`documents:share` on a document or its project, and reports the answer. Knowing
who may widen access is a real resource-level answer and worth rendering. Acting
on it is the `POST /api/resource-grants` call above, made by your backend once
that answer is yes. Without an application credential, an administrator places
the same grant in the dashboard: **Access control → Resources**, pick the type,
enter the resource's id under **Open a resource by id**, and use **Grant role**.
