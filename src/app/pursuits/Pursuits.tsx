"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { REMINDER_RULES, remindersOf, type ReminderRule } from "../../../convex/pursuitSteps";
import { BulkBar } from "@/components/BulkBar";
import { Button, buttonLook } from "@/components/Button";
import type { Command } from "@/components/CommandPalette";
import { Dialog } from "@/components/Dialog";
import { FilterOptions } from "@/components/FilterBar";
import { Menu, type MenuEntry } from "@/components/Menu";
import { PaneHeader, PaneLayout, type ThirdPane, useScreenSize } from "@/components/Panes";
import { ReasonField } from "@/components/ReasonField";
import { toast } from "@/components/Toast";
import { selectEntries, useSelection } from "@/components/useSelection";
import { useWindowKey } from "@/components/useWindowKey";
import { useBar, useCommands } from "../shell/ShellContext";
import { useTour } from "../shell/useTour";
import { useNow } from "../clock";
import { PURSUITS_TOUR } from "../tours/pursuits";
import { Ask } from "./Ask";
import { ByDirection } from "./ByDirection";
import { Item } from "./Item";
import { PostingDialog } from "./PostingDialog";
import { MissingItem } from "./PursuitLink";
import { roleFilters, toFilters, useRoleForm } from "./filters";
import { Message } from "./People";
import { AgainstFold, Empty, More, OtherFold, PursuitRows, PursuitsList, type RoleGroup, RoleRows, StaleBanner, type Tab, VisibilityReceipt } from "./PursuitsList";
import { ResumePane, ResumePaneTag } from "./Resume";
import { type Third, ThirdContext } from "./third";
import { pursuitsHref } from "./url";
import { INTERESTED_ALL, NOT_FOR_ME_ALL, NOT_FOR_ME_ALL_NOTE } from "./words";
import { ROLE_REASONS } from "./RoleItem";
import { aboutUsd } from "../costs";

// Pursuits: roles and the pursuits of them, as a list and the one open beside it (?role=, with ?direction= the
// direction it's shown for; ?pursuit= for a pursuit with no open role), a third pane beside that when the work needs
// it, and, with none open, how the pursuits went by direction. The tab is ?status= (Pursuing when any are under way,
// else All roles); ?company= starts All roles filtered to one company; ?sort=posted lists All roles and Interested newest
// posted first (Sort by, on the list's menu; a chip in the filter bar clears it). J and K move through the list, Esc closes what's
// open. On a phone the list comes first and an item opens full screen with a way back.

