#!/usr/bin/env node
/**
 * Creates the workspace owner account with a random password that only you ever see.
 *
 *   node scripts/create-owner.mjs --email you@example.com --code KD-SETUP-XXXXX-XXXXX-XXXXX-XXXXX
 *
 * - The password is generated here with a cryptographic RNG and is never printed.
 * - It is saved to ~/kirodesk-owner-password.txt (outside the repository, owner-only) and copied
 *   to the clipboard so you can paste it into the sign-in form. Move it to your password manager
 *   and delete the file afterwards.
 * - Works once: after the first owner exists, the setup code no longer creates accounts.
 */
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const email = arg("email").trim().toLowerCase();
const code = (arg("code") || process.env.KD_SETUP_CODE || "").trim();
const base = (arg("url") || "https://kirodesk.vercel.app").replace(/\/+$/, "");

if (!email || !code) {
  console.error("Usage: node scripts/create-owner.mjs --email you@example.com --code <setup code> [--url https://...]");
  process.exit(2);
}

const target = join(homedir(), "kirodesk-owner-password.txt");
if (existsSync(target)) {
  console.error(`Refusing to overwrite ${target}. Move or delete it first.`);
  process.exit(2);
}

const password = randomBytes(18).toString("base64url"); // 24 chars, ~144 bits

const res = await fetch(`${base}/api/auth/register`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit", Origin: base },
  body: JSON.stringify({ email, password, bootstrap_code: code }),
}).catch((err) => {
  console.error(`Could not reach ${base}: ${err.message}`);
  process.exit(1);
});

const body = await res.json().catch(() => null);
if (res.status !== 201 || !body?.ok) {
  console.error(`Account was NOT created (HTTP ${res.status}): ${body?.error?.message ?? "unexpected response"}`);
  process.exit(1);
}

writeFileSync(target, `email: ${email}\npassword: ${password}\nsite: ${base}\n`, { mode: 0o600 });
try {
  chmodSync(target, 0o600);
} catch {
  /* best effort on Windows */
}

const clip = platform() === "win32" ? ["clip", []] : platform() === "darwin" ? ["pbcopy", []] : ["xclip", ["-selection", "clipboard"]];
const copied = spawnSync(clip[0], clip[1], { input: password }).status === 0;

console.log(`Owner account created for ${email}.`);
console.log(`Password saved to ${target}${copied ? " and copied to your clipboard" : ""}.`);
console.log("Sign in at " + base + ", then move the password to your password manager and delete the file.");
