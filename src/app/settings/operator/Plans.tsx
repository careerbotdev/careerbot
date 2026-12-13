"use client";

import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Doc } from "../../../../convex/_generated/dataModel";
import { AI_TASKS, type AiTask, DECISIONS_OK, type Reasoning } from "../../../../convex/aiTasks";
import { dollars, marginCents, topUpCents } from "../../../../convex/prices";
import { Button } from "@/components/Button";
import { Combobox } from "@/components/Combobox";
import { Field, Input } from "@/components/Field";
import { Menu } from "@/components/Menu";
import { NumberField } from "@/components/NumberField";
import type { ScreenSize } from "@/components/Panes";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Select } from "@/components/Select";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { modelName } from "../../ModelChoice";
import { modelOptions, REASONING_OPTIONS, type ReasoningOption, toReasoning, useModelCatalog } from "../../useModelCatalog";
import { usd } from "../Budgets";
import { GroupHead, Rows, SettingRow, SettingsPane } from "../ui";
import { failed, type PlanList, planWords } from "./People";

// Plans (Settings, an operator section): every plan with its price, AI and models, and how many people are on it;
// New plan and a plan open in the same pane (?plan=<id>, ?plan=new). A plan is made from the same few settings: its
// name and who sees it, its price (paid plans are sold through Stripe, which CareerBot keeps in step; the row says what
// the price leaves after its AI and Stripe's fee), the AI it includes each month and to get started, top-ups and their
// margin, whether people may or must use their own OpenRouter key, Apollo, and its models: any,
// chosen from a list, or set by the plan (its main model and any task's own, which people then can't change).

type Plan = PlanList[number];
type Draft = Pick<Doc<"plans">, "name" | "visibility" | "ai" | "apollo" | "models" | "price"> & { summary: string; features: string; topUps: string };

const blank = (): Draft => ({
  name: "",
  summary: "",
  features: "",
  topUps: "5, 10, 20",
  visibility: "private",
  ai: { monthlyUsd: 10, startUsd: 0, ownKey: "optional" },
  apollo: "ownKey",
  models: { choice: "listed", listed: ["deepseek/deepseek-v4.1-flash"], tasks: [] },
  price: null,
});

const draftOf = (p: Plan): Draft => ({
  name: p.name,
  summary: p.summary ?? "",
  features: (p.features ?? []).join("\n"),
  topUps: (p.ai.topUps ?? []).join(", "),
  visibility: p.visibility,
  ai: p.ai,
  apollo: p.apollo,
  models: p.models,
  price: p.price,
});

// Top-ups as typed, "5, 10, 20" (or "$5 $10").
const amountsOf = (typed: string) => typed.split(/[\s,$]+/).filter(Boolean).map(Number);

// What a plan's price leaves a person a month (or year), after the most AI it includes and Stripe's fee: the margin the
// price puts in. On their own keys there's no AI of CareerBot's to pay for.
function priceLeaves(d: Draft) {
  if (!d.price) return "";
  const months = d.price.interval === "year" ? 12 : 1;
  const ai = d.ai.ownKey === "required" ? 0 : d.ai.monthlyUsd * months;
  const left = marginCents(d.price.cents, ai);
  const per = d.price.interval === "year" ? "a year" : "a month";
  const first = d.ai.ownKey !== "required" && d.ai.startUsd > 0 ? `; ${dollars(left - Math.round(d.ai.startUsd * 100))} the first ${d.price.interval}, with the extra to get started` : "";
  const after = ai ? `up to ${dollars(Math.round(ai * 100))} of AI and Stripe’s fee` : "Stripe’s fee";
  return `Leaves ${dollars(left)} ${per} (${Math.round((left / d.price.cents) * 100)}%) after ${after}${first}. Paid through Stripe.`;
}

// What a top-up sells for with the margin, and what it leaves after its AI and Stripe's fee, for its first amount.
function topUpLeaves(usd: number, marginPct: number) {
  const cents = topUpCents(usd, marginPct);
  return `What a top-up costs over its AI. $${usd} of AI sells for ${dollars(cents)}, leaving ${dollars(marginCents(cents, usd))} after Stripe’s fee.`;
}

