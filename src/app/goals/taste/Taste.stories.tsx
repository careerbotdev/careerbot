import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { BottomBar } from "@/components/BottomBar";
import { ConfirmDialog } from "@/components/Dialog";
import { useSmall } from "@/components/useSmall";
import { inPane } from "../../../../.storybook/storyPane";
import { api } from "../../../../convex/_generated/api";
import { ShellProvider, useShellState } from "../../shell/ShellContext";
import { answer, StoryConvex, StoryRouter } from "../../storyConvex";
import { tasteFixtures, type TasteState } from "./fixtures";
import { Taste } from "./Taste";

function Fixture({ state = "done" }: { state?: TasteState }) {
  const [answers] = useState(() => ({
    ...tasteFixtures(state),
    ...answer(api.drive.samplePicker, () => ({ clientId: "1-story.apps.googleusercontent.com", apiKey: "story", appId: "1", account: state === "empty" ? null : "wren@example.com", canRedirect: true })),
    ...answer(api.drive.startSample, ({ challenge }) => `https://accounts.google.com/o/oauth2/v2/auth?trigger_onepick=true&code_challenge=${challenge}`),
    ...answer(api.drive.finishSample, ({ ticket }) => {
      if (ticket !== "selected") throw new Error("Unknown ticket");
      return { token: "test-online-grant", fileId: "chosen-doc" };
    }),
    ...answer(api.estimates.costs, () => ({ tasteSample: state === "empty" ? null : 0.012 }) as FunctionReturnType<typeof api.estimates.costs>),
  }));
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <StoryRouter path="/goals/taste">
          <div className="-m-6 flex h-screen flex-col overflow-hidden">
            <Taste />
            <Confirmation />
          </div>
        </StoryRouter>
      </StoryConvex>
    </ShellProvider>
  );
}

function Confirmation() {
  const small = useSmall();
  const { asked } = useShellState();
  if (!asked) return null;
  if (small) return (
    <BottomBar mode={{ kind: "confirm", message: asked.title, detail: typeof asked.body === "string" ? asked.body : undefined, confirmLabel: asked.confirmLabel, onConfirm: () => asked.answer(true), onCancel: () => asked.answer(false) }} />
  );
  return <ConfirmDialog open title={asked.title} body={asked.body} confirmLabel={asked.confirmLabel} onConfirm={() => asked.answer(true)} onOpenChange={(open) => !open && asked.answer(false)} />;
}

const meta = { title: "Screens/Taste", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { render: () => <Fixture state="empty" /> };
export const Populated: Story = { render: () => <Fixture /> };
export const Phone: Story = { globals: { viewport: { value: "mobile2" } }, render: () => <Fixture /> };
export const Analyzing: Story = { render: () => <Fixture state="running" /> };
export const Paused: Story = { render: () => <Fixture state="paused" /> };
export const Failed: Story = { render: () => <Fixture state="failed" /> };

export const Preview: Story = {
  globals: { theme: "light" },
  render: () => <Fixture state="empty" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("button", { name: "Add a sample" }));
    const form = within(await within(document.body).findByRole("dialog", { name: "Add a sample" }));
    const text = form.getByRole("textbox", { name: "Sample text" });
    const analyze = form.getByRole("button", { name: "Analyze sample" });
    await userEvent.click(text);
    await userEvent.paste("The number on the board said we had plenty of stock. The empty shelf told a different story. ");
    await expect(analyze).toHaveAttribute("aria-disabled", "true");
    await userEvent.paste("We started asking which stores were short each morning. The team moved the stock we already had, and I changed how we planned the next shipment.");
    await expect(analyze).not.toHaveAttribute("aria-disabled", "true");
    await expect(pane.queryByRole("switch", { hidden: true })).not.toBeInTheDocument();
  },
};

export const EditedSuggestion: Story = {
  globals: { theme: "dark" },
  render: () => <Fixture />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("button", { name: "Edit" }));
    const form = within(await within(document.body).findByRole("dialog", { name: "Edit suggestion" }));
    const field = form.getByRole("textbox", { name: "Preference" });
    const original = (field as HTMLTextAreaElement).value;
    const wording = "Say what I owned and give the team credit for the rest.";
    await userEvent.clear(field);
    await userEvent.type(field, wording);
    await userEvent.click(form.getByRole("button", { name: "Accept changes" }));
    await expect(await pane.findByRole("switch", { name: wording })).toBeChecked();
    await expect(pane.queryByRole("switch", { name: original })).not.toBeInTheDocument();
    await expect(pane.getByText("From Supply planning resume")).toBeVisible();
  },
};
