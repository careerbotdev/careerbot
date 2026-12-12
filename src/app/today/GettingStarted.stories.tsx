import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { userEvent, within } from "storybook/test";
import { BottomBar } from "@/components/BottomBar";
import { useScreenSize } from "@/components/Panes";
import { installTalkFake, talkFake } from "@/components/talkFake";
import { inPane } from "../../../.storybook/storyPane";
import { ShellProvider, useShellState } from "../shell/ShellContext";
import { StoryConvex, StoryRouter } from "../storyConvex";
import { type Stage, gettingStartedFixtures } from "./fixtures";
import { Today } from "./Today";

// Getting started on Today, at each stage: Setup at its OpenRouter key, its first story, its Apollo key (large and on
// a phone, the list and the step) and Google Drive; then your first pursuit starting, choosing a path, on the Outreach
// path (the outreach message to send, with Apply too), on the Apply path (applying, with Outreach too), following up
// after each, and all done. On careerbot.dev's own AI there's no key step: Setup goes from signing in to the first
// story, and someone who signed up on their own chooses and pays for their plan first (Your plan). On a phone the list
// shows alone until a step is opened (?step=), and the step's main action sits in the bottom bar. Start, the path check
// boxes, Outreach too and Apply too, Mark Applied, Skip and Hide until later work as they would.

function Screen({ stage, step, platform = false, plan, failSkip }: { stage: Stage; step?: string; platform?: boolean; plan?: "unpaid" | "paid"; failSkip?: boolean }) {
  const [answers] = useState(() => gettingStartedFixtures(stage, Date.now(), { platform, plan, failSkip }));
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <StoryRouter path="/" query={step ? `step=${step}` : ""}>
          <div className="-m-6 flex h-screen flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col">
              <Today />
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

const meta = { title: "Screens/Getting started", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "mobile2" } };

