# Why client-portal is built this way

The reasoning behind this starter, kept out of the [README](../README.md) so
that one stays a quickstart. It is yours to keep, rewrite or delete.

## What the app actually does

- **Hosted sign-in through a BFF.** A confidential OAuth2 client resolves your
  tenant's endpoints from
  `{UDIBO_ISSUER}/.well-known/oauth-authorization-server` (RFC 8414) and runs
  the authorization-code flow through `@udibo/oauth2`'s Hono BFF. Tokens live
  server-side behind an HttpOnly cookie and never reach the browser.
- **Renders a page of documents with one question per level, not one per row.**
  `GET /api/documents` takes the candidate ids from this app's own workspace and
  asks `POST {UDIBO_ISSUER}/api/check/batch` once for the documents and once for
  their projects. The batch answers up to 100 candidate ids, each one exactly as
  a single check would, so a page of a hundred rows costs the same two requests
  a page of three does — and one more per level per additional hundred. The
  route reports the count the code actually made rather than the one it was
  written to make, and its suite asserts that number.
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
- **Keeps an unshared document indistinguishable from a missing one.** A
  document the caller holds no read on answers `404`, exactly as an unknown id
  does, so the pair cannot be used to learn which of the business's documents
  exist. The revise refusal is a `403` instead — a caller who already holds read
  knows the document exists, so the status tells them nothing new.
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
