import { ConvexError, getConvexSize, type Value } from "convex/values";

// Keep ordinary records inline. Cut pages by actual encoded bytes as well as count: one long quote can dwarf a page.
export const INLINE_BYTES = 64 * 1024;
export function* pagesOf<T extends Value>(rows: T[], limit: number) {
  let start = 0;
  let bytes = 2;
  for (let i = 0; i < rows.length; i++) {
    const size = getConvexSize(rows[i]);
    if (i > start && (i - start === limit || bytes + size > INLINE_BYTES)) {
      yield rows.slice(start, i);
      start = i;
      bytes = 2;
    }
    bytes += size;
  }
  if (start < rows.length) yield start ? rows.slice(start) : rows;
}

// A single value may occupy a page by itself. Leave room for the workspace, owner, page key and system fields.
export function fitsPage(value: Value, message: string) {
  if (getConvexSize(value) > 1024 * 1024 - 512) throw new ConvexError(message);
}
