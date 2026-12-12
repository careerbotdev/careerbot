"use client";

import { useMutation, useQuery } from "convex/react";
import { useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/Button";
import type { ScreenSize } from "@/components/Panes";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { readAccess } from "../connect/permissions";
import { useConfirm } from "../shell/ShellContext";
import { monthDay, SettingRow } from "./ui";

// Chats, in Settings, Connections: the address to add CareerBot at in Claude or ChatGPT (a custom connector), and each
// chat the person connected (mcpAuth.ts), with when it last read and Disconnect. Connecting itself starts in the chat
// app and comes back to /connect to allow.
export function Chats({ size }: { size: ScreenSize }) {
  const data = useQuery(api.mcpAuth.connected);
  const disconnect = useMutation(api.mcpAuth.disconnect);
  const ask = useConfirm();
  const copyLock = useRef(false);
  const [copying, setCopying] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const sized = size === "small" ? "lg" : "sm";
  if (data === undefined) return <div className="h-24 border-t" />;
  const copy = async () => {
    if (copyLock.current) return;
    copyLock.current = true;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(data.url);
      toast({ message: "Address copied", icon: "copy" });
    } catch {
      toast({ message: "Couldn’t copy the address. Select it and copy it manually.", icon: "failed" });
    } finally {
      copyLock.current = false;
      setCopying(false);
    }
  };
  const letGo = async (id: (typeof data.chats)[number]["id"], name: string) => {
    if (!(await ask({ title: `Disconnect ${name}?`, body: `${name} stops reading your CareerBot at once. What it already wrote in your chats stays there.`, confirmLabel: "Disconnect" }))) return;
    setDisconnecting(id);
    try {
      await disconnect({ id });
      toast({ message: `${name} is disconnected.`, icon: "link" });
    } catch {
      toast({ message: `Couldn’t disconnect ${name}. Try again.`, icon: "failed" });
    } finally {
      setDisconnecting(null);
    }
  };
  return (
    <>
      <SettingRow
        title="Claude and ChatGPT"
        line="In Claude, add this address under Settings, Connectors, Add custom connector. Choose what the chat can read when you connect. It can’t change anything here. To change access, disconnect and connect again."
        control={
          <Button size={sized} icon="copy" loading={copying} loadingLabel="Copying" onClick={copy} detail="Copies the address to add CareerBot at in Claude or ChatGPT." note="Free">
            Copy address
          </Button>
        }
      >
        <Text size="sm" as="div" className="font-mono break-all">
          {data.url}
        </Text>
      </SettingRow>
      {data.chats.map((c) => (
        <SettingRow
          key={c.id}
          title={c.name}
          line={`Connected ${monthDay(c.at)}${c.usedAt ? ` · last read ${monthDay(c.usedAt)}` : ""}`}
          control={
            <Button size={sized} loading={disconnecting === c.id} loadingLabel="Disconnecting" reason={disconnecting && disconnecting !== c.id ? "Wait for the other chat to disconnect." : undefined} onClick={() => void letGo(c.id, c.name)} detail="Stops this chat reading your CareerBot at once. Asks first." note="Free">
              Disconnect
            </Button>
          }
        >
          <Text size="sm">{readAccess(c.permissions)}</Text>
        </SettingRow>
      ))}
    </>
  );
}
