import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, userEvent } from "storybook/test";
import { BottomBar } from "@/components/BottomBar";
import { useScreenSize } from "@/components/Panes";
import { inPane } from "../../../../.storybook/storyPane";
import { ShellProvider, useShellState } from "../../shell/ShellContext";
import { StoryConvex, StoryRouter } from "../../storyConvex";
import { limitsFixtures } from "./fixtures";
import { Limits } from "./Limits";

// The Limits screen with fixture data, one story per board of the Limits page: a limit open (Pay), editing a rule
// (Seniority for Supply Planning and Logistics Operations, Procurement added so it clashes), a stale rule (Companies),
// the list alone (the phone board), Add a limit, the limit's ⋯, a proposed limit and a rejected one. Clicks,
// J and K, E, R, Esc and ⌘↵ work as in the app; resize the window for medium (768 to 1279) and the phone (under 768).

function Fixture({ query, capped = false }: { query: string; capped?: boolean }) {
  const [answers] = useState(() => limitsFixtures(capped));
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <StoryRouter path="/goals/limits" query={query}>
          <div className="-m-6 flex h-screen flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col">
              <Limits />
            </div>
            <Bar />
          </div>
        </StoryRouter>
      </StoryConvex>
    </ShellProvider>
  );
}

function Bar() {
  const small = useScreenSize() === "small";
  const { bar } = useShellState();
  return small && bar ? <BottomBar mode={bar} /> : null;
}

const meta = { title: "Screens/Limits", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Limit: Story = { render: () => <Fixture query="limit=lim-pay" /> };

export const CappedPreview: Story = {
  render: () => <Fixture query="limit=lim-pay&edit=1" capped />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await pane.findByText("14 roles against this firm limit");
    await userEvent.click(await pane.findByRole("radio", { name: "Preference" }));
    await pane.findByText("14 roles outside this preference");
    const preview = pane.getByText(/^All limits:/).textContent;
    const examples = pane.getByText(/^Examples:/).textContent;
    await userEvent.click(await pane.findByRole("button", { name: /^Save and approve/ }));
    await pane.findByRole("button", { name: "See them" });
    await expect(pane.getByText(/^All limits:/).textContent).toBe(preview);
    await expect(pane.getByText(/^Examples:/).textContent).toBe(examples);
    await expect(pane.getByText("8 unknown")).toBeVisible();
    await expect(pane.getByText(/^Only the newest 500 roles/)).toBeVisible();
  },
};

export const UnspecifiedFirmness: Story = {
  render: () => <Fixture query="limit=lim-location&edit=1" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await expect(await pane.findByRole("radio", { name: "Preference" })).toBeChecked();
    await pane.findByText("11 roles outside this preference");
  },
};

export const EditingARule: Story = {
  name: "Editing a rule",
  render: () => <Fixture query="limit=lim-seniority-planning&edit=1" />,
  play: async ({ canvasElement }) => {
    const field = await inPane(canvasElement).findByRole("combobox", { name: "Applies to" });
    await userEvent.click(field);
    await userEvent.type(field, "Procurement{Enter}{Escape}");
  },
};

export const StaleRule: Story = { name: "Stale rule", render: () => <Fixture query="limit=lim-companies" /> };

export const List: Story = { name: "List (phone)", render: () => <Fixture query="" /> };

export const AddALimit: Story = { name: "Add a limit", render: () => <Fixture query="add=1" /> };

export const LimitMenu: Story = {
  name: "Limit ⋯",
  render: () => <Fixture query="limit=lim-pay" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Pay" }));
  },
};

export const Proposed: Story = { render: () => <Fixture query="limit=lim-proposed" /> };

export const Rejected: Story = { render: () => <Fixture query="limit=lim-pivot" /> };