export const KeyAndBudget: Story = { name: "Setup, key and budget", render: () => <Screen stage="key" /> };
export const KeyAndBudgetPhone: Story = { name: "Setup, key and budget, phone", globals: phone, render: () => <Screen stage="key" step="key" /> };
// Choose another model: the same list Settings > AI uses, searched; then the pick as its own row on top.
const searchModels = async (canvas: HTMLElement) => {
  await userEvent.click(await inPane(canvas).findByRole("button", { name: "Choose another model" }));
  await userEvent.type(await within(document.body).findByPlaceholderText("Search models…"), "qwen3.8");
};
const pickQwen = async (canvas: HTMLElement) => {
  await searchModels(canvas);
  await userEvent.click(await within(document.body).findByRole("option", { name: /Qwen3\.8 Flash/ }));
};
export const KeyChooseAnother: Story = { name: "Setup, key and budget, choose another model", render: () => <Screen stage="key" />, play: ({ canvasElement }) => searchModels(canvasElement) };
export const KeyChooseAnotherPhone: Story = {
  name: "Setup, key and budget, choose another model, phone",
  globals: phone,
  render: () => <Screen stage="key" step="key" />,
  play: ({ canvasElement }) => searchModels(canvasElement),
};
export const KeyAnotherChosen: Story = { name: "Setup, key and budget, another model chosen", render: () => <Screen stage="key" />, play: ({ canvasElement }) => pickQwen(canvasElement) };
export const KeyAnotherChosenPhone: Story = {
  name: "Setup, key and budget, another model chosen, phone",
  globals: phone,
  render: () => <Screen stage="key" step="key" />,
  play: ({ canvasElement }) => pickQwen(canvasElement),
};
export const FirstStory: Story = { name: "Setup, first story", render: () => <Screen stage="story" /> };
export const FirstStoryPhone: Story = { name: "Setup, first story, phone", globals: phone, render: () => <Screen stage="story" step="story" /> };
export const PlatformFirstStory: Story = { name: "Setup on careerbot.dev, first story", render: () => <Screen stage="story" platform /> };
export const PlatformFirstStoryPhone: Story = { name: "Setup on careerbot.dev, phone", globals: phone, render: () => <Screen stage="story" platform /> };
export const PlatformPlanUnpaid: Story = { name: "Setup on careerbot.dev, plan not paid yet", render: () => <Screen stage="key" platform plan="unpaid" /> };
export const PlatformPlanUnpaidPhone: Story = { name: "Setup on careerbot.dev, plan not paid yet, phone", globals: phone, render: () => <Screen stage="key" step="plan" platform plan="unpaid" /> };
export const PlatformPlanPaid: Story = { name: "Setup on careerbot.dev, plan paid", render: () => <Screen stage="story" platform plan="paid" /> };
export const PlatformApollo: Story = { name: "Setup on careerbot.dev, Apollo key optional", render: () => <Screen stage="apollo" platform /> };
export const PlatformApolloPhone: Story = { name: "Setup on careerbot.dev, Apollo key optional, phone", globals: phone, render: () => <Screen stage="apollo" step="apollo" platform /> };
export const SetupInProgress: Story = { name: "Setup in progress", render: () => <Screen stage="apollo" /> };
export const SetupInProgressPhone: Story = { name: "Setup in progress, phone", globals: phone, render: () => <Screen stage="apollo" /> };
export const ApolloPhone: Story = { name: "Setup, Apollo key, phone", globals: phone, render: () => <Screen stage="apollo" step="apollo" /> };
export const SkipFailure: Story = { name: "Setup, first skip fails", render: () => <Screen stage="companies" step="seeds" failSkip /> };
export const FindCompanies: Story = { name: "Setup, find companies, directions filling in", render: () => <Screen stage="companies" /> };
export const Drive: Story = { name: "Setup, Google Drive", render: () => <Screen stage="drive" /> };
export const PursuitStarting: Story = { name: "First pursuit starting", render: () => <Screen stage="starting" /> };
export const PursuitStartingPhone: Story = { name: "First pursuit starting, phone", globals: phone, render: () => <Screen stage="starting" /> };
export const SetupOpened: Story = { name: "First pursuit, Setup opened", render: () => <Screen stage="starting" step="drive" /> };
export const ChoosingPath: Story = { name: "Choose a path", render: () => <Screen stage="choosing" /> };
export const ChoosingPathPhone: Story = { name: "Choose a path, phone", globals: phone, render: () => <Screen stage="choosing" step="path" /> };
export const OutreachPath: Story = { name: "Outreach path, message to send", render: () => <Screen stage="outreach" /> };
export const OutreachPathPhone: Story = { name: "Outreach path, message to send, phone", globals: phone, render: () => <Screen stage="outreach" step="message" /> };
export const ApplyToo: Story = { name: "Outreach path, Apply too", render: () => <Screen stage="outreach" step="applyPath" /> };
export const ApplyPath: Story = { name: "Apply path, to apply", render: () => <Screen stage="apply" /> };
export const ApplyPathPhone: Story = { name: "Apply path, to apply, phone", globals: phone, render: () => <Screen stage="apply" step="applied" /> };
export const OutreachToo: Story = { name: "Apply path, Outreach too", render: () => <Screen stage="apply" step="outreachPath" /> };
export const OutreachSent: Story = { name: "Outreach sent, follow up", render: () => <Screen stage="outreachSent" /> };
export const Applied: Story = { name: "Applied, follow up", render: () => <Screen stage="applied" /> };
export const AppliedPhone: Story = { name: "Applied, follow up, phone", globals: phone, render: () => <Screen stage="applied" /> };
export const AllDone: Story = { name: "All done", render: () => <Screen stage="done" /> };
export const AllDonePhone: Story = { name: "All done, phone", globals: phone, render: () => <Screen stage="done" /> };

// The first story with Talk, with a stand-in for the browser's speech recognition (talkFake): idle, listening, and
// where the browser can't listen, the line for a Mac's own dictation.
function TalkScreen({ supported = true, step }: { supported?: boolean; step?: string }) {
  useState(() => installTalkFake(supported, supported ? undefined : "mac"));
  return <Screen stage="story" step={step} />;
}
export const FirstStoryTalk: Story = { name: "Setup, first story, talk", render: () => <TalkScreen /> };
export const FirstStoryTalkPhone: Story = { name: "Setup, first story, talk, phone", globals: phone, render: () => <TalkScreen step="story" /> };
export const FirstStoryListening: Story = {
  name: "Setup, first story, listening",
  render: () => <TalkScreen />,
  play: async ({ canvasElement }) => {
    await userEvent.click((await inPane(canvasElement).findAllByRole("button", { name: "Talk" }))[0]);
    talkFake.hear("the other half was damage claims. I traced a year of them back to one pallet supplier and sat down with their plant manager.", true);
    talkFake.hear("by the next quarter claims had");
  },
};
export const FirstStoryUnsupported: Story = { name: "Setup, first story, unsupported browser", render: () => <TalkScreen supported={false} /> };
