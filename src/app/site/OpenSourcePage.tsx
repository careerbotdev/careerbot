"use client";

import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Closing } from "./Closing";
import { Compare } from "./Compare";
import { Licence } from "./Licence";
import { Needs } from "./Needs";
import { PageHeader } from "./PageHeader";
import { SiteFrame } from "./SiteFrame";
import { OPEN_SOURCE } from "./words";

// Open source (Website v4 — Pages, Open source), public at /open-source: the page's heading, the licence and the way to
// the source, what you need to run it, how it differs from the hosted version, and the close.
export function OpenSourcePage() {
  const [joined, setJoined] = useState(false);
  const open = useQuery(api.platform.signupMode) === "open";
  return (
    <SiteFrame form="closing" joined={joined} open={open}>
      <PageHeader heading={OPEN_SOURCE.heading} sub={OPEN_SOURCE.sub} />
      <Licence />
      <Needs />
      <Compare open={open} />
      <Closing
        own
        open={open}
        source="open-source-closing"
        heading={open ? "Ready to use the hosted version?" : OPEN_SOURCE.closing.heading}
        cta={OPEN_SOURCE.closing.cta}
        joined={joined}
        onJoined={() => setJoined(true)}
      />
    </SiteFrame>
  );
}
