import { ConvexError, v } from "convex/values";
import { mutation } from "./functions";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { syncSoon } from "./driveSoon";

// Education: degrees, schools and programs, either read from their stories or added directly on the record.
// A direct entry is approved as given; Remove and Restore go through extract.review like roles and breaks.

const DATE = /^\d{4}(?:-(0[1-9]|1[0-2]))?$/;
const fields = {
  school: v.string(),
  degree: v.optional(v.string()),
  field: v.optional(v.string()),
  location: v.optional(v.string()),
  start: v.optional(v.string()),
  end: v.optional(v.string()),
  honors: v.optional(v.string()),
};

function clean(args: { school: string; degree?: string; field?: string; location?: string; start?: string; end?: string; honors?: string }) {
  const school = args.school.trim();
  if (!school) throw new ConvexError("Enter the school or institution.");
  const start = args.start?.trim() || null;
  const end = args.end?.trim() || null;
  if ((start && !DATE.test(start)) || (end && !DATE.test(end))) throw new ConvexError("Give dates as YYYY or YYYY-MM.");
  if (start && end && end < start) throw new ConvexError("The end comes before the start.");
  const degree = args.degree?.trim();
  const field = args.field?.trim();
  const location = args.location?.trim() || null;
  const honors = args.honors?.trim();
  return {
    school,
    ...(degree ? { degree } : {}),
    ...(field ? { field } : {}),
    ...(location ? { location } : {}),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(honors ? { honors } : {}),
  };
}

export const add = mutation({
  args: fields,
  handler: async (ctx, args) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const data = clean(args);
    await syncSoon(ctx, workspaceId);
    return ctx.db.insert("items", { workspaceId, kind: "education", status: "approved", data, sources: [], at: Date.now() });
  },
});

export const edit = mutation({
  args: { id: v.id("items"), ...fields },
  handler: async (ctx, { id, ...args }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const item = await getInWorkspace(ctx, workspaceId, id);
    if (!item || item.kind !== "education") throw new Error("Not found.");
    const next = clean(args);
    await ctx.db.patch(id, {
      data: {
        ...next,
        edited: true,
        ...(item.data.rejectedBecause !== undefined ? { rejectedBecause: item.data.rejectedBecause } : {}),
      },
    });
    await syncSoon(ctx, workspaceId);
  },
});
