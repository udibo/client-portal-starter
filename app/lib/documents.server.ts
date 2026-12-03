import type { RouterContextProvider } from "react-router";

import { callApi, expectOk } from "./api.server.ts";
import type { DocumentRow } from "./documents.ts";

/** The listing path a page starts from: the largest page the API serves. */
export const LISTING_PATH = "/api/documents?limit=500";

/**
 * Every document the signed-in person may read, following the listing's
 * cursor to its last page, sorted by project name and then title because the
 * API's order is deliberately meaningless. Only a missing `nextCursor` ends the
 * listing, since a page can come back short when access changes between the
 * API's questions. A refused page stops the whole load, so a page never shows a
 * partial list.
 */
export async function loadEveryDocument(
  request: Request,
  context: Readonly<RouterContextProvider>,
): Promise<DocumentRow[]> {
  const documents: DocumentRow[] = [];
  let path = LISTING_PATH;
  for (;;) {
    const page = expectOk(
      request,
      await callApi<{ documents: DocumentRow[]; nextCursor: string | null }>(
        request,
        context,
        path,
      ),
    );
    documents.push(...page.documents);
    if (!page.nextCursor) break;
    path = `${LISTING_PATH}&cursor=${encodeURIComponent(page.nextCursor)}`;
  }
  return documents.sort(
    (one, other) =>
      (one.projectName ?? "").localeCompare(other.projectName ?? "") ||
      one.title.localeCompare(other.title),
  );
}
