import type { ApiAnswer } from "@/api-client.ts";

/** One row of `GET /api/documents`: a document the signed-in person may read. */
export interface DocumentRow {
  id: string;
  title: string;
  projectId: string;
  projectName: string | null;
  readableVia: string | null;
  canRevise: boolean;
  canShare: boolean;
}

export interface ListingBody {
  documents: DocumentRow[];
  /** Where the next page starts; `null` or absent on the last page. */
  nextCursor?: string | null;
}

/** The listing path a page starts from: the largest page the API serves. */
export const LISTING_PATH = "/api/documents?limit=500";

/**
 * Every document the signed-in person may read, following the listing's
 * cursor to its last page, sorted by project name and then title because the
 * API's order is deliberately meaningless. A page can come back short or empty
 * with more to follow, so only a missing `nextCursor` ends the listing.
 * Answers the first refused page as it came.
 */
export async function loadEveryPage(
  callApi: (path: string) => Promise<ApiAnswer>,
  path: string,
): Promise<ApiAnswer> {
  const documents: DocumentRow[] = [];
  let next = path;
  for (;;) {
    const answer = await callApi(next);
    if (answer.status !== 200) return answer;
    const page = answer.body as ListingBody;
    documents.push(...page.documents);
    if (!page.nextCursor) {
      documents.sort((one, other) =>
        (one.projectName ?? "").localeCompare(other.projectName ?? "") ||
        one.title.localeCompare(other.title)
      );
      return { status: 200, body: { documents } };
    }
    next = `${path}&cursor=${encodeURIComponent(page.nextCursor)}`;
  }
}

/** `GET /api/documents/:documentId`, answered only when the person may read it. */
export interface DocumentBody {
  document: {
    id: string;
    title: string;
    body: string;
    projectId: string;
    projectName: string | null;
    updatedAt: string;
  };
  readableVia: string | null;
  canRevise: boolean;
  canShare: boolean;
}

export interface ProjectGroup {
  id: string;
  name: string;
  count: number;
}

/** The projects a listing reaches, in listing order, each with its document count. */
export function groupByProject(documents: DocumentRow[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const document of documents) {
    const group = groups.get(document.projectId);
    if (group) {
      group.count++;
    } else {
      groups.set(document.projectId, {
        id: document.projectId,
        name: document.projectName ?? "Project",
        count: 1,
      });
    }
  }
  return [...groups.values()];
}
