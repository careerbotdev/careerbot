// Every email CareerBot sends, in one layout (the Email page in Paper): the logo and name, a card with a heading, the
// words, an optional dash list and one yellow button with its address written out below, then a footer that says why
// the email came, an unsubscribe link when there is one, and Help, Privacy and Terms. Made as HTML that real email
// clients show (tables, inline styles, a 560px column that narrows on a phone, a hidden preview line, the logo as a
// PNG on the site, and dark colours where the client asks for them) and as plain text with the same words, every link
// written out. Pure, so Storybook renders the same HTML (Emails stories). Every interpolated word is escaped.

export type EmailContent = {
  subject: string;
  // Shown by inboxes after the subject; hidden in the email itself.
  preview: string;
  heading: string;
  paragraphs: string[];
  // A dash list after the paragraphs, then more paragraphs (after).
  list?: string[];
  after?: string[];
  button?: { label: string; url: string };
  // Why they got it.
  reason: string;
  unsubscribe?: { label: string; url: string };
};

export type RenderedEmail = { subject: string; html: string; text: string };

// The colours, light and dark (Email page in Paper; DESIGN.md's ink, paper and greys blended from them).
export const EMAIL_THEMES = {
  light: { page: "#F4F5F5", card: "#FFFFFF", border: "#E1E1E1", text: "#15171A", muted: "#656668", link: "#15171A" },
  dark: { page: "#15171A", card: "#25272A", border: "#3F4143", text: "#FFFFFF", muted: "#B4B5B6", link: "#FFFFFF" },
} as const;
const AMBER = "#FFBA08";
const INK = "#15171A";
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// An address as the email shows it: without https:// and a trailing slash.
export const shownUrl = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

// site: where the links in the footer and the logo point (careerbot.dev, or the deployment's own SITE_URL).
export function renderEmail(site: string, content: EmailContent): RenderedEmail {
  const base = site.replace(/\/$/, "");
  const light = EMAIL_THEMES.light;
  const dark = EMAIL_THEMES.dark;
  const footer = [
    { label: "Help", url: `${base}/docs/getting-help` },
    { label: "Privacy", url: `${base}/privacy` },
    { label: "Terms", url: `${base}/terms` },
  ];
  const e = escapeHtml;
  const text16 = `font-family:${FONT};`;
  const p = (s: string) => `<p class="cb-text" style="margin:0 0 14px;${text16}font-size:15px;line-height:22px;color:${light.text};">${e(s)}</p>`;
  const link = (l: { label: string; url: string }) => `<a href="${e(l.url)}" class="cb-link" style="color:${light.link};text-decoration:underline;">${e(l.label)}</a>`;
  const list = content.list?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">${content.list
        .map(
          (item) =>
            `<tr><td class="cb-text" valign="top" style="padding:0 8px 6px 0;${text16}font-size:15px;line-height:22px;color:${light.text};">&ndash;</td><td class="cb-text" style="padding:0 0 6px;${text16}font-size:15px;line-height:22px;color:${light.text};">${e(item)}</td></tr>`,
        )
        .join("")}</table>`
    : "";
  const button = content.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0;"><tr><td bgcolor="${AMBER}" style="background-color:${AMBER};border-radius:2px;"><a href="${e(content.button.url)}" style="display:inline-block;padding:12px 18px;${text16}font-size:15px;line-height:20px;font-weight:600;color:${INK};text-decoration:none;border-radius:2px;">${e(content.button.label)}</a></td></tr></table>` +
      `<p class="cb-muted" style="margin:12px 0 0;${text16}font-size:12px;line-height:18px;color:${light.muted};">Or open <a href="${e(content.button.url)}" class="cb-muted" style="color:${light.muted};text-decoration:underline;word-break:break-all;">${e(shownUrl(content.button.url))}</a></p>`
    : "";
  // The preview line, then filler so clients don't run the email's first words on after it.
  const preheader = `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${light.page};">${e(content.preview)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${e(content.subject)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body { margin: 0; padding: 0; width: 100%; -webkit-text-size-adjust: 100%; }
@media (max-width: 600px) {
  .cb-outer { padding: 24px 12px !important; }
  .cb-card { padding: 24px !important; }
}
@media (prefers-color-scheme: dark) {
  .cb-page { background-color: ${dark.page} !important; }
  .cb-card { background-color: ${dark.card} !important; border-color: ${dark.border} !important; }
  .cb-text { color: ${dark.text} !important; }
  .cb-muted { color: ${dark.muted} !important; }
  .cb-link { color: ${dark.link} !important; }
}
</style>
</head>
<body class="cb-page" style="margin:0;padding:0;background-color:${light.page};">
${preheader}
<table role="presentation" class="cb-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${light.page};">
<tr><td align="center" class="cb-outer" style="padding:40px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
<tr><td style="padding:0 0 20px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" style="padding:0 10px 0 0;"><img src="${e(base)}/email/logo@2x.png" width="28" height="28" alt="" style="display:block;width:28px;height:28px;border:0;border-radius:4px;"></td>
<td valign="middle" class="cb-text" style="${text16}font-size:16px;line-height:20px;font-weight:600;color:${light.text};">CareerBot</td>
</tr></table>
</td></tr>
<tr><td class="cb-card" style="background-color:${light.card};border:1px solid ${light.border};border-radius:4px;padding:32px;">
<h1 class="cb-text" style="margin:0 0 16px;${text16}font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.01em;color:${light.text};">${e(content.heading)}</h1>
${content.paragraphs.map(p).join("\n")}
${list}${(content.after ?? []).map(p).join("\n")}
${button}
</td></tr>
<tr><td class="cb-muted" style="padding:20px 0 0;${text16}font-size:12px;line-height:18px;color:${light.muted};">
<p class="cb-muted" style="margin:0 0 8px;${text16}font-size:12px;line-height:18px;color:${light.muted};">${e(content.reason)}${content.unsubscribe ? ` ${link(content.unsubscribe)}` : ""}</p>
<p class="cb-muted" style="margin:0;${text16}font-size:12px;line-height:18px;color:${light.muted};">${footer.map(link).join(" &middot; ")} &middot; CareerBot, ${e(shownUrl(base))}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const text = [
    content.heading,
    ...content.paragraphs,
    ...(content.list?.length ? [content.list.map((item) => `- ${item}`).join("\n")] : []),
    ...(content.after ?? []),
    ...(content.button ? [`${content.button.label}: ${content.button.url}`] : []),
    "--",
    content.reason,
    ...(content.unsubscribe ? [`${content.unsubscribe.label}: ${content.unsubscribe.url}`] : []),
    `${footer.map((l) => `${l.label}: ${l.url}`).join("\n")}\nCareerBot, ${shownUrl(base)}`,
  ].join("\n\n");

  return { subject: content.subject, html, text };
}
