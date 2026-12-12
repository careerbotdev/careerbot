"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { Button } from "@/components/Button";
import type { Command } from "@/components/CommandPalette";
import { EmptyState } from "@/components/EmptyState";
import { List, ListGroup, ListRow } from "@/components/ListRow";
import { Menu, type MenuEntry } from "@/components/Menu";
import { PaneHeader, PaneLayout, useScreenSize } from "@/components/Panes";
import { StatusTag } from "@/components/StatusTag";
import { Tabs } from "@/components/Tabs";
import { toast } from "@/components/Toast";
import { useCommands } from "../../shell/ShellContext";
import { useTour } from "../../shell/useTour";
import { RECORD_TOUR } from "../../tours/record";
import { EducationForm, type EducationValues } from "./EducationForm";
import { EducationHead, EducationItem, EducationMark } from "./EducationItem";
import { ADD_EDUCATION, dateRange, degreeLine, type EducationRow, isEducation } from "./words";

type Tab = "education" | "removed";
const busyElsewhere = (e: KeyboardEvent) =>
  !!(e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true'], [role=menu], [role=listbox], [role=dialog], [role=alertdialog]"));

export function Education() {
  const params = useSearchParams();
  const router = useRouter();
  const size = useScreenSize();
  const small = size === "small";
  const items = useQuery(api.extract.items);
  const tour = useTour(RECORD_TOUR, items !== undefined);
  const add = useMutation(api.education.add);
  const [picked, setPicked] = useState<Tab | null>(null);
  const [stay, setStay] = useState<string[]>([]);

  const adding = params.get("add") === "1";
  const asked = params.get("education");
  const rows = useMemo(() => items ?? [], [items]);
  const all = useMemo(
    () =>
      rows
        .filter(isEducation)
        .sort((a, b) => String(b.data.end ?? b.data.start ?? "").localeCompare(String(a.data.end ?? a.data.start ?? ""))),
    [rows],
  );
  const wanted = asked ? all.find((r) => r.id === asked) : undefined;
  const tab: Tab = picked ?? (wanted?.status === "rejected" ? "removed" : "education");
  const shown = all.filter((r) => stay.includes(r.id) || (tab === "removed") === (r.status === "rejected"));
  const counts = { education: all.filter((r) => r.status !== "rejected").length, removed: all.filter((r) => r.status === "rejected").length };
  const open = adding ? undefined : (wanted ?? (small ? undefined : shown[0]));
  const at = open ? shown.findIndex((r) => r.id === open.id) : -1;

  const go = useCallback(
    (change: Record<string, string | null | undefined>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(change)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      const q = next.toString();
      router.push(q ? `/record/education?${q}` : "/record/education", { scroll: false });
    },
    [params, router],
  );
  const openEntry = useCallback((id: string) => go({ education: id, add: null }), [go]);
  const startAdd = useCallback(() => go({ add: "1", education: null }), [go]);
  const close = useCallback(() => go({ education: null, add: null }), [go]);
  const move = useCallback(
    (by: number) => {
      if (!shown.length) return;
      const next = shown[Math.min(shown.length - 1, Math.max(0, (at < 0 ? -1 : at) + by))];
      if (next) openEntry(next.id);
    },
    [shown, at, openEntry],
  );
  const setTab = useCallback((t: Tab) => {
    setPicked(t);
    setStay([]);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.repeat || busyElsewhere(e)) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "j" || key === "k") move(key === "j" ? 1 : -1);
      else if (key === "a") startAdd();
      else if (key === "Escape") {
        if (adding || asked) close();
        else return;
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, startAdd, adding, asked, close]);

  const save = async (v: EducationValues) => {
    try {
      const id = await add({
        school: v.school,
        ...(v.degree ? { degree: v.degree } : {}),
        ...(v.field ? { field: v.field } : {}),
        ...(v.location ? { location: v.location } : {}),
        ...(v.start ? { start: v.start } : {}),
        ...(v.end ? { end: v.end } : {}),
        ...(v.honors ? { honors: v.honors } : {}),
      });
      setTab("education");
      openEntry(id);
      toast({ message: "Education added", icon: "education" });
      return null;
    } catch (e) {
      return e instanceof ConvexError ? String(e.data) : "Couldn’t save the education entry.";
    }
  };

  const listMenu: MenuEntry[] = [
    { label: "Add education", icon: "add", keys: "A", onSelect: startAdd, detail: ADD_EDUCATION.detail, note: ADD_EDUCATION.note },
    "separator",
    {
      label: tab === "removed" ? "Show education" : "Show removed",
      icon: tab === "removed" ? "education" : "setAside",
      onSelect: () => setTab(tab === "removed" ? "education" : "removed"),
      detail: tab === "removed" ? "Lists your education again." : "Lists entries you removed, to restore.",
      note: "Free",
    },
    "separator",
    tour.menu,
  ];
  const commands = useMemo(
    (): Command[] => [
      { id: "education-add", group: "Education", label: "Add education", icon: "add", keys: "A", onSelect: startAdd },
      { id: "education-tab", group: "Education", label: "Education", icon: "education", onSelect: () => setTab("education") },
      { id: "education-removed", group: "Education", label: "Removed education", icon: "setAside", onSelect: () => setTab("removed") },
    ],
    [startAdd, setTab],
  );
  useCommands(commands);

  if (!items) return null;

  const row = (r: EducationRow) => {
    const out = r.status === "rejected";
    return (
      <ListRow
        key={r.id}
        title={r.data.school}
        line={degreeLine(r.data) || r.data.location || "Education"}
        lead={<EducationMark size="row" />}
        tag={out ? <StatusTag tone="neutral">Removed</StatusTag> : r.status === "proposed" ? <StatusTag tone="neutral">Not approved</StatusTag> : undefined}
        meta={out ? undefined : (dateRange(r.data) || undefined)}
        selected={r.id === open?.id}
        onOpen={() => openEntry(r.id)}
        menu={[
          { label: "Open", icon: "goIn", onSelect: () => openEntry(r.id), detail: "Opens this entry.", note: "Free" },
          { label: "Copy link", icon: "link", onSelect: () => void navigator.clipboard.writeText(`${window.location.origin}/record/education?education=${r.id}`).then(() => toast({ message: "Link copied", icon: "link" })), detail: "Copies a link to this entry.", note: "Free" },
        ]}
      />
    );
  };

  const list = (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHeader
        title="Education"
        actions={
          <>
            {small && <Button variant="ghost" iconOnly icon="add" aria-label="Add education" keys="A" detail={ADD_EDUCATION.detail} note={ADD_EDUCATION.note} onClick={startAdd} />}
            <Menu
              label="More for Education"
              items={listMenu}
              trigger={<Button variant="ghost" iconOnly icon="more" aria-label="More for Education" detail="More actions for Education." note="Free" className="data-[state=open]:bg-border data-[state=open]:text-text" data-tour="record.more" />}
            />
          </>
        }
      />
      <div data-tour="record.tabs">
        <Tabs
          label="Education by status"
          className="px-4"
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "education", label: "Education", count: counts.education },
            { value: "removed", label: "Removed", count: counts.removed },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <List label="Education" tour="record.list" className="p-2">
          {tab === "education" ? (
            (shown.length > 0 || adding) && (
              <ListGroup label="Education" count={shown.length}>
                {shown.map(row)}
                {adding && <ListRow title="New education" line="Details not saved yet" lead={<EducationMark size="row" />} selected onOpen={() => {}} />}
              </ListGroup>
            )
          ) : shown.length ? (
            <ListGroup label="Removed" count={shown.length}>
              {shown.map(row)}
            </ListGroup>
          ) : (
            <Note title="Nothing removed" line="Education entries you remove show here, to restore." />
          )}
        </List>
        <div className="px-2 pb-2">
          <div className="flex border-t p-2">
            <span className="flex-1" />
            <Button variant="ghost" size="sm" icon="add" keys="A" detail={ADD_EDUCATION.detail} note={ADD_EDUCATION.note} onClick={startAdd}>
              Add education
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  const addMenu: MenuEntry[] = [{ label: "Cancel", icon: "close", keys: "Esc", onSelect: close, detail: "Closes without saving.", note: "Free" }];
  const item = adding ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <PaneHeader back={small ? { label: "Education", onBack: close } : undefined} actions={<Menu label="More for New education" title="New education" items={addMenu} />} />
      <EducationHead title="New education" line="Add a degree, school or program to your record." />
      <EducationForm small={small} initial={{}} onSave={save} onCancel={close} />
    </div>
  ) : open ? (
    <EducationItem
      key={open.id}
      entry={open}
      small={small}
      large={size === "large"}
      nav={{ at: at + 1, of: shown.length, onMove: move, back: { label: tab === "removed" ? "Removed" : "Education", onBack: close } }}
      onRemoved={(id) => {
        setPicked(tab);
        setStay((s) => (s.includes(id) ? s : [...s, id]));
      }}
    />
  ) : undefined;

  const empty = (
    <EmptyState
      icon="education"
      title={tab === "removed" ? "Nothing removed" : "No education yet"}
      action={
        <Button icon="add" keys="A" detail={ADD_EDUCATION.detail} note={ADD_EDUCATION.note} onClick={startAdd}>
          Add education
        </Button>
      }
    >
      Degrees and schools mentioned in your stories appear in Review, or add them directly here.
    </EmptyState>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PaneLayout list={list} item={item} empty={empty} />
    </div>
  );
}

function Note({ title, line }: { title: string; line: string }) {
  return (
    <li className="flex flex-col gap-0.5 px-3 pt-1 pb-2">
      <span className="text-body-sm leading-body-sm font-medium text-text">{title}</span>
      <span className="text-body-sm leading-body-sm text-muted">{line}</span>
    </li>
  );
}
