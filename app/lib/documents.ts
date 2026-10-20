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

/** One project the listing reaches, with how many of its documents the person may read. */
export interface ProjectGroup {
  id: string;
  name: string;
  count: number;
}

/** The projects a sorted listing reaches, in listing order, each with its document count. */
export function groupByProject(documents: DocumentRow[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const document of documents) {
    const group = groups.get(document.projectId);
    if (group) group.count++;
    else {
      groups.set(document.projectId, {
        id: document.projectId,
        name: document.projectName ?? "Project",
        count: 1,
      });
    }
  }
  return [...groups.values()];
}
