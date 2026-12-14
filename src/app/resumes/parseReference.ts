"use client";

// Client-only parser for resume style reference files (.txt, .md, .docx, .pdf). Binary files stay in the browser;
// only normalized plain text is previewed and submitted. Lazy-loads JSZip and pdfjs-dist so server/Worker bundles
// stay completely untouched.

export const REFERENCE_ACCEPT = ".pdf,.docx,.txt,.md";
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_PDF_PAGES = 20;
const MIN_CHARS_PER_PDF_PAGE = 200;

export type ParsedReference = { text: string; warning?: string };

function normalizeText(raw: string): string {
  const nfkc = raw.normalize("NFKC").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  const rejoined = nfkc.replace(/([A-Za-z]{2,})-\n([a-z]{2,})/g, "$1$2");
  const lines = rejoined.split("\n").map((line) => {
    const t = line.replace(/[ \t]+/g, " ").trim();
    if (!t) return "";
    return t.replace(/^(?:[•▪◦‣⁃●○■□◆◇★☆*]|[–—-])\s+/, "- ");
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function decodePlainBytes(bytes: Uint8Array): string {
  if (!bytes.byteLength) throw new Error("That file is empty.");
  let encoding: "utf-8" | "utf-16le" | "utf-16be" = "utf-8";
  let slice = bytes;
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf-16le";
    slice = bytes.subarray(2);
  } else if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf-16be";
    slice = bytes.subarray(2);
  } else if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    slice = bytes.subarray(3);
  } else if (bytes.includes(0)) {
    throw new Error("That doesn’t look like a plain text file. Upload a .txt, .md, .docx or .pdf file instead.");
  }
  try {
    const decoded = new TextDecoder(encoding, { fatal: true }).decode(slice);
    const text = normalizeText(decoded);
    if (!text) throw new Error("That file has no readable text.");
    return text;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("That file")) throw e;
    throw new Error("Couldn’t decode that text file. Save it as UTF-8 or paste the text instead.");
  }
}

// Pure XML walker for WordprocessingML (word/document.xml): reads paragraphs, bullet/list items, headings, table
// cells in order, and mc:Choice text boxes while skipping mc:Fallback, tracked deletions (w:del), and field codes.
export function extractDocxXmlText(xml: string): string {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("That .docx file contains unsupported XML.");
  // Strip mc:Fallback, w:del (tracked deletions), and w:instrText (field codes) cleanly before parsing blocks.
  const cleaned = xml
    .replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/gi, "")
    .replace(/<w:del\b[\s\S]*?<\/w:del>/gi, "")
    .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/gi, "");

  const decodeEntities = (s: string) =>
    s
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));

  const lines: string[] = [];
  const paraRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let m: RegExpExecArray | null;
  while ((m = paraRegex.exec(cleaned)) !== null) {
    const body = m[1];
    // Skip paragraphs that wrap an inner table-only container to avoid duplicating text boxes/cells if nested.
    const isList = /<w:numPr\b/i.test(body);
    const styleMatch = body.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
    const isHeading = !!styleMatch && /heading|title/i.test(styleMatch[1]);
    // Collect visible text runs, tabs, and explicit line breaks inside this paragraph.
    const parts: string[] = [];
    const tokenRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
    let t: RegExpExecArray | null;
    while ((t = tokenRegex.exec(body)) !== null) {
      if (t[1] !== undefined) parts.push(decodeEntities(t[1]));
      else if (/^<w:tab/i.test(t[0])) parts.push(" ");
      else parts.push("\n");
    }
    const text = parts.join("").replace(/[ \t]+/g, " ").trim();
    if (!text) continue;
    if (isList && !/^(?:[•▪◦‣⁃–—*-])\s+/.test(text)) lines.push(`- ${text}`);
    else if (isHeading && text.length <= 80) lines.push(`# ${text}`);
    else lines.push(text);
  }
  const out = normalizeText(lines.join("\n"));
  if (!out) throw new Error("Couldn’t find readable text in that Word document.");
  return out;
}

export async function parseDocxBytes(bytes: Uint8Array): Promise<ParsedReference> {
  const { default: JSZip } = await import("jszip");
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error("Couldn’t open that .docx file. Make sure it’s an unencrypted Word document or paste its text instead.");
  }
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error("That file isn’t a standard Word (.docx) document.");
  const xmlBytes = await entry.async("uint8array");
  if (xmlBytes.byteLength > MAX_XML_BYTES) {
    throw new Error("That Word document is too large to read as one resume reference.");
  }
  const xml = new TextDecoder("utf-8", { fatal: false }).decode(xmlBytes);
  return { text: extractDocxXmlText(xml) };
}

export type PdfGlyphItem = { str: string; x: number; y: number; width: number };

