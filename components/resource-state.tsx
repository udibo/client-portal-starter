import { useEffect, useRef } from "react";
import type { Resource } from "@/components/use-resource.ts";
import { LoadError } from "@/components/load-error.tsx";
import { Skeleton, useAnnounce } from "@/components/ui.tsx";

/**
 * A resource's loading and error states, rendered beside the page's heading.
 * A load error is announced through the live region, and Retry hands focus to
 * the page's h1, since the Retry button itself leaves the page while the
 * request is in flight.
 */
export function ResourceState(
  { resource, label }: { resource: Resource<unknown>; label: string },
) {
  const root = useRef<HTMLDivElement>(null);
  const announce = useAnnounce();
  useEffect(() => {
    if (!resource.loading && resource.error) announce(resource.error);
  }, [resource.loading, resource.error, announce]);
  if (resource.loading) {
    return (
      <div aria-busy="true" aria-label={label}>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (resource.error) {
    return (
      <div ref={root}>
        <LoadError
          message={resource.error}
          status={resource.status}
          onRetry={() => {
            const scope = root.current?.closest("main") ?? document;
            const title = scope.querySelector("h1");
            if (title) {
              title.tabIndex = -1;
              title.focus();
            }
            void resource.reload();
          }}
        />
      </div>
    );
  }
  return null;
}
