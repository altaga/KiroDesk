import "server-only";

import { authCall } from "@/lib/auth";

const MAX_CREDITS_PER_RUN = 100;

/**
 * Pass an SSE run stream through unchanged while summing the credits Kiro reported in the
 * terminal `result` event. The total is recorded server-side, so the browser cannot under-report.
 */
export function meterRunStream(
  body: ReadableStream<Uint8Array>,
  onCredits: (credits: number) => Promise<void>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let credits = 0;

  const consume = (line: string) => {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
      return;
    }
    if (line.startsWith("data:") && event === "result") {
      try {
        const parsed = JSON.parse(line.slice(5)) as { payload?: { credits_used?: unknown } };
        const used = parsed.payload?.credits_used;
        if (typeof used === "number" && Number.isFinite(used) && used >= 0 && used <= MAX_CREDITS_PER_RUN) {
          credits += used;
        }
      } catch {
        // Not JSON: ignore.
      }
    }
  };

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        buffer += decoder.decode(chunk, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          consume(buffer.slice(0, idx).replace(/\r$/, ""));
          buffer = buffer.slice(idx + 1);
        }
      },
      async flush() {
        if (buffer.length) consume(buffer.replace(/\r$/, ""));
        if (credits > 0) {
          await onCredits(credits).catch(() => undefined);
        }
      },
    }),
  );
}

export async function recordUsage(userId: string, credits: number): Promise<void> {
  await authCall("/v1/usage/record", { user_id: userId, credits });
}

export async function usageExceeded(userId: string): Promise<boolean> {
  const res = await authCall<{ exceeded: boolean }>("/v1/usage/check", { user_id: userId });
  if (res.status !== 200 || !res.data) throw new Error("usage check failed");
  return res.data.exceeded;
}
