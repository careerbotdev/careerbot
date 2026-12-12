import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { api } from "../../../convex/_generated/api";
import { OFFERED } from "../settings/fixtures";
import { answer, StoryConvex } from "../storyConvex";
import { PricingPage as Screen } from "./Pricing";

// Pricing, public at /pricing (Website v4 — Pages, Pricing — large): the public plans, then running it yourself, with
// the top-ups and how to get in under them; large (resize for medium), on a phone, and with sign-ups open. Plans and
// joining are answered here instead of by a deployment.

const answers = (signups: "invite" | "open") => ({
  ...answer(api.plans.offered, () => OFFERED),
  ...answer(api.platform.signupMode, () => signups),
  ...answer(api.waitlist.join, () => ({ ok: true as const })),
});

const meta = {
  title: "Screens/Pricing",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true, navigation: { pathname: "/pricing" } } },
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

export const Large: Story = {
  render: () => (
    <StoryConvex answers={answers("invite")}>
      <Screen />
    </StoryConvex>
  ),
};

export const Small: Story = {
  globals: { viewport: { value: "mobile2" } },
  render: () => (
    <StoryConvex answers={answers("invite")}>
      <Screen />
    </StoryConvex>
  ),
};

export const Open: Story = {
  name: "Sign-ups open",
  render: () => (
    <StoryConvex answers={answers("open")}>
      <Screen />
    </StoryConvex>
  ),
};
