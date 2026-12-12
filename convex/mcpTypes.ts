import type { Doc } from "./_generated/dataModel";

export type Permission = NonNullable<Doc<"mcpGrants">["permissions"]>[number];
export type McpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permission?: Permission;
};
export type McpResult = { text: string; data?: Record<string, unknown>; error?: true };
