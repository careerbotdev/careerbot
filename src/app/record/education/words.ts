import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import { educationDates, educationDegree } from "../../../../convex/resumeDoc";

// Education in words: school, degree, field, dates and honors for the list and item panes.

export type Row = FunctionReturnType<typeof api.extract.items>[number];
export type EducationRow = Extract<Row, { kind: "education" }>;

export const isEducation = (r: Row): r is EducationRow => r.kind === "education";

export const ADD_EDUCATION = { detail: "Adds a school, degree or program to your record.", note: "Free" } as const;

export const degreeLine = (d: EducationRow["data"]) =>
  educationDegree({ degree: d.degree, field: d.field, honors: d.honors });

export const dateRange = (d: EducationRow["data"]) =>
  educationDates({ start: d.start ?? undefined, end: d.end ?? undefined });

export const summaryLine = (d: EducationRow["data"]) =>
  [degreeLine(d), dateRange(d), d.location].filter(Boolean).join(" · ");
