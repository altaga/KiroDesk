import { NextRequest } from "next/server";

import { jsonBffError } from "@/lib/bff";
import { callForUser, ID_PATTERN, ok, readJsonBody, withUser } from "@/lib/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ id: string }>;
}

export function GET(request: NextRequest, { params }: Params) {
  return withUser(request, async (user) => {
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const { response, data } = await callForUser("/v1/chats/get", user, { chat_id: id });
    return response ?? ok(data);
  });
}

export function PATCH(request: NextRequest, { params }: Params) {
  return withUser(request, async (user) => {
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const body = await readJsonBody(request, ["title", "pinned", "kiro_session_id"], 4096);
    if (!body) return jsonBffError("VALIDATION_ERROR", "Invalid request body.", 422);
    const { response, data } = await callForUser("/v1/chats/update", user, { chat_id: id, ...body });
    return response ?? ok(data);
  });
}

export function DELETE(request: NextRequest, { params }: Params) {
  return withUser(request, async (user) => {
    const { id } = await params;
    if (!ID_PATTERN.test(id)) return jsonBffError("NOT_FOUND", "Not found.", 404);
    const { response, data } = await callForUser("/v1/chats/delete", user, { chat_id: id });
    return response ?? ok(data);
  });
}
