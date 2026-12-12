import { redirect } from "next/navigation";

// Admin moved into Settings, as CareerBot's operator sections (People first).
export default function AdminPage() {
  redirect("/settings?section=people");
}
