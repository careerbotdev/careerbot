import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { Terms as TermsScreen } from "./Terms";

// The terms, public to everyone at /terms. Resize the window for medium and a phone.

const meta = {
  title: "Screens/Terms",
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

export const Terms: Story = { render: () => <TermsScreen /> };
