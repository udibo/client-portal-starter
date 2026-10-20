import { redirect } from "react-router";

export function loader(): Response {
  return redirect("/projects");
}

export default function DocumentsIndex(): null {
  return null;
}
