"use client";

import Link from "next/link";

export type GoalsSection = "story" | "limits" | "directions";

const SECTIONS: { key: GoalsSection; label: string; href: string }[] = [
  { key: "story", label: "Story", href: "/goals" },
  { key: "limits", label: "Limits", href: "/goals/limits" },
  { key: "directions", label: "Directions", href: "/goals/directions" },
];

// Local sub-navigation shared across Goals (Story), Limits and Directions so switching between sibling pages
// takes one tap on desktop and phone without opening ⋯ or the global More sheet.
export function GoalsSubNav({ current }: { current: GoalsSection }) {
  return (
    <nav aria-label="Goals sections" className="flex h-9 shrink-0 items-center gap-3 border-b px-4">
      {SECTIONS.map((s) => {
        const active = s.key === current;
        return (
          <Link
            key={s.key}
            href={s.href}
            aria-current={active ? "page" : undefined}
            className={`relative -ml-1 flex h-full shrink-0 items-center px-1 text-body-sm leading-body-sm font-medium whitespace-nowrap transition-colors duration-100 after:absolute after:inset-x-1 after:-bottom-px after:h-0.5 ${
              active ? "text-text after:bg-text" : "text-muted hover:text-text hover:after:bg-border"
            }`}
          >
            {s.label}
          </Link>
        );
      })}
    </nav>
  );
}