const PAGE = 25;
// The views the screen had before tabs: their addresses still land on the matching tab.
const VIEWS: Record<string, Tab> = { roles: "all", shortlist: "interested", pursuing: "pursuing", closed: "closed" };
const TABS: Tab[] = ["all", "interested", "pursuing", "closed"];
const TAB_LABELS: Record<Tab, string> = { all: "All roles", interested: "Interested", pursuing: "Pursuing", closed: "Closed" };
const REMINDER_WORDS: Record<ReminderRule, string> = { followUp: "Follow up when it goes quiet", prepare: "Prepare before an interview", stale: "Check on a stalled pursuit" };
const REMINDER_DETAIL: Record<ReminderRule, string> = {
  followUp: "A reminder after 7 days without a reply; for outreach, then the next contact.",
  prepare: "A reminder the day before.",
  stale: "After 3 weeks with no change, asks whether it’s still on.",
};
const SORT_WORDS = {
  sortBy: { detail: "The order of All roles and Interested. Change it back any time.", note: "Free" },
  best: { hint: "Preferences, then fit", detail: "Roles with a known preference gap come after the rest. Within each group, highest work fit first, then newest. Firm conflicts are listed separately.", note: "Free" },
  posted: {
    hint: "Newest first",
    detail: "The most recently posted roles first, across every role that passes your filters; roles that don’t say when they were posted go last. Changes only the order, nothing is ranked again; Best fit or the chip’s × puts it back.",
    note: "Free",
  },
};
const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });
const busyElsewhere = (e: KeyboardEvent) =>
  !!(e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true'], [role=menu], [role=listbox], [role=dialog], [role=alertdialog]"));

export function Pursuits() {
  const params = useSearchParams();
  const router = useRouter();
  const small = useScreenSize() === "small";
  const data = useQuery(api.pursuits.list);
  const now = useNow(true);
  // A link to a pursuit follows it when a posting is attached or corrected.
  const requestedRole = params.get("role");
  const requestedPursuit = params.get("pursuit");
  const found = useQuery(api.roles.find, requestedRole !== null ? { id: requestedRole } : "skip");
  const pursuit = useQuery(api.pursuits.find, requestedRole === null && requestedPursuit !== null ? { id: requestedPursuit } : "skip");
  const postingId = requestedRole !== null ? found : pursuit?.postingId ?? undefined;
  const role = requestedRole ?? pursuit?.postingId ?? requestedPursuit;
  const askedCompany = params.get("company");
  const askedDir = params.get("dir");
  const [localPicked, setLocalPicked] = useState<Id<"items"> | undefined>();
  const [syncedDirKey, setSyncedDirKey] = useState<string | null | undefined>(undefined);
  const overview = useQuery(api.roles.overview, localPicked ? { directionId: localPicked } : {});
  const validUrlDir = askedDir && overview?.directions.some((d) => d.id === askedDir) ? (askedDir as Id<"items">) : undefined;
  if (overview !== undefined && askedDir !== syncedDirKey) {
    setSyncedDirKey(askedDir);
    setLocalPicked(validUrlDir);
  }
  const picked = localPicked;
  const setPicked = useCallback(
    (id: Id<"items"> | undefined) => {
      setLocalPicked(id);
      router.replace(pursuitsHref(params, { dir: id ?? null }), { scroll: false });
    },
    [router, params],
  );
  const company = askedCompany && overview?.companies.some((c) => c.id === askedCompany) ? (askedCompany as Id<"companies">) : null;
  const { form, setForm, filters, start } = useRoleForm(company);
  const [third, setThird] = useState<{ role: string | null; pane: Third } | null>(null);
  const [byDirection, setByDirection] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirmRank, setConfirmRank] = useState(false);
  const [againstOpen, setAgainstOpen] = useState(false);
  const againstRef = useRef<HTMLDivElement>(null);
  const reviewSetAside = () => {
    setAgainstOpen(true);
    window.requestAnimationFrame(() => againstRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const sel = useSelection();
  const [want, setWant] = useState(PAGE);
  const rate = useMutation(api.roles.rate);
  const rankAgain = useMutation(api.roles.rankAgain);
  const dismissStale = useMutation(api.roles.dismissStale);
  const checkAll = useMutation(api.roles.start);
  const setStretch = useMutation(api.roles.setStretch);
  const setAutoAdapt = useMutation(api.discovery.setAutoAdapt);
  const setRule = useMutation(api.pursuits.setReminderRule);
  const costs = useQuery(api.estimates.costs, {});

  const rows = useMemo(
    () =>
      (data?.pursuits ?? [])
        .map((p) => ({ p, due: remindersOf(p, now, data!.rules)[0] }))
        // Those with a reminder due first, then by last activity.
        .sort((a, b) => Number(!!b.due) - Number(!!a.due)),
    [data, now],
  );
  const underWay = rows.filter(({ p }) => p.status !== "closed");
  const closed = rows.filter(({ p }) => p.status === "closed");
  const asked = params.get("status") ?? VIEWS[params.get("view") ?? ""] ?? (askedCompany ? "all" : null);
  const explicit = TABS.find((t) => t === asked);
  const tab: Tab = explicit ?? (underWay.length ? "pursuing" : "all");
  const isRoles = tab === "all" || tab === "interested";
  const ready = !!overview?.directions.length && overview.ranked;
  // An explicit role tab can fetch its first page alongside the overview. The default depends on pursuits.list,
  // and ?company= waits for overview so an invalid URL company id never reaches strict v.id("companies") queries.
  const loadRoles = isRoles && !!(explicit || data) && (!askedCompany || !!overview) && (!overview || ready);
  const places = useQuery(api.roles.places, loadRoles ? {} : "skip") ?? [];
  const scope = picked ? { directionId: picked } : {};
  const listFilters = tab === "interested" ? { ...filters, rating: "interested" as const } : filters;
  const byPosted = params.get("sort") === "posted";
  const roles = usePaginatedQuery(api.roles.list, loadRoles ? { ...scope, filters: listFilters, ...(byPosted ? { sort: "posted" as const } : {}) } : "skip", { initialNumItems: PAGE });
  const total = useQuery(api.roles.count, ready ? { ...scope, filters: {} } : "skip");
  const filtered = tab === "all" && Object.keys(filters).length > 0;
  const matches = useQuery(api.roles.count, filtered && ready ? { ...scope, filters } : "skip");
  const count = filtered ? matches : total;

  // Group places only when their advice agrees; Interested leaves out roles already started.
  const groups = useMemo(() => {
    const out = new Map<string, RoleGroup>();
    for (const r of roles.results) {
      if (tab === "interested" && r.pursuit) continue;
      const { preferences, unknowns, conflicts } = r.decision;
      const evidence = preferences.length || unknowns.length || conflicts.length ? JSON.stringify(r.decision) : "";
      const key = `${r.company.id}|${r.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${r.direction?.id}|${r.level}|${evidence}`;
      const group = out.get(key);
      if (group) group.push(r);
      else out.set(key, [r]);
    }
    return [...out.values()];
  }, [roles.results, tab]);
  // A page filtered by place can come back short: keep reading until a page's worth shows.
  useEffect(() => {
    if (roles.status === "CanLoadMore" && groups.length < want) roles.loadMore(PAGE);
  }, [roles, groups.length, want]);

  const shownPursuits = (tab === "pursuing" ? underWay : closed).filter(({ p }) => !picked || p.directionId === picked);
  // What J and K move through: the rows as shown.
  const entries = isRoles ? groups.map((g) => ({ postingId: g[0].id as string, directionId: g[0].direction?.id ?? null })) : shownPursuits.map(({ p }) => ({ postingId: (p.postingId ?? p.id) as string, directionId: p.directionId }));
  const at = entries.findIndex((e) => e.postingId === role);

  const go = useCallback((change: Parameters<typeof pursuitsHref>[1]) => router.push(pursuitsHref(params, change), { scroll: false }), [router, params]);
  const open = useCallback((key: string, directionId: string | null) => {
    setByDirection(false);
    // A pursuit with no open role opens by its own id.
    if (data?.pursuits.some((p) => p.id === key && !p.postingId)) go({ pursuit: key, role: null, direction: null });
    else go({ role: key, pursuit: null, direction: directionId });
  }, [go, data]);
  const close = useCallback(() => go({ role: null, pursuit: null, direction: null }), [go]);
  const move = useCallback(
    (by: number) => {
      if (!entries.length) return;
      const next = entries[Math.min(entries.length - 1, Math.max(0, (at < 0 ? -1 : at) + by))];
      if (next) open(next.postingId, next.directionId);
    },
    [entries, at, open],
  );
  const pane = third && third.role === role && (postingId || pursuit) ? third.pane : null;
  const openThird = useCallback((t: Third | null) => setThird(t ? { role, pane: t } : null), [role]);

  const setSort = useCallback((posted: boolean) => router.replace(pursuitsHref(params, { sort: posted ? "posted" : null }), { scroll: false }), [router, params]);
  const setTab = useCallback((t: Tab) => {
    sel.done();
    router.replace(pursuitsHref(params, { status: t }), { scroll: false });
  }, [router, params, sel]);

  const busy = overview?.pass?.status === "queued" || overview?.pass?.status === "running";
  const apolloBoards = overview?.coverage.filter((c) => c.board?.provider === "apollo").length ?? 0;
  const rankCost = costs?.rankPerRole != null && total ? aboutUsd(costs.rankPerRole * total.count) : null;
  const startRank = () => {
    setConfirmRank(false);
    void rankAgain(scope).then(() => toast({ message: "Ranking your roles again", icon: "running" }), (e: unknown) => failed(e, "Couldn’t start."));
  };
  const rank = () => setConfirmRank(true);
  const rankWords = { detail: "Ranks every open role for what your directions say now. Existing scores stay visible while each role updates.", note: rankCost ?? "Uses your AI budget" };
  const showBy = () => {
    if (small) setByDirection(true);
    else close();
  };
  const tour = useTour(PURSUITS_TOUR, !!data && !!overview);
  const menu: MenuEntry[] = [
    { label: "Add a role", icon: "add", detail: "Choose a company and paste a posting or link to start a pursuit.", note: "Free · review before saving", onSelect: () => setAdding(true) },
    { label: "By direction", icon: "directions", detail: "Shows how your pursuits went for each direction, and where roles come from.", note: "Free", onSelect: showBy },
    ...(isRoles ? selectEntries(sel, groups.filter((g) => !g[0].pursuit).map((g) => g[0].id), "roles") : []),
    "separator",
    { label: "Rank again", icon: "tryAgain", hint: rankCost ?? undefined, ...rankWords, onSelect: rank, ...(busy ? { disabled: true, reason: "Ranking now" } : !overview?.directions.length ? { disabled: true, reason: "No directions yet" } : {}) },
    {
      label: "Check roles again",
      icon: "search",
      hint: apolloBoards ? `${apolloBoards} Apollo ${apolloBoards === 1 ? "credit" : "credits"} + AI` : "Uses AI budget",
      detail: `Reads the job boards of the companies you watch again, and scores any new or queued roles.${overview?.fitRefresh ? " A company whose roles matching your titles opened or closed has its fit checked again." : ""}`,
      note: `${apolloBoards ? `About ${apolloBoards} Apollo ${apolloBoards === 1 ? "credit" : "credits"} for board reads` : "Board reads are free"} · Scoring new or queued roles uses your AI budget${overview?.fitRefresh ? " · Company fit if refreshed: under $0.01" : ""}`,
      onSelect: () => void checkAll({}).then(() => toast({ message: "Checking roles again", icon: "running" }), (e: unknown) => failed(e, "Couldn’t start.")),
      ...(busy ? { disabled: true, reason: "Checking now" } : !overview?.coverage.length ? { disabled: true, reason: "No companies watched" } : {}),
    },
    "separator",
    {
      label: "Auto-update scores when directions change",
      checked: overview?.autoAdapt ?? true,
      detail: "When you edit a direction (up to 500 stale roles) or reword a limit, CareerBot quietly refreshes affected scores and rules in the background while keeping your list live. Larger updates still ask first.",
      note: "Uses your AI budget when triggered · Undo with U",
      onSelect: () => {
        const on = !(overview?.autoAdapt ?? true);
        void setAutoAdapt({ on })
          .then(() => toast({ message: on ? "Auto-updating scores when directions change" : "Not auto-updating scores when directions change", action: { label: "Undo", key: "U", run: () => void setAutoAdapt({ on: !on }) } }))
          .catch((e: unknown) => failed(e, "Couldn’t save that."));
      },
    },
    {
      label: "Count how big a stretch a role is",
      checked: overview?.stretch ?? true,
      detail: "Scores take points off for each gap between a role and your record: more years asked, a post above yours, a core requirement your record lacks. Levels never change.",
      note: "Free · roles judged from now on; Rank again judges the rest · Undo with U",
      onSelect: () => {
        const on = !(overview?.stretch ?? true);
        void setStretch({ on })
          .then(() => toast({ message: on ? "Counting how big a stretch a role is" : "Not counting how big a stretch a role is", action: { label: "Undo", key: "U", run: () => void setStretch({ on: !on }) } }))
          .catch((e: unknown) => failed(e, "Couldn’t save that."));
      },
    },
    {
      label: "Reminders",
      icon: "reminder",
      items: REMINDER_RULES.map((r) => {
        const on = !(data?.rules[r] ?? true);
        return {
          label: REMINDER_WORDS[r],
          checked: !on,
          detail: REMINDER_DETAIL[r],
          note: "Free · Undo with U",
          onSelect: () =>
            void setRule({ rule: r, on })
              .then(() => toast({ message: `${REMINDER_WORDS[r]}: ${on ? "on" : "off"}`, action: { label: "Undo", key: "U", run: () => void setRule({ rule: r, on: !on }) } }))
              .catch((e: unknown) => failed(e, "Couldn’t save that.")),
        };
      }),
    },
    "separator",
    tour.menu,
  ];

  const commands = useMemo(
    (): Command[] => [
      ...TABS.map((t): Command => ({ id: `pursuits-${t}`, group: "Pursuits", label: TAB_LABELS[t], icon: "pursuits", onSelect: () => setTab(t) })),
      { id: "pursuits-by-direction", group: "Pursuits", label: "By direction", icon: "directions", onSelect: showBy },
      { id: "pursuits-add-role", group: "Pursuits", label: "Add a role", icon: "add", onSelect: () => setAdding(true) },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setTab, small, close],
  );
  useCommands(commands);

  // Several roles checked: Interested or Not for me for all of them, at once with Undo; Not for me with a note (in the
  // bulk bar's ⋯) asks why first, and the reason goes with each.
  const [bulkWhy, setBulkWhy] = useState(false);
  const bulk = (value: "interested" | "no", reason?: string) => {
    const chosen = groups.flatMap((g) => g).filter((r) => sel.checked.has(r.id));
    setBulkWhy(false);
    sel.done();
    void Promise.all(chosen.map((r) => rate({ id: r.id, value, ...(value === "no" && reason ? { reason } : {}) }))).then(
      () =>
        toast({
          message: `${value === "no" ? "Not for me" : "Interested"}: ${chosen.length} ${chosen.length === 1 ? "role" : "roles"}`,
          icon: value === "no" ? "reject" : "approve",
          action: {
            label: "Undo",
            key: "U",
            // The toast consumes both the button and U on first use. Each role is a separate write.
            run: async () => {
              const results = await Promise.allSettled(chosen.map((r) => rate({ id: r.id, value: r.rating, reason: r.ratingReason ?? undefined })));
              const missed = results.filter((r) => r.status === "rejected").length;
              if (missed) toast({ message: `Couldn’t undo the rating for ${missed === 1 ? "1 role" : `${missed} roles`}.`, icon: "failed" });
            },
          },
        }),
      (e: unknown) => failed(e, "Couldn’t save that."),
    );
  };
  if (!sel.on && bulkWhy) setBulkWhy(false);
  const none = sel.checked.size ? undefined : "None selected";
  const bulkMore: MenuEntry[] = [{ label: "Not for me with a note", icon: "reject", ...NOT_FOR_ME_ALL_NOTE, onSelect: () => setBulkWhy(true) }];
  useBar(
    small && sel.on && role === null
      ? bulkWhy
        ? { kind: "reason", decision: `Not for me: ${sel.checked.size} ${sel.checked.size === 1 ? "role" : "roles"}`, picks: ROLE_REASONS.slice(0, 4), onDone: ({ reason }) => bulk("no", reason) }
        : {
            kind: "bulk",
            count: sel.checked.size,
            onDone: sel.done,
            actions: (
              <>
                <Button size="lg" className="flex-1" {...NOT_FOR_ME_ALL} reason={none} onClick={() => bulk("no")}>
                  Not for me
                </Button>
                <Button size="lg" variant="primary" className="flex-1" {...INTERESTED_ALL} reason={none} onClick={() => bulk("interested")}>
                  Interested
                </Button>
                {sel.checked.size > 0 && <Menu label="More for the checked ones" items={bulkMore} trigger={<Button size="lg" iconOnly icon="more" aria-label="More for the checked ones" />} />}
              </>
            ),
          }
      : null,
  );
  useWindowKey((e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || busyElsewhere(e)) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === "j" || key === "k") {
      if (e.target instanceof Element && e.target.closest("[role=list]")) return;
      e.preventDefault();
      move(key === "j" ? 1 : -1);
    } else if (key === "Escape") {
      if (pane) setThird(null);
      else if (sel.on) sel.done();
      else if (role !== null) close();
      else if (byDirection) setByDirection(false);
      else return;
      e.preventDefault();
    } else if (sel.checked.size && !bulkWhy && !e.repeat && (key === "i" || key === "r")) {
      e.preventDefault();
      bulk(key === "i" ? "interested" : "no");
    }
  });

  if (!data || !overview) return null;

  const filterItems = [
    ...(overview.directions.length
      ? [
          {
            id: "direction",
            label: "Direction",
            value: overview.directions.find((d) => d.id === picked)?.name ?? "All",
            removable: !!picked,
            onClear: () => setPicked(undefined),
            editor: (
              <FilterOptions
                label="Direction"
                multiple={false}
                selected={[picked ?? "all"]}
                onChange={([v]) => setPicked(v === "all" ? undefined : (v as Id<"items">))}
                options={[{ value: "all", label: "All directions" }, ...overview.directions.map((d) => ({ value: d.id as string, label: d.name }))]}
              />
            ),
          },
        ]
      : []),
    ...(isRoles && ready ? roleFilters({ form, setForm, start, overview, places, rating: tab === "all" }) : []),
  ];
  const sortControl = isRoles
    ? {
        value: byPosted ? "posted" : "best",
        label: byPosted ? "Newest posted" : "Best fit",
        options: [
          { value: "best", label: "Best fit", hint: SORT_WORDS.best.hint },
          { value: "posted", label: "Newest posted", hint: SORT_WORDS.posted.hint },
        ],
        onChange: (v: string) => setSort(v === "posted"),
      }
    : undefined;
  const onCheck = isRoles ? (id: string, on: boolean) => sel.check([id], on) : null;

  const folds = tab === "all" && (overview.against.count > 0 || overview.sortedOut.count > 0) && (
    <>
      {overview.against.count > 0 && (
        <AgainstFold
          key={`against:${picked ?? ""}`}
          scope={scope}
          count={overview.against}
          selected={role}
          onOpen={open}
          open={againstOpen}
          onOpenChange={setAgainstOpen}
          foldRef={againstRef}
        />
      )}
      {overview.sortedOut.count > 0 && <OtherFold key={`other:${picked ?? ""}`} scope={scope} count={overview.sortedOut} selected={role} onOpen={open} />}
    </>
  );
  let body;
  if (!isRoles) {
    body = (
      <PursuitRows
        rows={shownPursuits}
        selected={role}
        onOpen={open}
        empty={tab === "pursuing" ? <Empty title="Nothing under way">Open a role and press Start to begin a pursuit.</Empty> : <Empty title="None closed">Pursuits you close show here.</Empty>}
      />
    );
  } else if (!overview.directions.length) {
    body = (
      <Empty icon="directions" title="No directions yet" action={<Link href="/goals" className={buttonLook()}>Open Goals</Link>}>
        Approve a direction in Goals to rank roles for it.
      </Empty>
    );
  } else if (!overview.ranked) {
    body = (
      <Empty icon="roles" title="No roles ranked yet" action={overview.coverage.some((c) => c.read > 0) && !busy ? <Button {...rankWords} onClick={rank}>Rank roles</Button> : undefined}>
        {picked ? "No roles are ranked for this direction yet." : "Roles are ranked once their companies’ boards are read."}
      </Empty>
    );
  } else if (!groups.length && roles.status === "Exhausted") {
    // Even if every role conflicts, keep those roles available for inspection.
    const { postedWithinDays: posted, ...others } = filters;
    const onlyPosted = posted && JSON.stringify(others) === JSON.stringify(toFilters(start));
    body =
      tab === "interested" ? (
        <Empty title="No matching roles marked Interested">Check your filters or look under Set aside by your limits in All roles.</Empty>
      ) : onlyPosted ? (
        <Empty title={`No roles posted in the last ${posted.value === 1 ? "day" : `${posted.value} days`}`}>Choose more days under Posted within, or clear it.</Empty>
      ) : (
        <Empty title="No roles match">{folds && !Object.keys(filters).length ? "Open a group below to inspect roles outside your search." : "Change or clear the filters."}</Empty>
      );
    if (folds) body = <>{body}<ul className="flex flex-col p-2">{folds}</ul></>;
  } else {
    body = (
      <RoleRows
        groups={groups}
        selected={role}
        onOpen={open}
        checked={sel.checked}
        onCheck={onCheck}
        selecting={sel.on}
        byPosted={byPosted}
        more={<More status={roles.status === "CanLoadMore" && groups.length < want ? "LoadingMore" : roles.status} onMore={() => setWant(want + PAGE)} />}
      >
        {folds}
      </RoleRows>
    );
  }
  const directionName = overview.directions.find((d) => d.id === picked)?.name;
  const list = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PursuitsList
        small={small}
        tab={tab}
        onTab={setTab}
        counts={{ all: total?.count, pursuing: underWay.length, closed: closed.length }}
        filters={filterItems}
        sort={sortControl}
        matches={
          tab === "all" && count && total
            ? {
                shown: count.count,
                total: total.count,
                shownMore: count.more,
                totalMore: total.more,
                ...(form.rating === "no" ? { label: "not for me" } : {}),
              }
            : undefined
        }
        onClearAll={
          isRoles && (!!picked || JSON.stringify(toFilters(form)) !== JSON.stringify(toFilters(start)))
            ? () => {
                setForm(start);
                setPicked(undefined);
              }
            : undefined
        }
        menu={menu}
        banner={(() => {
          const receipt =
            tab === "all" && overview.ranked && overview.shown && overview.rankedLower ? (
              <VisibilityReceipt
                shown={overview.shown}
                rankedLower={overview.rankedLower}
                against={overview.against}
                workCountries={overview.workCountries ?? []}
                onReview={reviewSetAside}
              />
            ) : null;
          const staleDirs = overview.staleDirections ?? [];
          if (!isRoles || !staleDirs.length) return receipt;
          const staleCount = staleDirs.reduce((sum, d) => sum + d.count, 0);
          const staleMore = staleDirs.some((d) => d.more);
          const staleIds = staleDirs.map((d) => d.id);
          const staleCost = costs?.rankPerRole != null ? aboutUsd(costs.rankPerRole * staleCount) : null;
          const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
          const who =
            staleDirs.length === 1
              ? `${staleDirs[0].name} changed ${dayFmt.format(staleDirs[0].changedAt)}`
              : staleDirs.length === 2
                ? `${staleDirs[0].name} and ${staleDirs[1].name} changed`
                : `${staleDirs.length} directions changed`;
          const countWord = `${staleCount.toLocaleString("en-US")}${staleMore ? "+" : ""} ${staleCount === 1 ? "role" : "roles"}`;
          const text = `${who} — ${countWord} ${staleCount === 1 ? "has" : "have"} older scores${staleCost ? ` (${staleCost} to update only those)` : ""}.`;
          const updateStale = () =>
            void rankAgain({ directionIds: staleIds, staleOnly: true }).then(
              () => toast({ message: `Updating ${countWord}`, icon: "running" }),
              (e: unknown) => failed(e, "Couldn’t start."),
            );
          const dismiss = () =>
            void dismissStale({ directionIds: staleIds }).then(
              () => toast({ message: "Notice dismissed", icon: "done" }),
              (e: unknown) => failed(e, "Couldn’t dismiss that."),
            );
          return (
            <>
              {receipt}
              <StaleBanner
                text={text}
                action={
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      loading={busy}
                      loadingLabel="Updating"
                      detail="Updates only the roles scored before this direction changed. Existing scores stay visible while they refresh."
                      note={staleCost ?? "Uses your AI budget"}
                      onClick={updateStale}
                    >
                      Update {staleCount.toLocaleString("en-US")}
                      {staleMore ? "+" : ""}
                    </Button>
                    <Button size="sm" variant="ghost" iconOnly icon="close" aria-label="Dismiss notice" detail="Hides this notice until the direction changes again." note="Free" onClick={dismiss} />
                  </span>
                }
              />
            </>
          );
        })()}
      >
        {body}
      </PursuitsList>
      {!small && sel.on && (
        <div className="absolute inset-x-2 bottom-2 flex flex-col gap-2">
          {bulkWhy && <ReasonField decision={`Not for me: ${sel.checked.size} ${sel.checked.size === 1 ? "role" : "roles"}`} picks={ROLE_REASONS} onDone={({ reason }) => bulk("no", reason)} />}
          <BulkBar
            count={sel.checked.size}
            onDone={sel.done}
            actions={[
              { label: "Interested", keys: "I", ...INTERESTED_ALL, onSelect: () => bulk("interested"), primary: true },
              { label: "Not for me", keys: "R", ...NOT_FOR_ME_ALL, onSelect: () => bulk("no") },
            ]}
            more={bulkMore}
          />
        </div>
      )}
    </div>
  );

  // Only after the address resolves. The live workspace list already includes every started role, including
  // closed ones, so its pursuit and posting details can load in parallel, even immediately after Start.
  const pursuitId = (postingId ? data.pursuits.find((p) => p.postingId === postingId)?.id : undefined) ?? pursuit?.id;
  const back = { label: TAB_LABELS[tab], onBack: close };
  const item = postingId === null || pursuit === null ? (
    <MissingItem kind={postingId === null ? "Role" : "Pursuit"} onBack={close} />
  ) : role !== null ? (
    <Item key={role} postingId={postingId} pursuitId={pursuitId} direction={params.get("direction")} small={small} nav={{ at: at + 1, of: entries.length, onMove: move, back, selecting: sel.on }} />
  ) : small && byDirection ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHeader back={{ label: TAB_LABELS[tab], onBack: () => setByDirection(false) }} />
      <ByDirection menu={menu} />
    </div>
  ) : undefined;

  const thirdPane: ThirdPane | undefined =
    pane
      ? {
          title: pane.kind === "resume" ? "Tailored resume" : pane.kind === "ask" ? "Ask about this role" : `Outreach message to ${pane.name.split(" ")[0]}`,
          actions: pane.kind === "resume" && postingId ? <ThirdTag pursuitId={pursuitId} /> : undefined,
          open: true,
          onOpenChange: (o) => !o && setThird(null),
          children: <ThirdBody postingId={postingId ?? null} pursuitId={pursuitId} pane={pane} />,
        }
      : undefined;

  return (
    <ThirdContext.Provider value={{ third: pane, open: role ? openThird : null }}>
      <div className="flex h-full min-h-0 flex-col">
        <PaneLayout list={list} item={item} empty={<ByDirection menu={menu} />} third={thirdPane} />
        {adding && <PostingDialog small={small} close={() => setAdding(false)} />}
        <Dialog
          open={confirmRank}
          onOpenChange={setConfirmRank}
          title={directionName ? `Rank roles for ${directionName} again?` : "Rank all roles again?"}
          footer={
            <>
              <Button variant="secondary" data-autofocus onClick={() => setConfirmRank(false)}>
                Cancel
              </Button>
              <Button variant="primary" {...rankWords} onClick={startRank}>
                Rank again
              </Button>
            </>
          }
        >
          <p className="text-body-md leading-body-md text-text">
            {directionName
              ? `This re-ranks open roles in your work area against ${directionName}.`
              : `This re-ranks open roles in your work area across all ${overview?.directions.length ?? 0} approved directions.`}
            {total ? ` About ${total.count.toLocaleString("en-US")}${total.more ? "+" : ""} roles currently listed.` : ""}
          </p>
          <p className="text-body-sm leading-body-sm text-muted">
            {rankCost ? `Estimated cost: ${rankCost} from your AI budget.` : "Uses your AI budget."} Your current scores stay visible while each role updates.
          </p>
        </Dialog>
      </div>
    </ThirdContext.Provider>
  );
}

// What the third pane shows for the item open: a role or its pursuit (postingId), or a pursuit with no open role
// (pursuitId), which has Ask and messages but no tailored resume.
function ThirdBody({ postingId, pursuitId, pane }: { postingId: Id<"postings"> | null; pursuitId?: Id<"pursuits">; pane: Third }) {
  const role = useQuery(api.roles.get, pane.kind === "resume" && postingId ? { id: postingId } : "skip");
  const p = useQuery(api.pursuits.get, pane.kind !== "message" && pursuitId ? { id: pursuitId } : "skip");
  if (pane.kind === "resume") return role && (!pursuitId || p) ? <ResumePane postingId={role.id} company={role.company.name} title={role.title} p={p ?? null} /> : null;
  if (!pursuitId) return null;
  if (pane.kind === "ask") return p ? <Ask key={p.id} pursuitId={p.id} saved={p.savedPosting} /> : null;
  return <Message pursuitId={pursuitId} contactId={pane.contactId} />;
}

function ThirdTag({ pursuitId }: { pursuitId?: Id<"pursuits"> }) {
  const p = useQuery(api.pursuits.get, pursuitId ? { id: pursuitId } : "skip");
  return <ResumePaneTag p={p ?? null} />;
}
