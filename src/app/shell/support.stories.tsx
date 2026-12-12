import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { inPane } from "../../../.storybook/storyPane";
import { Button } from "@/components/Button";
import { CommandPalette, type Command } from "@/components/CommandPalette";
import { CONTACT_SUPPORT } from "./support";

// ⌘K in the app's frame, opened: under Help, All shortcuts and Contact support, which on careerbot.dev writes to its
// people (a self-hosted copy's opens a GitHub issue instead).

const meta = { title: "Components/Command palette, Help", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const commands: Command[] = [
  { id: "go-today", group: "Go to", label: "Today", icon: "today", keys: "G then T", onSelect: () => {} },
  { id: "go-settings", group: "Go to", label: "Settings", icon: "settings", keys: "G then S", onSelect: () => {} },
  { id: "shortcuts", group: "Help", label: "All shortcuts", icon: "shortcuts", keys: "?", onSelect: () => {} },
  CONTACT_SUPPORT,
  { id: "sign-out", group: "Account", label: "Sign out", icon: "signOut", onSelect: () => {} },
];

function Palette() {
  const [open, setOpen] = useState(false);
  return (
    <div data-overlay-root className="relative flex h-[600px] transform-gpu flex-col items-start overflow-hidden p-4">
      <Button keys="⌘K" detail="Opens search and every command." note="Free" onClick={() => setOpen(true)}>
        Search or jump to
      </Button>
      <CommandPalette open={open} onOpenChange={setOpen} commands={commands} />
    </div>
  );
}

export const Help: Story = {
  render: () => <Palette />,
  play: async ({ canvasElement }) => {
    await userEvent.click(inPane(canvasElement).getByRole("button", { name: /Search or jump to/ }));
    const support = await within(document.body).findByRole("option", { name: /Contact support/ });
    await waitFor(() => expect(support).toBeVisible());
    await expect(support).toHaveTextContent("Email team@careerbot.dev");
  },
};
