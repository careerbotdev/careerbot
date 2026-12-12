import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";
import { inPane } from "../../../.storybook/storyPane";
import { INCIDENTS } from "../status/incidents";
import { Status as StatusScreen } from "./Status";

// careerbot.dev's status page, public to everyone at /status: as it is now, and with a note. Resize the window for
// medium and a phone.

const meta = {
  title: "Screens/Status",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <div className="-m-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Status: Story = {
  render: () => <StatusScreen incidents={INCIDENTS} />,
  play: async ({ canvasElement }) => {
    const page = inPane(canvasElement);
    await expect(page.getByRole("heading", { level: 1, name: "Status" })).toBeVisible();
    await expect(page.getByRole("link", { name: "team@careerbot.dev" })).toBeVisible();
  },
};

// With two notes, the newest first: the page's date is the newest note's.
export const WithNotes: Story = {
  render: () => (
    <StatusScreen
      incidents={[
        {
          date: "November 12, 2026",
          title: "Emails were late",
          happened: "Invitations and payment notices took up to 40 minutes to arrive.",
          affected: "Emails sent from 9:10 to 9:50 in the morning (US Eastern). Nothing else in CareerBot was affected.",
          changed: "Emails that fail are now sent again on their own, and we’re told when they’re late.",
        },
        {
          date: "November 3, 2026",
          title: "Resumes didn’t finish",
          happened: "Tailored resumes stopped partway through.",
          affected: "Resumes started over about two hours in the afternoon. They could be started again, and none were charged.",
          changed: "Fixed the same day.",
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const page = inPane(canvasElement);
    await expect(page.getByText("Updated November 12, 2026")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "November 12, 2026: Emails were late" })).toBeVisible();
  },
};
