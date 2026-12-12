import type { Command } from "@/components/CommandPalette";
import { SUPPORT } from "../site/words";

// ⌘K's Contact support, under Help: an email to careerbot.dev's people (words.SUPPORT), or on a self-hosted copy a new
// GitHub issue in a new tab.
export const CONTACT_SUPPORT: Command = {
  id: "contact-support",
  group: "Help",
  label: SUPPORT.contact.label,
  detail: SUPPORT.contact.detail,
  icon: "email",
  keywords: ["help", "support", "contact", "problem", "bug"],
  onSelect: () => {
    const { href } = SUPPORT.contact;
    if (href.startsWith("mailto:")) window.location.href = href;
    else window.open(href, "_blank", "noreferrer");
  },
};
