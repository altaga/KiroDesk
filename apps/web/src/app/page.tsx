import { redirect } from "next/navigation";

import { DeskShell } from "@/features/desk/DeskShell";
import { getCurrentUser } from "@/lib/auth";

export default async function HomePage() {
  // Authoritative check (the middleware redirect is only a UX shortcut).
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  return <DeskShell user={user} />;
}
