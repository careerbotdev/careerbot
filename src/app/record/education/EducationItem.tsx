"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button, type ButtonSize } from "@/components/Button";
import { Icons } from "@/components/icons";
import { Menu, type MenuEntry } from "@/components/Menu";
import { NoteBlock } from "@/components/NoteBlock";
import { Properties, Property } from "@/components/Properties";
import { ReasonField } from "@/components/ReasonField";
import { StatusTag } from "@/components/StatusTag";
import { Heading, Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { type ItemNav, ItemTop, onItemKey } from "../../pursuits/third";
import { useBar } from "../../shell/ShellContext";
import { EducationForm, type EducationValues } from "./EducationForm";
import { dateRange, degreeLine, type EducationRow, summaryLine } from "./words";

export const REMOVE_REASONS = ["Not relevant", "Wrong details", "Duplicate"];
const failed = (e: unknown, fallback = "Couldn’t save that.") => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });

export function EducationMark({ size }: { size: "row" | "item" }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-sm border bg-subtle text-muted ${size === "row" ? "size-7" : "size-10"}`}>
      <Icons.education aria-hidden size={size === "row" ? 16 : 20} />
    </span>
  );
}

export function EducationHead({ title, line, children }: { title: string; line: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-4 border-b px-4 pt-2 pb-6 md:px-8">
      <div className="flex items-start gap-3.5">
        <EducationMark size="item" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Heading>{title}</Heading>
          <Text size="sm" muted>
            {line}
          </Text>
        </div>
      </div>
      {children}
    </div>
  );
}

export function EducationItem({
  entry,
  nav,
  small,
  large,
  onRemoved,
}: {
  entry: EducationRow;
  nav: ItemNav;
  small: boolean;
  large: boolean;
  onRemoved: (id: string) => void;
}) {
  const review = useMutation(api.extract.review);
  const edit = useMutation(api.education.edit);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const d = entry.data;
  const approved = entry.status === "approved";
  const removed = entry.status === "rejected" || removing;
  const title = d.school;
  const line = summaryLine(d) || "Education";

  const set = (status: "approved" | "proposed" | "rejected", note?: string) => review({ id: entry.id, status, ...(note ? { note } : {}) });
  const remove = (reason?: string) => {
    setRemoving(false);
    onRemoved(entry.id);
    const was = entry.status === "proposed" ? "proposed" : "approved";
    void set("rejected", reason).then(
      () => toast({ message: "Education removed", icon: "setAside", action: { label: "Undo", key: "U", run: () => void set(was).catch(failed) } }),
      (e: unknown) => failed(e),
    );
  };
  const restore = () => {
    if (removing) return setRemoving(false);
    onRemoved(entry.id);
    void set("approved").then(
      () => toast({ message: "Education restored", icon: "undo", action: { label: "Undo", key: "U", run: () => void set("rejected", d.rejectedBecause ?? undefined).catch(failed) } }),
      (e: unknown) => failed(e),
    );
  };
  const approval = (on: boolean) =>
    void set(on ? "approved" : "proposed").then(
      () => toast({ message: on ? "Education approved" : "Approval undone", icon: on ? "approve" : "undo", action: { label: "Undo", key: "U", run: () => void set(on ? "proposed" : "approved").catch(failed) } }),
      (e: unknown) => failed(e),
    );
  const copyLink = () =>
    void navigator.clipboard.writeText(`${window.location.origin}/record/education?education=${entry.id}`).then(
      () => toast({ message: "Link copied", icon: "link" }),
      () => failed(null, "Couldn’t copy the link."),
    );
  const addNote = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "n" }));
  const save = async (v: EducationValues) => {
    try {
      await edit({
        id: entry.id,
        school: v.school,
        ...(v.degree ? { degree: v.degree } : {}),
        ...(v.field ? { field: v.field } : {}),
        ...(v.location ? { location: v.location } : {}),
        ...(v.start ? { start: v.start } : {}),
        ...(v.end ? { end: v.end } : {}),
        ...(v.honors ? { honors: v.honors } : {}),
      });
      setEditing(false);
      toast({ message: "Education saved", icon: "approve" });
      return null;
    } catch (e) {
      return e instanceof ConvexError ? String(e.data) : "Couldn’t save the education entry.";
    }
  };

  const menu: MenuEntry[] = [
    { label: "Edit", icon: "edit", keys: "E", onSelect: () => setEditing(true), detail: "Changes the school, degree, field, dates or honors.", note: "Free" },
    { label: "Add a note", icon: "add", keys: "N", onSelect: addNote, detail: "Adds a dated note to this entry.", note: "Free" },
    "separator",
    ...(entry.status === "approved" ? [{ label: "Undo approval", icon: "undo" as const, onSelect: () => approval(false), detail: "Takes the entry back to review, so resumes stop using it.", note: "Free · Undo with U" }] : []),
    ...(entry.status === "proposed" ? [{ label: "Approve", icon: "approve" as const, onSelect: () => approval(true), detail: "Adds this entry to your record so resumes can show it.", note: "Free · Undo with U" }] : []),
    ...(removed
      ? [{ label: "Restore", icon: "undo", onSelect: restore, detail: "Puts this entry back in your record, approved.", note: "Free · Undo with U" } satisfies MenuEntry]
      : ([
          { label: "Remove", icon: "setAside", onSelect: () => remove(), detail: "Takes this entry out of your record and every resume.", note: "Free · Undo with U" },
          { label: "Remove with a note", icon: "setAside", onSelect: () => setRemoving(true), detail: "Takes this entry out of your record and every resume. Asks why first.", note: "Free · Undo with U" },
        ] satisfies MenuEntry[])),
    "separator",
    { label: "Copy link", icon: "link", onSelect: copyLink, detail: "Copies a link to this entry.", note: "Free" },
  ];

  useEffect(() => {
    if (editing) return;
    const onKey = onItemKey({ e: () => setEditing(true) });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);

  const actions = (size: ButtonSize) => {
    const phone = size === "lg";
    const list = [
      entry.status === "proposed" && (
        <Button key="approve" variant="primary" size={size} className={phone ? "flex-1" : ""} icon={phone ? undefined : "approve"} detail="Adds this entry to your record so resumes can show it." note="Free · Undo with U" onClick={() => approval(true)}>
          Approve
        </Button>
      ),
      removed && (
        <Button key="restore" size={size} className={phone ? "flex-1" : ""} icon={phone ? undefined : "undo"} detail="Puts this entry back in your record, approved." note="Free · Undo with U" onClick={restore}>
          Restore
        </Button>
      ),
      <Button key="edit" size={size} className={phone ? "flex-1" : ""} icon={phone ? undefined : "edit"} keys={phone ? undefined : "E"} detail="Changes the school, degree, field, dates or honors." note="Free" onClick={() => setEditing(true)}>
        Edit
      </Button>,
      !removed && (
        <Button key="remove" size={size} className={phone ? "flex-1" : ""} icon={phone ? undefined : "setAside"} detail="Takes this entry out of your record and every resume." note="Free · Undo with U" onClick={() => remove()}>
          Remove
        </Button>
      ),
    ].filter(Boolean);
    return phone ? [<Menu key="more" label={`More for ${title}`} title={title} items={menu} trigger={<Button size="lg" iconOnly icon="more" aria-label="More" detail="More actions for this education entry." note="Free" />} />, ...list.reverse()] : list;
  };
  useBar(small && !editing ? (removing ? { kind: "reason", decision: "Remove", picks: REMOVE_REASONS, onDone: ({ reason }) => remove(reason) } : { kind: "actions", actions: actions("lg") }) : null);

  const details = (
    <Properties columns={large ? 1 : 2}>
      <Property label="School">{d.school}</Property>
      <Property label="Degree">{degreeLine(d) || <span className="text-muted">Not set</span>}</Property>
      <Property label="Dates">{dateRange(d) || <span className="text-muted">Not set</span>}</Property>
      <Property label="Location">{d.location || <span className="text-muted">Not set</span>}</Property>
      <Property label="Honors">{d.honors || <span className="text-muted">None</span>}</Property>
      <Property label="Status">{entry.status === "rejected" ? ["Removed", d.rejectedBecause].filter(Boolean).join(" · ") : approved ? "Approved" : "Not approved"}</Property>
    </Properties>
  );

  return (
    <div data-tour="record.item" className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <ItemTop nav={nav} small={small} menu={menu} title={title} />
      <EducationHead title={title} line={line}>
        {removed && (
          <div className="flex flex-wrap items-center gap-2 md:pl-[54px]">
            <StatusTag tone="neutral">Removed</StatusTag>
            <Text size="sm" muted as="span">
              Left out of every resume
            </Text>
          </div>
        )}
        {!small && !editing && <div className="flex flex-wrap items-center gap-2 md:pl-[54px]">{actions("md")}</div>}
      </EducationHead>
      {editing ? (
        <EducationForm
          small={small}
          initial={{
            school: d.school,
            degree: d.degree ?? "",
            field: d.field ?? "",
            location: d.location ?? "",
            start: d.start ?? "",
            end: d.end ?? "",
            honors: d.honors ?? "",
          }}
          onSave={save}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className={`flex grow ${large ? "flex-row" : "flex-col"}`}>
          <div className="flex min-w-0 flex-1 flex-col gap-[22px] px-4 py-5 md:px-8">
            {removing && !small && <ReasonField picks={REMOVE_REASONS} onDone={({ reason }) => remove(reason)} />}
            {!large && details}
            <Notes id={entry.id} />
          </div>
          {large && <aside className="w-60 shrink-0 border-l px-6 py-5">{details}</aside>}
        </div>
      )}
    </div>
  );
}

function Notes({ id }: { id: Id<"items"> }) {
  const subject = { kind: "item" as const, id };
  const notes = useQuery(api.notes.list, { subject });
  const add = useMutation(api.notes.add);
  const change = useMutation(api.notes.edit);
  const remove = useMutation(api.notes.remove);
  return (
    <section className="flex flex-col gap-3">
      <Text size="label">Notes</Text>
      <NoteBlock
        notes={notes ?? []}
        onAdd={(text) => void add({ subject, text }).catch((e: unknown) => failed(e, "Couldn’t save the note."))}
        onEdit={(noteId, text) => void change({ id: noteId as Id<"notes">, text }).catch((e: unknown) => failed(e, "Couldn’t save the note."))}
        onDelete={(noteId) => void remove({ id: noteId as Id<"notes"> }).catch((e: unknown) => failed(e, "Couldn’t delete the note."))}
      />
    </section>
  );
}
