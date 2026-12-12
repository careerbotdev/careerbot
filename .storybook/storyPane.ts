import { within } from "storybook/test";

// Storybook's default view shows a story twice, light then dark (.storybook/preview.tsx marks each copy
// data-story-pane). A play acts on the first copy; menus, sheets and toasts open over the whole page (document.body).
export const firstPane = (canvas: HTMLElement) => canvas.querySelector<HTMLElement>("[data-story-pane]") ?? canvas;

// Queries scoped to the first copy.
export const inPane = (canvas: HTMLElement) => within(firstPane(canvas));
