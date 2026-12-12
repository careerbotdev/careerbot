// Pace sweeps at one page per second. Delay the next read, not the work already due: cancellation, disconnection
// and rate-limit wake-ups can still take effect before the next page is selected.
export const FANOUT_PAGE = 20;
export const NEXT_PAGE_MS = 1000;
