"use client";

import { Authenticated } from "convex/react";
import { useParams } from "next/navigation";
import { PursuitLink } from "../PursuitLink";

export default function PursuitPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <Authenticated>
      <PursuitLink id={id} />
    </Authenticated>
  );
}
