import { index, layout, route } from "@react-router/dev/routes";
import type { RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  layout("routes/workspace.tsx", [
    route("projects", "routes/projects.tsx"),
    route("projects/:projectId", "routes/project.tsx"),
    route("documents", "routes/documents-index.tsx"),
    route("documents/:documentId", "routes/document.tsx"),
    route("documents/:documentId/edit", "routes/document-edit.tsx"),
  ]),
  route("*", "routes/not-found.tsx"),
] satisfies RouteConfig;
