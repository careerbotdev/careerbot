import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { itemsOf } from "./itemShapes";
import { markOf } from "./resumeBasis";

// Everything that cited the merged-away fact now cites the kept one: insights, follow-ups, direction stories and
// evidence, and saved resume bullets and requirements. Nothing is left pointing at a retired fact. A resume's lines in
// one role or project that then rest on the same facts become one: the first stays.
// `text`: the kept fact's wording when it changed (a combine): a line that others became one with takes it, so the
// resume says everything the facts now do.
export async function rebindFact(ctx: MutationCtx, workspaceId: Id<"workspaces">, from: string, to: string, text?: string) {
  const swap = (ids: string[]) => [...new Set(ids.map((x) => (x === from ? to : x)))];
  const has = (ids?: string[]) => !!ids?.includes(from);
  for (const status of ["proposed", "approved", "rejected"] as const) {
    for (const i of await itemsOf(ctx, workspaceId, "insight", status))
      if (has(i.data.factIds)) await ctx.db.patch(i._id, { data: { ...i.data, factIds: swap(i.data.factIds) } });
    for (const q of await itemsOf(ctx, workspaceId, "followup", status))
      if (q.data.factId === from) await ctx.db.patch(q._id, { data: { ...q.data, factId: to as Id<"items"> } });
    for (const d of await itemsOf(ctx, workspaceId, "direction", status)) {
      const t = d.data.detail;
      const touched = has(d.data.evidence) || !!t?.carriesOver.some((x) => has(x.factIds)) || !!t?.reframe.some((x) => has(x.factIds));
      if (!touched) continue;
      const st = (xs: { text: string; factIds: string[]; how?: string }[]) => xs.map((x) => ({ ...x, factIds: swap(x.factIds) }));
      await ctx.db.patch(d._id, {
        data: { ...d.data, ...(d.data.evidence ? { evidence: swap(d.data.evidence) } : {}), ...(t ? { detail: { ...t, carriesOver: st(t.carriesOver), reframe: st(t.reframe) } } : {}) },
      });
    }
  }
  // Lines this rebind made rest on the same facts become one: the first stays, and when the kept fact's wording
  // changed (`text`) it says it. Lines that already rested on the same facts all stay. When any of them is the
  // person's (edited, or named by the resume's layout: own words, a pin or hide, an order), none goes: they stay
  // for Update lines.
  let reworded = false;
  const once = <B extends { text: string; factIds: string[]; edited?: boolean }>(bullets: B[], own: Set<string> = new Set()) => {
    if (!bullets.some((b) => has(b.factIds))) return bullets;
    const keyOf = (ids: string[]) => [...ids].sort().join(",");
    const rebound = bullets.map((b) => ({ ...b, factIds: swap(b.factIds) }));
    const groups = new Map<string, number[]>();
    rebound.forEach((b, i) => b.factIds.length && groups.set(keyOf(b.factIds), [...(groups.get(keyOf(b.factIds)) ?? []), i]));
    const drop = new Set<number>();
    const reword = new Set<number>();
    for (const [key, at] of groups) {
      const firstWas = keyOf(bullets[at[0]].factIds);
      const joined = at.filter((i) => keyOf(bullets[i].factIds) !== firstWas);
      if (!joined.length || at.some((i) => bullets[i].edited || own.has(bullets[i].text))) continue;
      for (const i of joined) drop.add(i);
      if (text && key === to) reword.add(at[0]);
    }
    if (reword.size) reworded = true;
    return rebound.flatMap((b, i) => (drop.has(i) ? [] : reword.has(i) ? [{ ...b, text, edited: undefined, original: undefined, added: undefined }] : [b]));
  };

  for (const r of await ctx.db.query("resumes").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()) {
    const inDoc = !!r.doc && [...r.doc.experience, ...(r.doc.projects ?? [])].some((e) => e.bullets.some((b) => has(b.factIds)));
    const inReq = !!r.requirements?.some((x) => has(x.factIds));
    if (!inDoc && !inReq) continue;
    // Lines the resume's layout names by their words (own words, pins and hides, order) keep them.
    reworded = false;
    const own = new Set([...(r.layout?.words ?? []), ...(r.layout?.bullets ?? []), ...(r.layout?.order ?? []).flatMap((o) => o.lines)].map((x) => x.text));
    const doc = r.doc && inDoc ? { ...r.doc, experience: r.doc.experience.map((e) => ({ ...e, bullets: once(e.bullets, own) })), ...(r.doc.projects ? { projects: r.doc.projects.map((p) => ({ ...p, bullets: once(p.bullets, own) })) } : {}) } : null;
    // A line now in the kept fact's new words: what it was written from takes them as they read, like Add as written,
    // so the resume isn't "changed since" for them; the merged-away fact goes from it.
    const writtenFrom = reworded && text && r.writtenFrom ? { ...r.writtenFrom, facts: [...r.writtenFrom.facts.filter((f) => String(f.id) !== from && String(f.id) !== to), { id: to as Id<"items">, mark: markOf(text) }] } : null;
    await ctx.db.patch(r._id, {
      ...(doc ? { doc } : {}),
      ...(writtenFrom ? { writtenFrom } : {}),
      ...(r.requirements && inReq ? { requirements: r.requirements.map((x) => ({ ...x, factIds: swap(x.factIds) })) } : {}),
    });
  }
}
