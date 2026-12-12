import { useState } from "react";
import type { Permission } from "../../../convex/mcpTypes";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { Heading, Text } from "@/components/Text";
import { basicReads, choices, labels } from "./permissions";

type Props = {
  name: string;
  host: string;
  going: boolean;
  onAllow: (permissions: Permission[]) => void;
  onCancel: () => void;
};

export function Consent({ name, host, going, onAllow, onCancel }: Props) {
  const [permissions, setPermissions] = useState<Permission[]>([]);
  return (
    <div className="flex w-full max-w-[480px] flex-col gap-6 wrap-anywhere">
      <div className="flex flex-col gap-3">
        <Heading>Let {name} read your CareerBot?</Heading>
        <Text>This chat can read {basicReads}. It can’t change anything in CareerBot. Reading is free.</Text>
      </div>
      <fieldset>
        <legend className="pb-4 text-row-title leading-row-title font-medium">Also let this chat read (optional)</legend>
        <div className="flex flex-col gap-7 md:gap-4">
          {choices.map((p) => (
            <Checkbox
              key={p}
              label={labels[p]}
              checked={permissions.includes(p)}
              disabled={going}
              onChange={(on) => setPermissions((current) => on ? [...current, p] : current.filter((item) => item !== p))}
            />
          ))}
        </div>
      </fieldset>
      <Text size="sm" muted>
        You’ll return to {host}. Disconnect any time in Settings, Connections, under Chats.
      </Text>
      <div className="flex gap-2">
        <Button
          variant="primary"
          loading={going}
          loadingLabel="Connecting"
          onClick={() => onAllow(permissions)}
          detail="Lets this chat read your record, stories, goals and any extras you selected. It can’t change anything. Disconnect any time in Settings, Connections."
          note="Free"
        >
          Allow
        </Button>
        <Button onClick={onCancel} disabled={going} detail="Returns to the chat without giving it access." note="Free">
          Cancel
        </Button>
      </div>
    </div>
  );
}
