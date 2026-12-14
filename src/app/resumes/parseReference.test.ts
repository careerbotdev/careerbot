import JSZip from "jszip";
import { describe, expect, test } from "vitest";
import { assemblePdfPageLines, decodePlainBytes, extractDocxXmlText, parseDocxBytes, parseReferenceFile } from "./parseReference";

describe("parseReference plain text & validation", () => {
  test("decodes UTF-8 and UTF-16 BOM, rejects binary and .doc files", async () => {
    const utf8 = new TextEncoder().encode("• Built API\r\n• Cut latency 30%");
    expect(decodePlainBytes(utf8)).toBe("- Built API\n- Cut latency 30%");

    // UTF-16 LE BOM + "Hi"
    const utf16 = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
    expect(decodePlainBytes(utf16)).toBe("Hi");

    expect(() => decodePlainBytes(new Uint8Array([0x50, 0x4b, 0x00, 0x04]))).toThrow(/plain text/i);

    const legacyDoc = new File(["hello"], "resume.doc", { type: "application/msword" });
    await expect(parseReferenceFile(legacyDoc)).rejects.toThrow(/Save it as \.docx or PDF/i);
  });
});

describe("parseReference DOCX walker", () => {
  test("reads headings, bullets, tables, and mc:Choice text boxes while skipping mc:Fallback and tracked deletions", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>EXPERIENCE</w:t></w:r></w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr>
            <w:r><w:t>Cut dispatch latency 42%</w:t></w:r>
            <w:del><w:r><w:t> OLD DELETED CLAIM</w:t></w:r></w:del>
          </w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table cell bullet &amp; metric</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <mc:AlternateContent>
            <mc:Choice><w:p><w:r><w:t>Sidebar text box once</w:t></w:r></w:p></mc:Choice>
            <mc:Fallback><w:p><w:r><w:t>Sidebar text box once</w:t></w:r></w:p></mc:Fallback>
          </mc:AlternateContent>
        </w:body>
      </w:document>`;
    const text = extractDocxXmlText(xml);
    expect(text).toContain("# EXPERIENCE");
    expect(text).toContain("- Cut dispatch latency 42%");
    expect(text).not.toContain("OLD DELETED CLAIM");
    expect(text).toContain("Table cell bullet & metric");
    expect(text.match(/Sidebar text box once/g)).toHaveLength(1);

    const zip = new JSZip();
    zip.file("word/document.xml", xml);
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const parsed = await parseDocxBytes(bytes);
    expect(parsed.text).toBe(text);
  });

  test("rejects corrupt ZIP and DTD XML", async () => {
    await expect(parseDocxBytes(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/Couldn’t open/i);
    expect(() => extractDocxXmlText("<!DOCTYPE foo><w:document/>")).toThrow(/unsupported XML/i);
  });
});

describe("assemblePdfPageLines", () => {
  test("keeps single-column reading order cleanly", () => {
    const res = assemblePdfPageLines(
      [
        { str: "Alex Rivera", x: 50, y: 750, width: 100 },
        { str: "Cut latency 40%", x: 50, y: 720, width: 120 },
      ],
      612,
    );
    expect(res.multiColumn).toBe(false);
    expect(res.lines).toEqual(["Alex Rivera", "Cut latency 40%"]);
  });

  test("detects two-column layout and reflows left column before right column", () => {
    const items = [];
    for (let i = 0; i < 8; i++) {
      const y = 700 - i * 18;
      items.push({ str: `Left line ${i + 1}`, x: 40, y, width: 140 });
      items.push({ str: `Right line ${i + 1}`, x: 330, y, width: 180 });
    }
    const res = assemblePdfPageLines(items, 612);
    expect(res.multiColumn).toBe(true);
    expect(res.lines.indexOf("Left line 8")).toBeLessThan(res.lines.indexOf("Right line 1"));
  });
});
