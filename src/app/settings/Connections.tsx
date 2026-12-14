"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { api } from "../../../convex/_generated/api";
import { Button, buttonLook } from "@/components/Button";
import { Icons } from "@/components/icons";
import { Menu, type MenuEntry } from "@/components/Menu";
import type { ScreenSize } from "@/components/Panes";
import { Switch } from "@/components/Switch";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { useDemo } from "../demo/demo";
import { useConfirm } from "../shell/ShellContext";
import { Chats } from "./Chats";
import { Drive } from "./Drive";
import { FindingCompanies } from "./FindingCompanies";
import { CompanyKeys, OpenRouterKey } from "./Keys";
import { GroupHead, Rows, saved, SettingRow, SettingsPane } from "./ui";

// Settings, Connections: the accounts and keys CareerBot works through, in four groups. AI: the OpenRouter key.
// Companies: how companies are found (Finding companies), the Apollo and Brave Search keys and Job postings
// from Apollo. Resumes and projects: Google Drive and GitHub. Chats: Claude or ChatGPT reading the record (Chats), not in the demo. The demo carries no keys and calls out to nothing, which
// is all its key rows say.
export function Connections({ size }: { size: ScreenSize }) {
  const demo = useDemo();
  const noKeys = <Text size="sm" className="border-t py-4">The demo has no keys: nothing in it calls OpenRouter, Apollo or Brave Search.</Text>;
  return (
    <SettingsPane title="Connections" size={size}>
      <section aria-label="AI">
        <GroupHead label="AI" />
        <Rows>{demo ? noKeys : <OpenRouterKey size={size} />}</Rows>
      </section>
      <section aria-label="Companies">
        <GroupHead label="Companies" />
        <Rows>
          <FindingCompanies />
          {demo ? noKeys : <CompanyKeys size={size} />}
          <ApolloJobs />
        </Rows>
      </section>
      <section aria-label="Resumes and projects">
        <GroupHead label="Resumes and projects" />
        <Rows>
          <Drive size={size} />
          <GitHub size={size} />
        </Rows>
      </section>
      {!demo && (
        <section aria-label="Chats">
          <GroupHead label="Chats" />
          <Rows>
            <Chats size={size} />
          </Rows>
        </section>
      )}
    </SettingsPane>
  );
}

function ApolloJobs() {
  const data = useQuery(api.discovery.companySettings);
  const setApolloJobs = useMutation(api.enrich.setApolloJobs);
  if (!data) return null;
  return (
    <div className="border-t py-4">
      <Switch
        label="Job postings from Apollo"
        description="When a company has no public job board, ask Apollo for its postings. About 1 Apollo credit per company, while automated Apollo work is on."
        checked={data.apolloJobs}
        onChange={(on) => void setApolloJobs({ on }).then(() => saved(on ? "Job postings from Apollo on" : "Job postings from Apollo off", () => void setApolloJobs({ on: !on })))}
      />
    </div>
  );
}

// GitHub connection management lives alongside Google Drive here; repository import stays in Record → Projects.
// When the copy has no GitHub App yet, it says so; a self-hosted copy's owner (who sees Updates) gets how to set it up.
const SETUP = "https://careerbot.dev/docs/self-hosting/keys#github-repositories-careerbots-github-app";
const githubFail = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });

function GitHub({ size }: { size: ScreenSize }) {
  const github = useQuery(api.github.status);
  const owner = !!useQuery(api.updates.status);
  const connect = useMutation(api.github.connect);
  const disconnect = useMutation(api.github.disconnect);
  const ask = useConfirm();
  const connected = github?.connected;
  const notSetUp = github?.ready === false;
  const sized = size === "small" ? "lg" : "sm";

  const start = () => void connect().then((url) => window.location.assign(url), (e: unknown) => githubFail(e, "Couldn’t start connecting. Try again."));
  const letGo = async () => {
    if (
      !(await ask({
        title: "Disconnect GitHub?",
        body: "Projects already read stay in your record. Read again stops working until you connect GitHub again. To remove CareerBot’s access entirely, uninstall the app in GitHub’s settings.",
        confirmLabel: "Disconnect",
      }))
    )
      return;
    await disconnect().then(() => toast({ message: "GitHub is disconnected. Your projects stay.", icon: "link" }), (e: unknown) => githubFail(e, "GitHub didn’t let go. Try again."));
  };

  const more: MenuEntry[] = connected
    ? [
        { label: "Choose repositories on GitHub", icon: "openElsewhere", detail: "Opens GitHub’s settings for CareerBot to change which repositories it can see.", note: "Free", onSelect: () => window.open(connected.settingsUrl, "_blank", "noreferrer") },
        "separator",
        { label: "Disconnect", icon: "link", detail: "Disconnects GitHub from this workspace. Projects already read stay.", note: "Free · Asks first · Connect again any time", onSelect: () => void letGo() },
      ]
    : [];

  // Wrapped, because the button's own inline-flex beats a hidden passed with it.
  const control = notSetUp ? (
    owner ? (
      <a href={SETUP} target="_blank" rel="noreferrer" className={buttonLook("secondary", "", sized)}>
        <Icons.openElsewhere aria-hidden="true" />
        How to set it up
      </a>
    ) : null
  ) : connected ? (
    <div className="flex items-center gap-2">
      <Link href="/record/projects?github=1" className={buttonLook("secondary", "", sized)}>
        <Icons.openElsewhere aria-hidden="true" />
        Manage projects
      </Link>
      <Menu label="More for GitHub" items={more} />
    </div>
  ) : (
    <Button
      variant="primary"
      size={size === "small" ? "lg" : "md"}
      icon="link"
      reason={github?.ready ? undefined : "Not available yet"}
      detail="Opens GitHub to give CareerBot read-only access to all your repositories or the ones you choose."
      note="Free"
      onClick={start}
    >
      Connect GitHub
    </Button>
  );
  const line = notSetUp ? "Not set up on this copy yet." : connected ? `Connected as ${connected.account} · ${connected.selection === "all" ? "all repositories" : "repositories you chose"}` : "Not connected.";
  return (
    <SettingRow title="GitHub" line="Read-only access to your repositories. Import projects in Record → Projects." control={control && <div className="hidden @lg:flex">{control}</div>}>
      {github !== undefined && <Text size="sm">{line}</Text>}
      {control && <div className="flex @lg:hidden">{control}</div>}
    </SettingRow>
  );
}
