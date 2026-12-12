import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";
import { inPane } from "../../../.storybook/storyPane";
import { SiteFooter } from "./SiteFooter";

// The public pages' footer, on a large screen (resize for medium) and on a phone. It spans the page, so it sits in the
// frame the way the page holds it.

const meta = {
  title: "Site/Parts/Footer",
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

// Help: the docs' Getting help page and careerbot.dev's status.
export const Large: Story = {
  render: () => <SiteFooter />,
  play: async ({ canvasElement }) => {
    const footer = inPane(canvasElement);
    await expect(footer.getByRole("link", { name: "Get help" })).toHaveAttribute("href", "/docs/getting-help");
    await expect(footer.getByRole("link", { name: "Status" })).toHaveAttribute("href", "/status");
  },
};
export const Phone: Story = { globals: { viewport: { value: "mobile2" } }, render: () => <SiteFooter /> };
