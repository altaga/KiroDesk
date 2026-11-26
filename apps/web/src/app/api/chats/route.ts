import { NextRequest } from "next/server";

import { jsonBffError } from "@/lib/bff";
import { callForUser, ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return withUser(request, async (user) => {
    const { response, data } = await callForUser<{ chats: unknown[] }>("/v1/chats/list", user);
    return response ?? ok(data);
  });
}

export function POST(request: NextRequest) {
  return withUser(request, async (user) => {
    const body = await readJsonBody(request, ["title", "agent", "mode", "model", "mcp_servers", "board_id", "project"], 8192);
    if (!body) return jsonBffError("VALIDATION_ERROR", "Invalid request body.", 422);
    const { response, data } = await callForUser("/v1/chats/create", user, body);
    return response ?? ok(data, 201);
  });
}