// Pure line-assembly + two-column gutter detector for PDF pages. Groups items by Y within tolerance, detects a
// consistent mid-page horizontal gutter across lines, and reflows left column then right column when multi-column.
export function assemblePdfPageLines(items: PdfGlyphItem[], pageWidth: number): { lines: string[]; multiColumn: boolean } {
  const clean = items.filter((i) => i.str.trim().length > 0);
  if (!clean.length) return { lines: [], multiColumn: false };

  const groupRows = (subset: PdfGlyphItem[]) => {
    const sorted = [...subset].sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: { y: number; items: PdfGlyphItem[] }[] = [];
    for (const item of sorted) {
      const existing = rows.find((r) => Math.abs(r.y - item.y) <= 3.5);
      if (existing) existing.items.push(item);
      else rows.push({ y: item.y, items: [item] });
    }
    return rows.map((r) => {
      r.items.sort((a, b) => a.x - b.x);
      let line = "";
      let prevEnd: number | null = null;
      for (const it of r.items) {
        if (prevEnd !== null && it.x - prevEnd > 2.5 && !line.endsWith(" ") && !it.str.startsWith(" ")) line += " ";
        line += it.str;
        prevEnd = it.x + Math.max(it.width, it.str.length * 3);
      }
      return { y: r.y, items: r.items, text: line.replace(/\s+/g, " ").trim() };
    });
  };

  // Detect a consistent vertical gutter between 25% and 75% of page width where >= 6 rows have a wide gap (>= 36pt).
  const allRows = groupRows(clean);
  const gutterGaps: number[] = [];
  for (const r of allRows) {
    for (let i = 0; i < r.items.length - 1; i++) {
      const leftEnd = r.items[i].x + r.items[i].width;
      const rightStart = r.items[i + 1].x;
      const mid = (leftEnd + rightStart) / 2;
      if (rightStart - leftEnd >= 36 && mid >= pageWidth * 0.25 && mid <= pageWidth * 0.75) {
        gutterGaps.push(mid);
      }
    }
  }

  if (gutterGaps.length >= 6) {
    gutterGaps.sort((a, b) => a - b);
    const gutter = gutterGaps[Math.floor(gutterGaps.length / 2)];
    const nearGutter = gutterGaps.filter((g) => Math.abs(g - gutter) <= 24).length;
    if (nearGutter >= 6) {
      const leftItems: PdfGlyphItem[] = [];
      const rightItems: PdfGlyphItem[] = [];
      const fullWidthRows: { y: number; text: string }[] = [];
      for (const r of allRows) {
        const spans = r.items.some((it) => it.x < gutter - 12 && it.x + it.width > gutter + 12);
        if (spans) {
          fullWidthRows.push({ y: r.y, text: r.text });
        } else {
          for (const it of r.items) {
            if (it.x + it.width / 2 < gutter) leftItems.push(it);
            else rightItems.push(it);
          }
        }
      }
      const leftRows = groupRows(leftItems).map((r) => r.text);
      const rightRows = groupRows(rightItems).map((r) => r.text);
      const head = fullWidthRows.map((r) => r.text);
      return { lines: [...head, ...leftRows, "", ...rightRows].filter((l, i, arr) => l || (i > 0 && arr[i - 1])), multiColumn: true };
    }
  }

  return { lines: allRows.map((r) => r.text).filter(Boolean), multiColumn: false };
}

async function parsePdfBytes(bytes: Uint8Array): Promise<ParsedReference> {
  const pdfjs = await import("pdfjs-dist");
  // Bundle the matching worker from the installed PDF.js version, served from this site.
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => {});
    const name = (e as { name?: string })?.name ?? "";
    if (/PasswordException/i.test(name)) {
      throw new Error("That PDF is password-protected. Unlock it or copy and paste its text instead.");
    }
    throw new Error("Couldn’t read that PDF. Try another file or copy and paste the text instead.");
  }
  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new Error(`That PDF has ${doc.numPages} pages (at most ${MAX_PDF_PAGES} pages). Upload one resume or paste its text.`);
    }
    const pageTexts: string[] = [];
    let multiColumn = false;
    let totalChars = 0;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfGlyphItem[] = [];
      for (const raw of content.items) {
        if (!("str" in raw) || typeof raw.str !== "string") continue;
        const tr = raw.transform as number[];
        items.push({ str: raw.str, x: tr[4] ?? 0, y: tr[5] ?? 0, width: raw.width ?? 0 });
      }
      const assembled = assemblePdfPageLines(items, viewport.width);
      if (assembled.multiColumn) multiColumn = true;
      const joined = assembled.lines.join("\n");
      totalChars += joined.replace(/\s+/g, "").length;
      if (joined) pageTexts.push(joined);
    }
    const avgChars = doc.numPages ? totalChars / doc.numPages : 0;
    if (avgChars < MIN_CHARS_PER_PDF_PAGE) {
      throw new Error("This PDF looks like a scanned image rather than selectable text. Copy and paste the text instead.");
    }
    const text = normalizeText(pageTexts.join("\n\n"));
    if (!text) throw new Error("Couldn’t find readable text in that PDF.");
    return {
      text,
      ...(multiColumn ? { warning: "This PDF has multiple columns. Check the reading order below before learning its style." } : {}),
    };
  } finally {
    await task.destroy();
  }
}

export async function parseReferenceFile(file: File): Promise<ParsedReference> {
  if (file.size === 0) throw new Error("That file is empty.");
  if (file.size > MAX_FILE_BYTES) throw new Error("That file is over 5 MB. Upload a single resume or paste its text.");
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (ext === "doc") throw new Error("Old .doc files aren’t supported. Save it as .docx or PDF, or copy and paste the text.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === "txt" || ext === "md" || ext === "markdown") return { text: decodePlainBytes(bytes) };
  if (ext === "docx") return parseDocxBytes(bytes);
  if (ext === "pdf") return parsePdfBytes(bytes);
  throw new Error("Choose a .pdf, .docx, .txt or .md file, or paste the text instead.");
}
