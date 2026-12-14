"use client";

import { useQuery } from "convex/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo } from "react";
import { api } from "../../../convex/_generated/api";
import { REMINDER_RULES } from "../../../convex/pursuitSteps";
import { List, ListGroup, ListRow } from "@/components/ListRow";
import { PaneHeader, PaneLayout, useScreenSize } from "@/components/Panes";
import { useDemo } from "../demo/demo";
import { modelName, useRecommended } from "../ModelChoice";
import { useCommands } from "../shell/ShellContext";
import { Account } from "./Account";
import { Ai } from "./Ai";
import { Compare } from "./Compare";
import { Budgets, usd } from "./Budgets";
import { Connections } from "./Connections";
import { FINDING_LABEL } from "./finding";
import { movedTo } from "./moved";
import { LogPane, SpendingPane } from "./operator/Monitoring";
import { usePlans } from "./operator/reports";
import { PeoplePane } from "./operator/People";
import { PlansPane } from "./operator/Plans";
import { PlatformPane, SignupsPane } from "./operator/Platform";
import { RolesSettings } from "./RolesSettings";
import { Updates, updatesLine } from "./Updates";
import { YourData } from "./YourData";

// Settings: a list of sections, each with its current state under its name, and the chosen one open beside it
// (?section=). On a phone the list comes first and a section opens full screen, with Back to the list. Updates shows
// only to a self-hosted copy's owner. careerbot.dev's operators also get CareerBot's own sections, in a group of their
// own: People, Plans (?plan= opens one), Sign-ups, Platform, Spending and Log. Settings is reached only from the sidebar.

const SECTIONS = [
  { key: "account", title: "Account" },
  { key: "ai", title: "AI" },
  { key: "budgets", title: "Budgets and spending" },
  { key: "roles", title: "Roles and reminders" },
  { key: "connections", title: "Connections" },
  { key: "updates", title: "Updates" },
  { key: "yourdata", title: "Your data" },
] as const;
const OPERATOR = [
  { key: "people", title: "People" },
  { key: "plans", title: "Plans" },
  { key: "signups", title: "Sign-ups" },
  { key: "platform", title: "Platform" },
  { key: "spending", title: "Spending" },
  { key: "log", title: "Log" },
] as const;
type Section = (typeof SECTIONS)[number]["key"] | (typeof OPERATOR)[number]["key"];

const listWords = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

// selfHosted: a self-hosted copy's Account (mode.ts); stories set it.
export function Settings({ signOut, selfHosted }: { signOut: () => void; selfHosted?: boolean }) {
  const size = useScreenSize();
  const small = size === "small";
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const asked = params.get("section");
  // An old section's address (Keys, Google Drive, Companies, Reminders, Contact and GitHub) goes to where it lives now.
  const moved = movedTo(params);
  useEffect(() => {
    if (moved) router.replace(moved, { scroll: false });
  }, [moved, router]);
  const updates = useQuery(api.updates.status);
  const operator = useQuery(api.operators.isOperator) ?? false;
  const sections = useMemo(() => SECTIONS.filter((s) => s.key !== "updates" || !!updates), [updates]);
  const all = useMemo(() => [...sections, ...(operator ? OPERATOR : [])], [sections, operator]);
  const chosen: Section | null = all.some((s) => s.key === asked) ? (asked as Section) : small ? null : "account";
  const open = (key: Section | null) => router.push(key ? `${path}?section=${key}` : path, { scroll: false });
  // Compare models: a pane of AI (?section=ai&compare=1). Back goes to AI with Advanced open, where it's reached from.
  const comparing = chosen === "ai" && params.get("compare") === "1";
  const recommended = useRecommended();
  const lines = useLines(recommended.data?.models);
  const ops = useOperatorData(operator, chosen);

  useCommands(
    useMemo(
      () => [
        ...all.map((s) => ({ id: `settings-${s.key}`, group: "Settings", label: s.title, icon: "settings" as const, onSelect: () => router.push(`/settings?section=${s.key}`) })),
        { id: "settings-compare", group: "Settings", label: "Compare models", icon: "settings" as const, onSelect: () => router.push("/settings?section=ai&compare=1") },
      ],
      [router, all],
    ),
  );

  const list = (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHeader title="Settings" />
      <List label="Settings" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {sections.map((s) => (
          <ListRow key={s.key} title={s.title} line={lines[s.key] ?? " "} selected={!small && chosen === s.key} onOpen={() => open(s.key)} />
        ))}
        {operator && (
          <ListGroup label="CareerBot" meta="Operators only">
            {OPERATOR.map((s) => (
              <ListRow key={s.key} title={s.title} line={ops.lines[s.key] ?? " "} selected={!small && chosen === s.key} onOpen={() => open(s.key)} />
            ))}
          </ListGroup>
        )}
      </List>
    </div>
  );

  const panes: Record<Section, React.ReactNode> = {
    account: <Account size={size} signOut={signOut} selfHosted={selfHosted} />,
    ai: comparing ? <Compare size={size} recommended={recommended} /> : <Ai size={size} recommended={recommended} />,
    budgets: <Budgets size={size} />,
    roles: <RolesSettings size={size} />,
    connections: <Connections size={size} />,
    updates: <Updates size={size} />,
    yourdata: <YourData size={size} />,
    people: (
      <PeoplePane
        size={size}
        plans={ops.plans}
        openPerson={params.get("person")}
        initialTab={params.get("tab") === "waitlist" ? "waitlist" : undefined}
        onOpenPerson={(person) => router.push(person ? `${path}?section=people&person=${person}` : `${path}?section=people`, { scroll: false })}
      />
    ),
    plans: <PlansPane size={size} plans={ops.plans} open={params.get("plan")} onOpen={(plan) => router.push(plan ? `${path}?section=plans&plan=${plan}` : `${path}?section=plans`, { scroll: false })} />,
    signups: <SignupsPane size={size} settings={ops.platform} plans={ops.plans} />,
    platform: <PlatformPane size={size} settings={ops.platform} />,
    spending: <SpendingPane size={size} />,
    log: <LogPane size={size} />,
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PaneLayout
        list={list}
        item={chosen ? panes[chosen] : undefined}
        back={comparing ? { label: "AI", onBack: () => router.push(`${path}?section=ai&advanced=1`, { scroll: false }) } : { label: "Settings", onBack: () => open(null) }}
      />
    </div>
  );
}

