"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { api } from "../../../convex/_generated/api";
import { REMINDER_RULES, type ReminderRule } from "../../../convex/pursuitSteps";
import { buttonLook } from "@/components/Button";
import { Icons } from "@/components/icons";
import type { ScreenSize } from "@/components/Panes";
import { Switch } from "@/components/Switch";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { GroupHead, Rows, saved, SettingsPane } from "./ui";

// Settings, Roles and reminders: canonical home for role scoring preferences (auto-updating scores & rules when goals
// change, counting stretch) and pursuit reminder rules.

const REMINDER_WORDS: Record<ReminderRule, string> = {
  followUp: "Follow up when it goes quiet",
  prepare: "Prepare before an interview",
  stale: "Check on a stalled pursuit",
};

const REMINDER_DETAIL: Record<ReminderRule, string> = {
  followUp: "A reminder after 7 days without a reply; for outreach, then the next contact.",
  prepare: "A reminder the day before.",
  stale: "After 3 weeks with no change, asks whether it’s still on.",
};

const fail = (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t save that.", icon: "failed" });

export function RolesSettings({ size }: { size: ScreenSize }) {
  const settings = useQuery(api.discovery.companySettings);
  const rules = useQuery(api.pursuits.reminderRules);
  const setAutoAdapt = useMutation(api.discovery.setAutoAdapt);
  const setStretch = useMutation(api.roles.setStretch);
  const setRule = useMutation(api.pursuits.setReminderRule);

  const autoAdapt = settings?.autoAdapt ?? true;
  const stretch = settings?.stretch ?? true;

  return (
    <SettingsPane title="Roles and reminders" size={size}>
      <section aria-label="Scoring and updates">
        <GroupHead label="Scoring and updates" />
        <Rows>
          <div className="border-t py-4">
            <Switch
              label="Auto-update scores and rules when goals change"
              description="When you edit a direction (up to 500 stale roles) or reword a limit, CareerBot quietly refreshes affected scores and rules in the background while keeping your list live. Larger updates still ask first."
              checked={autoAdapt}
              disabled={!settings}
              onChange={(on) =>
                void setAutoAdapt({ on })
                  .then(() =>
                    saved(on ? "Auto-updating scores and rules when goals change" : "Not auto-updating scores and rules when goals change", () =>
                      void setAutoAdapt({ on: !on }).catch(fail),
                    ),
                  )
                  .catch(fail)
              }
            />
          </div>
          <div className="border-t py-4">
            <Switch
              label="Count how big a stretch a role is"
              description="Scores take points off for each gap between a role and your record: more years asked, a post above yours, a core requirement your record lacks. Levels never change. Applies to roles judged from now on."
              checked={stretch}
              disabled={!settings}
              onChange={(on) =>
                void setStretch({ on })
                  .then(() =>
                    saved(on ? "Counting how big a stretch a role is" : "Not counting how big a stretch a role is", () =>
                      void setStretch({ on: !on }).catch(fail),
                    ),
                  )
                  .catch(fail)
              }
            />
          </div>
        </Rows>
      </section>
      <section aria-label="Pursuit reminders">
        <GroupHead label="Pursuit reminders" />
        <Rows>
          {REMINDER_RULES.map((r) => {
            const on = rules?.[r] ?? true;
            return (
              <div key={r} className="border-t py-4">
                <Switch
                  label={REMINDER_WORDS[r]}
                  description={REMINDER_DETAIL[r]}
                  checked={on}
                  disabled={!rules}
                  onChange={(next) =>
                    void setRule({ rule: r, on: next })
                      .then(() => saved(`${REMINDER_WORDS[r]}: ${next ? "on" : "off"}`, () => void setRule({ rule: r, on: !next }).catch(fail)))
                      .catch(fail)
                  }
                />
              </div>
            );
          })}
        </Rows>
      </section>
      <section aria-label="Company search settings">
        <GroupHead label="Company searches" />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t py-4">
          <Text size="sm" muted>
            Companies you like, industry steering and rating learning live in Companies search settings.
          </Text>
          <Link href="/companies?settings=search" className={buttonLook("secondary", "", size === "small" ? "lg" : "sm")}>
            <Icons.openElsewhere aria-hidden="true" />
            Search settings
          </Link>
        </div>
      </section>
    </SettingsPane>
  );
}
