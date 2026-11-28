import "server-only";

import { authCall } from "@/lib/auth";

const MAX_CREDITS_PER_RUN = 100;

/**
 * Pass an SSE run stream through unchanged while summing the credits Kiro reported in the
 * terminal `result` event. The total is recorded server-side, so the browser cannot under-report.
 * It is recorded when the stream ends and also when the browser cancels it early.
 */
export function meterRunStream(
  body: ReadableStream<Uint8Array>,
  onCredits: (credits: number) => Promise<void>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let event = "";
  let credits = 0;
  let recorded = false;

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

  const record = async () => {
    if (recorded) return;
    recorded = true;
    if (buffer.length) consume(buffer.replace(/\r$/, ""));
    buffer = "";
    if (credits > 0) await onCredits(credits).catch(() => undefined);
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await record();
          controller.close();
          return;
        }
        controller.enqueue(value);
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          consume(buffer.slice(0, idx).replace(/\r$/, ""));
          buffer = buffer.slice(idx + 1);
        }
      } catch (err) {
        await record();
        controller.error(err);
      }
    },
    async cancel(reason) {
      // The browser went away: stop the upstream run, then charge what it already reported.
      await reader.cancel(reason).catch(() => undefined);
      await record();
    },
  });
}

export async function recordUsage(sessionToken: string, credits: number): Promise<void> {
  await authCall("/v1/usage/record", { credits }, "POST", sessionToken);
}

export async function usageExceeded(sessionToken: string): Promise<boolean> {
  const res = await authCall<{ exceeded: boolean }>("/v1/usage/check", {}, "POST", sessionToken);
  if (res.status !== 200 || !res.data) throw new Error("usage check failed");
  return res.data.exceeded;
}
