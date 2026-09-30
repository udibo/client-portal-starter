import { redirect } from "react-router";
import type { RouteLoaderArgs } from "@udibo/juniper";
import { carriesSession } from "@/auth-navigation.ts";
export function loader({ request }: RouteLoaderArgs): null {
  if (carriesSession(request)) throw redirect("/projects");
  return null;
}
