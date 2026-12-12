"use client";

import { useEffect, useRef, useState } from "react";
import { BulkBar } from "@/components/BulkBar";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { rateCompanies } from "@/components/companyRatings";
import { List, ListRow } from "@/components/ListRow";
import { Menu } from "@/components/Menu";
import { PaneHeader } from "@/components/Panes";
import { RejectedRow } from "@/components/RejectedRow";
import { useReviewKeys } from "@/components/ReviewCard";
import { toast } from "@/components/Toast";
import { selectEntries, useSelection } from "@/components/useSelection";
import { WORDS, failed, type Rating } from "../companies/Company";
import { useBar } from "../shell/ShellContext";
import { restore, type Items } from "./decisions";
import { useReviewEnv } from "./env";

// The same selection surface opens from company cards and the Review list, including on a phone.
export function CompanyRows({ data, label, small, onBack, onOpen, initialSelecting = false }: { data: Items; label: string; small: boolean; onBack: () => void; onOpen: (key: string) => void; initialSelecting?: boolean }) {
  const m = useReviewEnv().useDecide();
  const sel = useSelection();
  const startSelecting = sel.start;
  useEffect(() => { if (initialSelecting) startSelecting(); }, [initialSelecting, startSelecting]);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const cards = data.cards.filter((c) => c.type === "company");
  // Keep anyway remains explicit for positive ratings; declining a misfit never needs that extra step.
  const ids = cards.map((c) => c.key);
  const chosen = cards.filter((c) => sel.checked.has(c.key));
  const needsKeep = chosen.some((c) => c.misfit);
  const rateHandler = (value: Rating) => async () => {
    if (busy.current) return;
    if (!chosen.length || (value !== "no" && needsKeep)) return;
    busy.current = true;
    setSaving(true);
    try {
      const { before, error } = await rateCompanies(m.rateMany, chosen.map((c) => ({ id: c.id, value })));
      if (error) failed(error);
      if (!before.length) return;
      sel.done();
      toast({ message: `${before.length} selected companies → ${value === "excited" ? "Target" : value === "maybe" ? "Maybe" : "Not for me"}${error ? " · remaining unchanged" : ""}`, icon: value === "no" ? "reject" : "approve", action: { label: "Undo", key: "U", run: () => { if (busy.current) return; busy.current = true; void rateCompanies(m.rateMany, before).then(({ error }) => { if (error) failed(error); }).finally(() => { busy.current = false; }); } } });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const target = rateHandler("excited");
  const maybe = rateHandler("maybe");
  const decline = rateHandler("no");
  const actions = ([["excited", "Target", "A"], ["maybe", "Maybe", "M"], ["no", "Not for me", "R"]] as const).map(([value, label, keys]) => ({ label, keys, primary: value === "excited", ...WORDS[value], reason: saving ? "Saving selected companies" : value !== "no" && needsKeep ? "Open the selected companies set aside by your goals and choose Keep anyway before rating them Target or Maybe." : undefined, detail: `Applies to the ${chosen.length} selected companies only. ${WORDS[value].detail} Undo restores each original rating and reason.`, onSelect: rateHandler(value) }));
  useReviewKeys({ approve: target, up: maybe, reject: decline, other: { M: maybe, Escape: sel.done } }, sel.on && !saving, pane);
  useBar(small && sel.on ? { kind: "bulk", count: chosen.length, onDone: sel.done, actions: <>{actions.map((a) => <Button key={a.label} size="lg" variant={a.primary ? "primary" : "secondary"} className="flex-1" detail={a.detail} note={a.note} reason={!chosen.length ? "None selected" : a.reason} onClick={a.onSelect}>{a.label}</Button>)}</> } : null);
  return <div ref={pane} className="flex min-h-0 flex-1 flex-col">
    <PaneHeader title={small ? undefined : label} count={cards.length} back={small ? { label, onBack } : undefined} actions={<>{initialSelecting && !small && <Button variant="ghost" detail="Returns to the company cards without changing any ratings." note="Free" onClick={onBack}>Back to cards</Button>}{ids.length > 0 && <Menu label={`More for ${label}`} items={selectEntries(sel, ids, "companies in this review group")} />}</>} />
    <div className="border-b px-4 py-3 text-body-sm leading-body-sm text-muted">
      Only selected companies change. Unrated companies aren’t watched.
      {cards.some((c) => c.misfit) && <p className="mt-2">Target and Maybe need Keep anyway first for companies set aside by your goals. Not for me can include them now.</p>}
    </div>
    {sel.on && <div className="border-b px-4 py-2"><Checkbox label={`${chosen.length} of ${cards.length} review companies selected`} checked={chosen.length === 0 ? false : chosen.length === cards.length ? true : "some"} onChange={(on) => { if (!busy.current) sel.check(ids, on); }} /></div>}
    <div className="min-h-0 flex-1 overflow-y-auto"><List label={label} className="px-2 py-2">
      {cards.map((c) => <ListRow key={c.key} title={c.title} line={c.misfit ? `${c.line} · Open to Keep anyway` : c.line} selecting={sel.on} checked={sel.checked.has(c.key)} onCheck={(on, range) => { if (!busy.current) sel.pick(c.key, on, range ? ids : undefined); }} onOpen={() => onOpen(c.key)} />)}
      {data.declined.map((d) => <RejectedRow key={d.key} title={d.title} line={d.line} decision={d.decision} reason={d.reason ?? undefined} onRestore={() => void restore(d, m).catch(failed)} />)}
    </List></div>
    {!small && sel.on && <div className="p-2"><BulkBar count={chosen.length} actions={actions} onDone={sel.done} /></div>}
  </div>;
}
