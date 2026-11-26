import { NextRequest } from "next/server";

import { jsonBffError } from "@/lib/bff";
import { callForUser, ID_PATTERN, ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withUser(request, async (user) => {
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const body = await readJsonBody(request, ["turns", "kiro_session_id", "agent", "mode", "model", "mcp_servers"], 262_144);
    if (!body) return jsonBffError("VALIDATION_ERROR", "Invalid request body.", 422);
    const { response, data } = await callForUser("/v1/chats/turns", user, { chat_id: id, ...body });
    return response ?? ok(data, 201);
  });
}
