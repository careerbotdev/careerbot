"use client";

import type { ReactNode } from "react";
import { Kbd } from "./Kbd";
import { Menu, type MenuEntry } from "./Menu";
import { PaneHeader } from "./Panes";
import { Tooltip } from "./Tooltip";

// Where the open item stands in its list, for J and K.
export type ItemPosition = { at: number; of: number; onMove: (by: number) => void };

// Shared 52px top bar for an open item pane: on a phone, Back to the list (unless hidden because the parent frame
// already shows Back) and the item's ⋯ menu; beside the list, position + J/K buttons, optional pane actions, and ⋯.
export function ItemTop({
  small,
  position,
  back,
  menu,
  title,
  actions,
  keysWrap,
  hideOnSmall = false,
}: {
  small: boolean;
  position?: ItemPosition | null;
  back?: { label: string; onBack: () => void };
  menu?: MenuEntry[];
  title?: string;
  actions?: ReactNode;
  keysWrap?: (steps: ReactNode) => ReactNode;
  hideOnSmall?: boolean;
}) {
  const more = menu && menu.length > 0 ? <Menu label={title ? `More for ${title}` : "More"} title={title} items={menu} /> : null;
  if (small) {
    if (hideOnSmall) return null;
    return <PaneHeader back={back} actions={more} />;
  }
  const showKeys = position && position.at > 0;
  const steps = showKeys && (
    <>
      <Step label="Next" keys="J" onClick={() => position.onMove(1)} />
      <Step label="Previous" keys="K" onClick={() => position.onMove(-1)} />
    </>
  );
  return (
    <PaneHeader
      actions={
        <>
          {showKeys && (
            <span className="text-body-sm leading-body-sm text-muted tabular-nums">
              {position.at} of {position.of}
            </span>
          )}
          {showKeys && (keysWrap ? keysWrap(steps) : steps)}
          {actions}
          {more}
        </>
      }
    />
  );
}

function Step({ label, keys, onClick }: { label: string; keys: string; onClick: () => void }) {
  return (
    <Tooltip content={label} keys={keys}>
      <button type="button" aria-label={label} onClick={onClick} className="flex rounded-sm">
        <Kbd>{keys}</Kbd>
      </button>
    </Tooltip>
  );
}
