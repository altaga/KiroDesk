import { redirect } from "next/navigation";

import { LoginPanel } from "@/features/auth/LoginPanel";
import { accountsBootstrapped, getCurrentUser } from "@/lib/auth";

export const metadata = { title: "KiroDesk — Sovereign Kiro, controlled from anywhere" };

export default async function LoginPage() {
  if (await getCurrentUser()) {
    redirect("/");
  }
  const bootstrapped = await accountsBootstrapped();
  return <LoginPanel bootstrapped={bootstrapped} />;
}