export function PlansPane({ size, plans, open, onOpen }: { size: ScreenSize; plans: PlanList | undefined; open: string | null; onOpen: (plan: string | null) => void }) {
  const reorder = useMutation(api.plans.reorder);
  if (open) {
    const plan = plans?.find((p) => p._id === open);
    if (open === "new" || plan) return <PlanEditor key={open} size={size} plan={plan ?? null} onDone={(id) => onOpen(id)} />;
  }
  const small = size === "small";
  const defaultName = plans?.find((p) => p.isDefault)?.name;
  const move = (index: number, delta: -1 | 1) => {
    if (!plans) return;
    const target = index + delta;
    if (target < 0 || target >= plans.length) return;
    const ids = plans.map((p) => p._id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void reorder({ ids }).then(() => toast({ message: "Plan order saved" }), (e: unknown) => failed(e, "Couldn’t reorder plans."));
  };
  return (
    <SettingsPane
      title="Plans"
      size={size}
      wide
      actions={
        <Button variant="primary" icon="add" size={small ? "lg" : "md"} detail="Makes a new plan." note="Free" onClick={() => onOpen("new")}>
          New plan
        </Button>
      }
    >
      <div className="flex flex-col gap-0.5">
        <Text size="md">What each person gets: AI included, which models, and the price. Public plans show on careerbot.dev’s pricing page.</Text>
        {defaultName && (
          <Text size="sm" muted>
            New invites and sign-ups get {defaultName}. Change it in Sign-ups.
          </Text>
        )}
      </div>
      {plans && !plans.length && <GroupHead label="No plans yet" line="Everyone is on CareerBot’s built-in beta plan until you make one." />}
      {plans && plans.length > 0 && (
        <section aria-label="Plans" className="flex flex-col">
          {!small && (
            <div className="flex items-center gap-4 border-b py-1.5 text-label leading-label font-medium text-muted">
              <span className="min-w-0 flex-1">Plan</span>
              <span className="w-28 shrink-0">Price</span>
              <span className="w-34 shrink-0">AI included</span>
              <span className="w-36 shrink-0">Models</span>
              <span className="w-16 shrink-0 text-right">People</span>
            </div>
          )}
          <ul className="flex flex-col">
            {plans.map((p, index) => {
              const priceKey = p.price ? `${p.price.cents}/${p.price.interval}` : null;
              const synced = !p.price || (!!p.stripe?.priceId && p.stripe.priceKey === priceKey);
              return (
                <li key={p._id} className="flex items-center gap-2 border-b">
                  <button type="button" onClick={() => onOpen(p._id)} className={`flex min-w-0 flex-1 gap-4 py-2.5 text-left hover:bg-subtle ${small ? "flex-col gap-1" : "items-center"}`}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-2 text-body-sm leading-body-sm font-medium text-text">
                        {p.name}
                        {p.isDefault && <StatusTag tone="info">Default</StatusTag>}
                        {p.archived && <StatusTag tone="neutral">Archived</StatusTag>}
                        {p.price && !p.archived && !synced && <StatusTag tone="caution">Not synced</StatusTag>}
                      </span>
                      <span className="truncate text-body-sm leading-body-sm text-muted">{p.visibility === "public" ? "Public · on the pricing page" : "Private"}</span>
                    </span>
                    {small ? (
                      <Text size="sm" muted>
                        {planWords(p)}{p.people !== null && ` · ${p.people} ${p.people === 1 ? "person" : "people"}`}
                      </Text>
                    ) : (
                      <>
                        <span className="w-28 shrink-0 text-body-sm text-text">{p.price ? `${usd(p.price.cents / 100)} a ${p.price.interval}` : "Free"}</span>
                        <span className="flex w-34 shrink-0 flex-col text-body-sm leading-body-sm">
                          <span className="text-text">{p.ai.ownKey === "required" ? "None" : `${usd(p.ai.monthlyUsd)} a month`}</span>
                          <span className="text-muted">{p.ai.ownKey === "required" ? "Paid with their key" : p.ai.startUsd ? `+ ${usd(p.ai.startUsd)} to get started` : "Pauses at the limit"}</span>
                        </span>
                        <span className="flex w-36 shrink-0 flex-col text-body-sm leading-body-sm">
                          <span className="text-text">{p.models.choice === "any" ? "Any model" : p.models.choice === "listed" ? `From a list of ${p.models.listed.length}` : "Set by the plan"}</span>
                          <span className="text-muted">Own key: {p.ai.ownKey}</span>
                        </span>
                        <span className="w-16 shrink-0 text-right text-body-sm text-text tabular-nums">{p.people ?? "…"}</span>
                      </>
                    )}
                  </button>
                  {plans.length > 1 && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="sm" variant="ghost" disabled={index === 0} detail="Moves this plan earlier on Pricing and open sign-up." note="Free" onClick={() => move(index, -1)}>
                        ↑
                      </Button>
                      <Button size="sm" variant="ghost" disabled={index === plans.length - 1} detail="Moves this plan later on Pricing and open sign-up." note="Free" onClick={() => move(index, 1)}>
                        ↓
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </SettingsPane>
  );
}

const REASONINGS = REASONING_OPTIONS.map((o) => ({ value: o.value, label: o.value === "default" ? "Model’s default" : o.value === "none" ? "No reasoning" : o.label }));

function PlanEditor({ size, plan, onDone }: { size: ScreenSize; plan: Plan | null; onDone: (id: string) => void }) {
  const save = useMutation(api.plans.save);
  const archive = useMutation(api.plans.archive);
  const setDefault = useMutation(api.plans.setDefault);
  const resync = useAction(api.stripe.resyncPlan);
  const { models: catalog } = useModelCatalog();
  const [d, setD] = useState<Draft>(() => (plan ? draftOf(plan) : blank()));
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const small = size === "small";
  const name = (id: string) => modelName(id, catalog);
  const set = <K extends keyof Draft>(k: K, value: Draft[K]) => setD((x) => ({ ...x, [k]: value }));
  const setModels = (m: Partial<Draft["models"]>) => setD((x) => ({ ...x, models: { ...x.models, ...m } }));
  const taskOptions = (Object.keys(AI_TASKS) as AiTask[]).filter((t) => !d.models.tasks.some((x) => x.task === t)).map((t) => ({ value: t, label: AI_TASKS[t] }));

  const submit = async () => {
    setSaving(true);
    try {
      const id = await save({
        ...(plan ? { id: plan._id } : {}),
        name: d.name,
        summary: d.summary || undefined,
        features: d.features.split("\n").filter((f) => f.trim()),
        visibility: d.visibility,
        // Top-ups as typed, "5, 10, 20": none when blank or on their own keys.
        ai: { ...d.ai, topUps: d.ai.ownKey === "required" ? [] : amountsOf(d.topUps) },
        apollo: d.apollo,
        models: d.models,
        price: d.price,
      });
      toast({ message: plan ? `${d.name} saved` : `${d.name} made` });
      onDone(id);
    } catch (e) {
      toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t save the plan. Try again.", icon: "failed" });
    } finally {
      setSaving(false);
    }
  };

  const menu = plan
    ? [
        ...(!plan.isDefault && !plan.archived
          ? [{ label: "New people start on it", detail: "Invites and sign-ups start on this plan unless an invite chooses another.", note: "Free", onSelect: () => void setDefault({ id: plan._id }).catch((e: unknown) => failed(e, "Couldn’t set it.")) }]
          : []),
        plan.archived
          ? { label: "Offer it again", detail: "Puts the plan back on offer.", note: "Free", onSelect: () => void archive({ id: plan._id, archived: false }).catch((e: unknown) => failed(e, "Couldn’t restore it.")) }
          : {
              label: "Archive",
              detail: "No one new is put on it, and it leaves the pricing page. Those on it stay until moved.",
              note: "Free · Offer it again to undo",
              onSelect: () => void archive({ id: plan._id, archived: true }).then(() => toast({ message: `${plan.name} archived` }), (e: unknown) => failed(e, "Couldn’t archive it.")),
            },
      ]
    : [];

  return (
    <SettingsPane
      title={plan ? plan.name : "New plan"}
      back={{ href: "/settings?section=plans", label: "Plans" }}
      size={size}
      actions={
        <>
          {plan && plan.people !== null && (
            <Text size="sm" muted as="span">
              {plan.people} {plan.people === 1 ? "person" : "people"}
            </Text>
          )}
          <Button variant="primary" size={small ? "lg" : "md"} loading={saving} loadingLabel="Saving" detail="Saves the plan. Those on it get the change at once; a paid plan’s Stripe price follows." note="Free" onClick={() => void submit()}>
            Save
          </Button>
          {menu.length > 0 && <Menu label="More for this plan" title={plan!.name} items={menu} />}
        </>
      }
    >
      <section aria-label="About" className="flex flex-col">
        <GroupHead label="About" />
        <Rows>
          <SettingRow title="Name" control={<Input aria-label="Name" value={d.name} onChange={(e) => set("name", e.target.value)} className="w-full @lg:w-80" />} />
          <SettingRow
            title="Who can see it"
            line="Public plans show on the pricing page and at sign-up."
            control={<SegmentedControl label="Who can see it" hideLabel value={d.visibility} onChange={(v) => set("visibility", v)} options={[{ value: "private", label: "Private" }, { value: "public", label: "Public" }]} />}
          />
          {d.visibility === "public" && (
            <SettingRow title="On the pricing page" line="A line about it, and what it includes, one per line.">
              <div className="flex flex-col gap-2">
                <Field label="Summary" hideLabel>
                  {(p) => <Input {...p} placeholder="For a focused search" value={d.summary} onChange={(e) => set("summary", e.target.value)} />}
                </Field>
                <Field label="What it includes" hideLabel>
                  {(p) => <textarea {...p} rows={3} placeholder={"$5 of AI a month\nResumes for every direction"} value={d.features} onChange={(e) => set("features", e.target.value)} className="min-h-20 w-full rounded-sm border border-control-border bg-surface px-2.5 py-2 text-body-md leading-body-md text-text" />}
                </Field>
              </div>
            </SettingRow>
          )}
          <SettingRow
            title="Price"
            line={d.price ? priceLeaves(d) : "Paid plans go through Stripe; checkout and receipts are Stripe’s."}
            control={
              <>
                <NumberField label="Price" hideLabel currency min={0} value={d.price ? d.price.cents / 100 : 0} onChange={(n) => set("price", n ? { cents: Math.round(n * 100), interval: d.price?.interval ?? "month", trialDays: d.price?.trialDays ?? 0 } : null)} className="w-28" />
                <Select label="Billed" value={d.price?.interval ?? "month"} onChange={(interval) => d.price && set("price", { ...d.price, interval })} disabled={!d.price} options={[{ value: "month", label: "a month" }, { value: "year", label: "a year" }]} />
              </>
            }
          />
          {d.price && (
            <SettingRow
              title="Free trial"
              line="Days before Stripe charges the first invoice. Set 0 for no trial."
              control={
                <NumberField
                  label="Free trial"
                  hideLabel
                  unit="days"
                  min={0}
                  max={365}
                  value={d.price.trialDays}
                  onChange={(n) => d.price && set("price", { ...d.price, trialDays: Math.max(0, Math.round(n ?? 0)) })}
                  className="w-28"
                />
              }
            />
          )}
          {plan?.price && (
            <SettingRow
              title="Stripe sync"
              line={
                plan.stripe?.priceId && plan.stripe.priceKey === `${plan.price.cents}/${plan.price.interval}`
                  ? `Synced (${plan.stripe.productId} · ${plan.stripe.priceId})`
                  : "Not synced with Stripe yet. People can’t check out for this plan until it’s synced."
              }
              control={
                <Button
                  size="sm"
                  loading={syncing}
                  loadingLabel="Syncing"
                  detail="Creates or updates this plan’s product and price in Stripe now."
                  note="Free"
                  onClick={async () => {
                    setSyncing(true);
                    try {
                      await resync({ planId: plan._id });
                      toast({ message: `${plan.name} synced to Stripe` });
                    } catch (e) {
                      failed(e, "Couldn’t sync with Stripe.");
                    } finally {
                      setSyncing(false);
                    }
                  }}
                >
                  Sync to Stripe
                </Button>
              }
            />
          )}
        </Rows>
      </section>

      <section aria-label="AI" className="flex flex-col">
        <GroupHead label="AI" />
        <Rows>
          <SettingRow
            title="Their own OpenRouter key"
            line={d.ai.ownKey === "off" ? "Off keeps everyone in this plan on CareerBot’s key and the models below." : d.ai.ownKey === "required" ? "They pay for AI with their own key; CareerBot’s isn’t used." : "They may add their own key, which then pays instead."}
            control={
              <SegmentedControl
                label="Their own OpenRouter key"
                hideLabel
                value={d.ai.ownKey}
                onChange={(ownKey) => set("ai", { ...d.ai, ownKey })}
                options={[{ value: "off", label: "Off" }, { value: "optional", label: "Optional" }, { value: "required", label: "Required" }]}
              />
            }
          />
          {d.ai.ownKey !== "required" && (
            <>
              <SettingRow
                title="Included each month"
                line="On CareerBot’s key. Work pauses at the limit and picks up next month."
                control={<NumberField label="Included each month" hideLabel currency min={0} value={d.ai.monthlyUsd} onChange={(n) => set("ai", { ...d.ai, monthlyUsd: n ?? 0 })} className="w-28" />}
              />
              <SettingRow
                title="Extra to get started"
                line="Added in someone’s first 30 days, when ranking every role at their companies costs most."
                control={<NumberField label="Extra to get started" hideLabel currency min={0} value={d.ai.startUsd} onChange={(n) => set("ai", { ...d.ai, startUsd: n ?? 0 })} className="w-28" />}
              />
              <SettingRow
                title="Top-ups"
                line="Dollars of AI they can buy at a time, paid through Stripe. What they don’t use carries over. Blank: no top-ups."
                control={<Input aria-label="Top-ups" placeholder="5, 10, 20" value={d.topUps} onChange={(e) => set("topUps", e.target.value)} className="w-28" />}
              />
              {amountsOf(d.topUps).length > 0 && (
                <SettingRow
                  title="Top-up margin"
                  line={topUpLeaves(amountsOf(d.topUps)[0], d.ai.topUpMarginPct ?? 0)}
                  control={<NumberField label="Top-up margin" hideLabel unit="%" min={0} max={300} value={d.ai.topUpMarginPct ?? 0} onChange={(n) => set("ai", { ...d.ai, topUpMarginPct: n || undefined })} className="w-28" />}
                />
              )}
            </>
          )}
          <SettingRow
            title="Apollo"
            line="Finding companies and people. CareerBot has no Apollo key of its own to share."
            control={<SegmentedControl label="Apollo" hideLabel value={d.apollo} onChange={(apollo) => set("apollo", apollo)} options={[{ value: "ownKey", label: "Their own key" }, { value: "off", label: "Off" }]} />}
          />
        </Rows>
      </section>

      <section aria-label="Models" className="flex flex-col">
        <GroupHead label="Models" />
        <Rows>
          <SettingRow
            title="Who chooses"
            line={
              d.models.choice === "locked"
                ? "People in this plan see these models and can’t change them."
                : d.models.choice === "listed"
                  ? "On CareerBot’s key, people choose from the models listed. With their own key, any."
                  : "People choose any model."
            }
            control={
              <SegmentedControl
                label="Who chooses"
                hideLabel
                value={d.models.choice}
                onChange={(choice) => setModels({ choice })}
                options={[{ value: "any", label: "Any model" }, { value: "listed", label: "From a list" }, { value: "locked", label: "Set by the plan" }]}
              />
            }
          />
          <ModelRow
            title="Main model"
            line={d.models.choice === "locked" ? "Every task without its own below." : "What people start with."}
            value={d.models.main}
            options={modelOptions(catalog, true)}
            catalog={catalog}
            onChange={(main) => setModels({ main })}
          />
          {d.models.choice === "listed" && (
            <SettingRow title="Models people choose from" line="Decision models are listed for sorting roles only.">
              <ul className="flex flex-col">
                {d.models.listed.map((id) => (
                  <li key={id} className="flex items-center justify-between gap-3 py-1 text-body-sm text-text">
                    {name(id)}
                    <Button variant="ghost" iconOnly icon="close" aria-label={`Take ${name(id)} off the list`} detail="Takes it off the list." note="Free" onClick={() => setModels({ listed: d.models.listed.filter((m) => m !== id) })} />
                  </li>
                ))}
              </ul>
              <div className="flex">
                <Combobox
                  variant="button"
                  icon="add"
                  label="Add a model"
                  placeholder="Add a model"
                  searchPlaceholder="Search models…"
                  value={undefined}
                  onChange={(id) => setModels({ listed: [...new Set([...d.models.listed, id])] })}
                  options={modelOptions(catalog, false, true)}
                />
              </div>
            </SettingRow>
          )}
          {d.models.tasks.map((t) => (
            <ModelRow
              key={t.task}
              title={AI_TASKS[t.task]}
              value={t}
              options={modelOptions(catalog, t.task !== "firstCall", !!DECISIONS_OK[t.task])}
              catalog={catalog}
              onChange={(c) => setModels({ tasks: d.models.tasks.map((x) => (x.task === t.task ? { task: t.task, ...c } : x)) })}
              onRemove={() => setModels({ tasks: d.models.tasks.filter((x) => x.task !== t.task) })}
            />
          ))}
        </Rows>
        {taskOptions.length > 0 && (
          <div className="flex pt-2">
            <Combobox
              variant="button"
              icon="add"
              label="Choose a model for a task"
              placeholder="Choose for a task"
              searchPlaceholder="Find a task"
              value={undefined}
              onChange={(task) => setModels({ tasks: [...d.models.tasks, { task: task as AiTask, model: d.models.main?.model ?? "deepseek/deepseek-v4.1-flash" }] })}
              options={taskOptions}
            />
          </div>
        )}
      </section>
    </SettingsPane>
  );
}

function ModelRow({
  title,
  line,
  value,
  options,
  catalog,
  onChange,
  onRemove,
}: {
  title: string;
  line?: string;
  value: { model: string; reasoning?: Reasoning } | undefined;
  options: ReturnType<typeof modelOptions>;
  catalog: ReturnType<typeof useModelCatalog>["models"];
  onChange: (c: { model: string; reasoning?: Reasoning }) => void;
  onRemove?: () => void;
}) {
  const takesReasoning = value ? (catalog?.find((m) => m.id === value.model)?.reasoning ?? true) : false;
  return (
    <SettingRow
      title={title}
      line={line}
      control={
        <>
          <div className="w-full @lg:w-60">
            <Combobox label={`Model for ${title.toLowerCase()}`} value={value?.model} onChange={(model) => onChange({ model, reasoning: value?.reasoning })} options={options} searchPlaceholder="Search models…" placeholder="Choose a model" />
          </div>
          {value && takesReasoning && (
            <Select
              label={`Reasoning for ${title.toLowerCase()}`}
              value={(value.reasoning ?? "default") as ReasoningOption}
              onChange={(r) => onChange({ model: value.model, reasoning: toReasoning(r) })}
              options={REASONINGS}
              className="w-full @lg:w-40"
            />
          )}
          {onRemove && <Button variant="ghost" iconOnly icon="close" aria-label={`${title}: use the main model`} detail="Goes back to the plan’s main model." note="Free" onClick={onRemove} />}
        </>
      }
    />
  );
}

