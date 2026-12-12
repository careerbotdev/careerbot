import type { Doc } from "./_generated/dataModel";
import { isSkill } from "./itemShapes";
import { passageIn, type ToldStory } from "./recordContext";

type Evidence = { storyId: string; version: number; title: string; quote: string; basis: string; itemId?: string };
type Matcher = (text: string) => { at: number; score: number; basis: string } | undefined;

// Keep short names and significant signs (R, AI, C#, C++). Never search inside another word.
const word = /[\p{L}\p{N}\p{M}]+(?:&[\p{L}\p{N}\p{M}]+)*[+#]*/gu;
const maxQuote = 600;

// Keep a contiguous slice of the original paragraph around a match, not a paraphrase or joined snippets.
function excerpt(text: string, at: number) {
  if (text.length <= maxQuote) return text;
  const start = Math.max(0, Math.min(at - 150, text.length - maxQuote));
  const end = start + maxQuote;
  let part = text.slice(start, end);
  if (start && /\S/.test(text[start - 1])) part = part.replace(/^\S+/, "");
  if (end < text.length && /\S/.test(text[end])) part = part.replace(/\S+$/, "");
  return part.trim();
}

function matcher(query: string, related: string[], allowKeywords = true): Matcher {
  const phrases = [query, ...related].map((text, i) => ({
    terms: text.toLowerCase().match(word) ?? [], score: i ? 4 : 6, basis: i ? `related phrase “${text}”` : "query",
  }));
  const wanted = new Set(phrases[0].terms);
  return (text: string) => {
    const tokens = Array.from(text.matchAll(word), (m) => ({ term: m[0].toLowerCase(), at: m.index }));
    for (const { terms, score, basis } of phrases) {
      const first = tokens.findIndex((t, i) => t.term === terms[0] && terms.every((w, j) => tokens[i + j]?.term === w));
      if (first >= 0) return { at: tokens[first].at, score, basis };
    }
    // A longer question can find a shorter concept ("enterprise sales"), but don't follow a single incidental word.
    if (!allowKeywords || wanted.size < 2) return;
    const hits = new Set<string>();
    let at = -1;
    for (const t of tokens) {
      if (!wanted.has(t.term)) continue;
      if (at < 0) at = t.at;
      hits.add(t.term);
    }
    if (hits.size >= 2) return { at, score: 1 + hits.size / wanted.size, basis: `keywords: ${[...hits].join(", ")}` };
  };
}

// The caller supplies readable stories and standing, approved items in this workspace. A concept is a route to
// evidence, not evidence itself. In particular a role listing a skill doesn't make all its quotes about that skill.
export function findEvidence(stories: ToldStory[], items: Doc<"items">[], query: string, related: string[], limit: number): Evidence[] {
  const match = matcher(query, related);
  const byId = new Map(stories.map((s) => [s.id, s]));
  const best: { score: number; hit: Evidence }[] = [];
  function keep(story: ToldStory, quote: string, score: number, basis: string, itemId?: string) {
    if (!quote || (best.length && best.length === limit && best[limit - 1].score >= score)) return;
    const same = best.findIndex(({ hit }) => hit.storyId === story.id && (hit.quote.includes(quote) || quote.includes(hit.quote)));
    if (same >= 0) {
      if (best[same].score >= score) return;
      best.splice(same, 1);
    }
    const hit = { storyId: story.id, version: story.version, title: story.title, quote, basis, ...(itemId ? { itemId } : {}) };
    const index = best.findIndex((b) => b.score < score);
    best.splice(index < 0 ? best.length : index, 0, { score, hit });
    if (best.length > limit) best.pop();
  }

  for (const story of stories) {
    for (const text of story.body.split(/\n\s*\n/)) {
      const found = match(text);
      if (!found) continue;
      const quote = excerpt(text, found.at).trim();
      const shown = text.length > maxQuote ? match(quote) : found;
      if (shown) keep(story, quote, shown.score, `Story matched ${shown.basis}`);
    }
  }
  for (const item of items) {
    if (item.kind !== "insight" && !isSkill(item)) continue;
    const label = item.kind === "insight" ? item.data.text : [item.data.name, item.data.group].filter(Boolean).join(" — ");
    const found = match(label);
    if (!found) continue;
    const basis = `Approved ${item.kind} (${found.basis}): ${excerpt(label, found.at)}`;
    const cite = (origin: Doc<"items">, named?: Matcher) => {
      for (const source of origin.sources) {
        const story = byId.get(source.narrativeId);
        if (!story || story.version !== source.version) continue;
        for (const raw of source.quotes) {
          if (named && !named(raw)) continue;
          const quote = passageIn(story.body, raw);
          if (!quote) continue;
          const at = named && quote.length > maxQuote ? named(quote)?.at : 0;
          if (at !== undefined) keep(story, excerpt(quote, at), found.score - 1, named ? `${basis} via ${origin.kind}` : basis, item._id);
        }
      }
    };
    cite(item);
    // A tool grouped under e.g. CRM may be recorded only through a role. Follow that approved link, but
    // require the role's own passage to mention the tool; dates or a job title alone aren't supporting detail.
    if (isSkill(item) && item.data.group && match(item.data.group)) {
      const { roles, projects } = item.data.from;
      if (!roles.length && !projects.length) continue;
      const named = matcher(item.data.name, [], false);
      for (const origin of items) {
        if (origin.kind === "role" && origin.roleKey && roles.includes(origin.roleKey)) cite(origin, named);
        if (origin.kind === "project" && origin.projectKey && projects.includes(origin.projectKey)) cite(origin, named);
      }
    }
  }
  return best.map((b) => b.hit);
}
