import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { RatingControl } from "./RatingControl";

const meta = { title: "Components/RatingControl" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

type Rating = "target" | "maybe" | "no";
const options = [
  { value: "target", label: "Target", keys: "T", good: true, detail: "Watches its roles, with earlier polling and lookalike discovery; final job ranking follows job fit." },
  { value: "maybe", label: "Maybe", keys: "M", detail: "Watches its roles too, without lowering their final job ranking." },
  { value: "no", label: "Not for me", keys: "R", detail: "Stops watching and sets it aside; learning, when enabled, steers away from similar companies." },
] as const;

function Specimen({ initial }: { initial: Rating | null }) {
  const [value, setValue] = useState<Rating | null>(initial);
  return <RatingControl label="Your rating" value={value} onChange={setValue} options={options} />;
}

// Choose one; choosing it again takes the rating off.
export const Unrated: Story = { render: () => <Specimen initial={null} /> };
export const Target: Story = { render: () => <Specimen initial="target" /> };
export const Maybe: Story = { render: () => <Specimen initial="maybe" /> };
