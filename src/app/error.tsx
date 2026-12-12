"use client";

import { Recovery } from "./Recovery";

export default function PageError({ retry }: { retry: () => void }) {
  return <Recovery retry={retry} />;
}