// CareerBot's own sections' data and lines, read only for an operator.
function useOperatorData(operator: boolean, chosen: Section | null) {
  const plans = usePlans(operator && (chosen === "people" || chosen === "plans" || chosen === "signups"), operator && chosen === "plans");
  const platform = useQuery(api.platform.settings, operator ? {} : "skip");
  const lines: Partial<Record<Section, string>> = {
    people: "Accounts, invitations and waitlist",
    plans: "Prices and allowances",
    signups: platform && { invite: "Invite only", waitlist: "Waitlist", open: "Open" }[platform.signups],
    platform:
      platform &&
      [platform.ai ? "AI key set" : "No AI key", platform.email.canSend ? "email on" : "email off", platform.stripe ? (platform.stripe.live ? "Stripe live" : "Stripe in test mode") : "no Stripe"].join(" · "),
    spending: platform && `${usd(platform.spentUsd)}${platform.ai ? ` of ${usd(platform.ai.limitUsd)}` : ""} this month`,
    log: "Operator actions",
  };
  return { plans, platform, lines };
}

// Each section's current state, for the line under its name.
function useLines(recommended?: { id: string; name: string }[]): Partial<Record<Section, string>> {
  const me = useQuery(api.users.me);
  const main = useQuery(api.aiSettings.defaultChoice);
  const tasks = useQuery(api.aiSettings.list);
  const budgets = useQuery(api.budgets.status);
  const openrouter = useQuery(api.openrouterKey.status);
  const apollo = useQuery(api.apolloKey.status);
  const brave = useQuery(api.braveKey.status);
  const drive = useQuery(api.drive.status);
  const companySettings = useQuery(api.discovery.companySettings);
  const reminderRules = useQuery(api.pursuits.reminderRules);
  const updates = useQuery(api.updates.status);
  const demo = useDemo();

  const own = tasks?.filter((t) => t.own).length ?? 0;
  const keys = [openrouter?.set && "OpenRouter", apollo?.set && "Apollo", brave?.set && "Brave"].filter((k): k is string => !!k);
  const finding = useQuery(api.findCompanies.settings);
  const keysLine = demo ? "No keys in the demo" : keys.length ? (finding ? FINDING_LABEL[finding.finding] : listWords(keys)) : "No keys yet";
  const driveLine = drive?.connected && (drive.connected.broken ? "Drive needs connecting again" : "Drive connected");
  const remindersOn = reminderRules ? REMINDER_RULES.filter((r) => reminderRules[r]).length : null;
  const rolesLine =
    companySettings && remindersOn !== null
      ? [companySettings.autoAdapt ? "Auto-update on" : "Auto-update off", companySettings.stretch ? "stretch on" : "stretch off", `${remindersOn} of ${REMINDER_RULES.length} reminders`].join(" · ")
      : undefined;
  return {
    account: me?.username ?? me?.email ?? undefined,
    ai: main === undefined ? undefined : !main ? "No model chosen yet" : `${modelName(main.model, undefined, recommended)} ${own ? `· ${own} ${own === 1 ? "task" : "tasks"} with their own` : "for every task"}`,
    budgets: budgets && (budgets.aiMonthlyUsd > 0 ? `${usd(budgets.aiSpentUsd)} of ${usd(budgets.aiMonthlyUsd)} this month` : "No AI budget set"),
    roles: rolesLine,
    connections: (demo || (openrouter && apollo && brave)) && drive ? [keysLine, driveLine].filter(Boolean).join(" · ") : undefined,
    updates: updates ? updatesLine(updates) : undefined,
    yourdata: "Export, import, reset or delete everything",
  };
}
