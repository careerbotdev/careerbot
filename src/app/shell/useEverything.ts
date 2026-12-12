"use client";

import { useQuery } from "convex/react";
import { useDocsSearch } from "fumadocs-core/search/client";
import { staticClient } from "fumadocs-core/search/client/orama-static";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Hit, HitKind } from "../../../convex/search";
import type { Command } from "@/components/CommandPalette";
import type { IconName } from "@/components/icons";

// ⌘K's search: everything in the workspace (search.everything) and the docs (their static index, /api/search, loaded
// the first time something is typed), for what's typed, from 2 characters and 150ms after typing stops. While the next
// answer comes, the last one stays, so the list doesn't flicker. Each result opens where it lives.

const WAIT = 150;
const MIN = 2;
const DOCS = 4;

// Each kind's group in ⌘K and its icon (a role shows its fit score instead, once it has one).
const KINDS: Record<HitKind, { group: string; icon: IconName }> = {
  company: { group: "Companies", icon: "companies" },
  role: { group: "Roles", icon: "pursuits" },
  pursuit: { group: "Pursuits", icon: "pursuits" },
  person: { group: "People", icon: "people" },
  direction: { group: "Directions", icon: "directions" },
  resume: { group: "Resumes", icon: "resumes" },
  recordRole: { group: "Record", icon: "roles" },
  fact: { group: "Facts", icon: "record" },
  project: { group: "Projects", icon: "projects" },
  education: { group: "Education", icon: "education" },
  skill: { group: "Skills", icon: "skills" },
  tool: { group: "Tools", icon: "tools" },
  certification: { group: "Certifications", icon: "certifications" },
  insight: { group: "Insights", icon: "insights" },
  story: { group: "Stories", icon: "story" },
  limit: { group: "Limits", icon: "limits" },
};

// The docs' words come back as Markdown, with the match in <mark>: shown as plain words.
const plain = (text: string) => text.replace(/<\/?mark>/g, "").replace(/[*_`]/g, "");

export function useEverything(go: (href: string) => void) {
  const [search, setSearch] = useState("");
  const [typed, setTyped] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setTyped(search.trim()), WAIT);
    return () => window.clearTimeout(t);
  }, [search]);
  const asking = typed.length >= MIN;

  const answer = useQuery(api.search.everything, asking ? { q: typed } : "skip");
  const [kept, setKept] = useState<Hit[]>([]);
  if (answer && answer !== kept) setKept(answer);
  const hits = useMemo(() => (asking ? (answer ?? kept) : []), [asking, answer, kept]);

  const client = useMemo(() => staticClient({ from: "/api/search" }), []);
  const docs = useDocsSearch({ client }, [client]);
  const { setSearch: setDocs } = docs;
  useEffect(() => setDocs(asking ? typed : ""), [asking, typed, setDocs]);
  const docData = docs.query.data;
  const docRows = useMemo(() => (asking && docData && docData !== "empty" ? docData.filter((r) => r.type !== "text").slice(0, DOCS) : []), [asking, docData]);

  const commands = useMemo(
    (): Command[] => [
      ...hits.map(
        (h): Command => ({
          id: `found-${h.kind}-${h.id}`,
          group: KINDS[h.kind].group,
          label: h.label,
          detail: h.detail,
          icon: KINDS[h.kind].icon,
          score: h.score,
          found: true,
          onSelect: () => go(h.href),
        }),
      ),
      ...docRows.map(
        (r): Command => ({
          id: `found-docs-${r.id}`,
          group: "Docs",
          label: plain(r.content),
          detail: r.breadcrumbs?.map(plain).join(" › ") || undefined,
          icon: "contents",
          found: true,
          onSelect: () => go(r.url),
        }),
      ),
    ],
    [hits, docRows, go],
  );

  // Still looking: typing hasn't settled, or the answer for what's typed hasn't come.
  const finding = search.trim().length >= MIN && (search.trim() !== typed || answer === undefined);
  return { search, setSearch, commands, finding };
}
