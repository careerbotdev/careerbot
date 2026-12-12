import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import type { Permission } from "../../../convex/mcpTypes";
import { Button } from "@/components/Button";
import { Text } from "@/components/Text";
import { Consent } from "./Consent";
import { readAccess } from "./permissions";

const meta = { title: "Screens/Connect" } satisfies Meta;
export default meta;

// Show what Allow would give this chat instead of leaving Storybook for the chat app.
export const Permissions: StoryObj<typeof meta> = {
  render: function Permissions() {
    const [result, setResult] = useState<Permission[] | "cancelled" | null>(null);
    return (
      <div className="mx-auto flex w-full max-w-[480px] flex-col items-start gap-4">
        {result === null ? (
          <Consent name="Claude" host="claude.ai" going={false} onAllow={setResult} onCancel={() => setResult("cancelled")} />
        ) : (
          <>
            <Text role="status">{result === "cancelled" ? "No access granted." : readAccess(result)}</Text>
            <Button onClick={() => setResult(null)}>Start again</Button>
          </>
        )}
      </div>
    );
  },
};
