import type { Permission } from "../../../convex/mcpTypes";

export const basicReads = "your record, stories, goals, direction summaries and limits";
export const labels: Record<Permission, string> = {
  strategy: "Approved positioning for each direction",
  jobs: "Companies, job postings and rankings",
  pursuits: "Pursuit status and notes",
  documents: "Current resumes and cover letters",
};
export const choices = Object.keys(labels) as Permission[];

export function readAccess(permissions: Permission[]) {
  return [`Read only: ${basicReads}`, ...permissions.map((p) => labels[p])].join(" · ");
}
