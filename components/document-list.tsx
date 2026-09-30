import { Link as RouterLink } from "react-router";
import type { DocumentRow } from "@/components/documents.ts";
import { Badge } from "@/components/ui.tsx";
export function DocumentList({ documents }: { documents: DocumentRow[] }) {
  return (
    <ul role="list" className="divide-y divide-border border-y border-border">
      {documents.map((document) => (
        <li key={document.id}>
          <RouterLink
            to={`/documents/${encodeURIComponent(document.id)}`}
            className="flex min-h-16 flex-wrap items-center justify-between gap-3 rounded-sm py-4 font-medium hover:bg-border/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span className="min-w-0 break-words">{document.title}</span>
            <Badge variant={document.canRevise ? "default" : "outline"}>
              {document.canRevise ? "Can edit" : "View only"}
            </Badge>
          </RouterLink>
        </li>
      ))}
    </ul>
  );
}
