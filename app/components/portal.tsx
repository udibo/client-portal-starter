/**
 * The portal's own building blocks, beside the shared kit in `ui.tsx`: the
 * access label a document carries and the trail back up to Projects.
 *
 * @module
 */

import type { ReactNode } from "react";
import { Link } from "react-router";

/** "Can edit" or "View only", the one thing a list row says about access. */
export function AccessBadge({ canRevise }: { canRevise: boolean }): ReactNode {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        canRevise ? "text-accent-ink border-accent bg-accent" : "border-border text-ink-muted"
      }`}
    >
      {canRevise ? "Can edit" : "View only"}
    </span>
  );
}

/** Links every level above the current page, which it marks as current. */
export function Breadcrumb({ items }: { items: { label: string; href?: string }[] }): ReactNode {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
        {items.map((item, index) => (
          <li key={`${index}-${item.label}`} className="flex items-center gap-2">
            {index > 0 ? <span aria-hidden="true">/</span> : null}
            {item.href ? (
              <Link to={item.href} className="text-accent underline underline-offset-2">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
