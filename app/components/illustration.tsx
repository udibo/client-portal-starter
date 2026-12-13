import type { ReactNode } from "react";

export function Illustration(): ReactNode {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 360 288"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-52 max-w-full text-accent md:w-2/5"
    >
      <defs>
        <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="8" cy="8" r="1.5" fill="currentColor" opacity=".24" />
        </pattern>
      </defs>
      <ellipse cx="180" cy="144" rx="178" ry="139" fill="url(#dots)" />
      <path
        d="M62 203V83q0-14 14-14h59l20 21h122q14 0 14 14v99Z"
        fill="currentColor"
        opacity=".55"
      />
      <g transform="rotate(-8 184 137)">
        <path
          d="M102 209V53q0-12 12-12h108l35 35v133Z"
          fill="var(--surface)"
          stroke="currentColor"
          strokeWidth="3"
        />
        <path d="M222 42v34h34" stroke="currentColor" strokeWidth="3" />
        <path d="M134 78h41" stroke="currentColor" strokeWidth="9" />
        <path d="M134 101h86m-86 20h64" stroke="currentColor" strokeWidth="6" opacity=".3" />
      </g>
      <path
        d="M63 211 48 143q-2-12 10-12h238q12 0 10 12l-15 68q-3 17-20 17H83q-17 0-20-17Z"
        fill="currentColor"
      />
      <path d="M164 172v-8a13 13 0 0 1 26 0v8" stroke="var(--accent-ink)" strokeWidth="5" />
      <rect x="156" y="171" width="42" height="32" rx="6" fill="var(--accent-ink)" />
      <path d="M177 184v6" stroke="currentColor" strokeWidth="5" />
    </svg>
  );
}
