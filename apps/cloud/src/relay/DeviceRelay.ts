import { getRequestId, jsonError } from "../http";

interface ProxyFrameRequest {
  id?: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * Agent -> relay frames. Classic responses arrive as one frame carrying `body`. Streamed responses
 * arrive as: a header frame with `stream: true`, any number of `chunk` frames, then `end: true`.
 */
interface ProxyFrameResponse {
  id?: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  stream?: boolean;
  chunk?: string;
  end?: boolean;
  error?: string;
}

interface PendingRequest {
  resolve: (frame: ProxyFrameResponse, readable?: ReadableStream<Uint8Array>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  writer?: WritableStreamDefaultWriter<Uint8Array>;
}

// Time allowed for the node to start answering, and the longest silence tolerated mid-stream
// (the edge API sends a keep-alive comment every ~15 s, so a real gap means a stuck node).
const HEADERS_TIMEOUT_MS = 90_000;
const STREAM_IDLE_TIMEOUT_MS = 120_000;
const encoder = new TextEncoder();

export class DeviceRelay implements DurableObject {
  private activeSocket: WebSocket | null = null;
  private pending = new Map<string, PendingRequest>();

  constructor(_state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const requestId = getRequestId(request);

    if (url.pathname === "/connect") {
      return this.handleAgentConnect(request, requestId);
    }
    if (url.pathname === "/status" && request.method === "GET") {
      const socket = this.activeSocket;
      return Response.json({ connected: socket !== null && socket.readyState === WebSocket.OPEN });
    }
    if (url.pathname === "/proxy" && request.method === "POST") {
      return this.handleProxy(request, requestId);
    }
    return jsonError("NOT_FOUND", "Unknown relay endpoint.", requestId, 404);
  }

  private handleAgentConnect(request: Request, requestId: string): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return jsonError("UPGRADE_REQUIRED", "WebSocket upgrade required.", requestId, 426);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    if (this.activeSocket) {
      try {
        this.activeSocket.close(1000, "Replaced by newer agent connection");
      } catch {
        // Ignore stale socket close error
      }
      this.rejectAllPending("Agent socket replaced");
    }

    this.activeSocket = server;

    server.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as ProxyFrameResponse;
        if (!parsed.id) {
          return;
        }
        const entry = this.pending.get(parsed.id);
        if (!entry) {
          return;
        }

        if (parsed.stream === true) {
          // Header frame of a streamed response: hand the caller a readable body right away.
          const pipe = new TransformStream<Uint8Array, Uint8Array>();
          entry.writer = pipe.writable.getWriter();
          this.armTimer(parsed.id, entry, STREAM_IDLE_TIMEOUT_MS);
          entry.resolve(parsed, pipe.readable);
          return;
        }

        if (entry.writer) {
          if (typeof parsed.chunk === "string") {
            this.armTimer(parsed.id, entry, STREAM_IDLE_TIMEOUT_MS);
            void entry.writer.write(encoder.encode(parsed.chunk)).catch(() => undefined);
          } else if (parsed.end === true) {
            clearTimeout(entry.timer);
            this.pending.delete(parsed.id);
            void (parsed.error ? entry.writer.abort(new Error(parsed.error)) : entry.writer.close()).catch(
              () => undefined,
            );
          }
          return;
        }

        clearTimeout(entry.timer);
        this.pending.delete(parsed.id);
        entry.resolve(parsed);
      } catch {
        // Ignore malformed agent message frames
      }
    });

    const cleanup = () => {
      if (this.activeSocket === server) {
        this.activeSocket = null;
      }
      this.rejectAllPending("Agent disconnected");
    };

    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);

    return new Response(null, { status: 101, webSocket: client });
  }

  private async handleProxy(request: Request, requestId: string): Promise<Response> {
    const socket = this.activeSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return jsonError(
        "DEVICE_OFFLINE",
        "Target node is not connected to the relay.",
        requestId,
        503,
        { retryable: true },
      );
    }

    let payload: ProxyFrameRequest;
    try {
      payload = (await request.json()) as ProxyFrameRequest;
    } catch {
      return jsonError("INVALID_JSON", "Invalid relay proxy payload.", requestId, 400);
    }

    const frameId = payload.id?.trim() || requestId;
    const outbound: ProxyFrameRequest = {
      id: frameId,
      method: payload.method,
      path: payload.path,
      headers: payload.headers ?? {},
      body: payload.body ?? "",
    };

    try {
      const { reply, readable } = await new Promise<{
        reply: ProxyFrameResponse;
        readable?: ReadableStream<Uint8Array>;
      }>((resolve, reject) => {
        const entry: PendingRequest = {
          resolve: (frame, stream) => resolve({ reply: frame, readable: stream }),
          reject,
          timer: setTimeout(() => undefined, 0),
        };
        this.pending.set(frameId, entry);
        this.armTimer(frameId, entry, HEADERS_TIMEOUT_MS);
        socket.send(JSON.stringify(outbound));
      });

      const status = typeof reply.status === "number" ? reply.status : 502;
      const respHeaders = new Headers();
      if (reply.headers?.["content-type"]) {
        respHeaders.set("Content-Type", reply.headers["content-type"]);
      } else {
        respHeaders.set("Content-Type", "application/json");
      }
      respHeaders.set("X-Request-Id", reply.headers?.["x-request-id"] || requestId);

      if (readable) {
        respHeaders.set("Cache-Control", "no-cache, no-transform");
        respHeaders.set("X-Accel-Buffering", "no");
        return new Response(readable, { status, headers: respHeaders });
      }
      return new Response(reply.body ?? "", { status, headers: respHeaders });
    } catch (err) {
      const code = err instanceof Error && err.message === "DEVICE_TIMEOUT" ? "DEVICE_TIMEOUT" : "DEVICE_OFFLINE";
      const status = code === "DEVICE_TIMEOUT" ? 504 : 503;
      const msg =
        code === "DEVICE_TIMEOUT"
          ? "Target node timed out before responding."
          : "Target node disconnected during request.";
      return jsonError(code, msg, requestId, status, { retryable: true });
    }
  }

  /** (Re)start the deadline for a pending request: headers wait first, then mid-stream idleness. */
  private armTimer(id: string, entry: PendingRequest, ms: number): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      this.pending.delete(id);
      if (entry.writer) {
        void entry.writer.abort(new Error("DEVICE_TIMEOUT")).catch(() => undefined);
      } else {
        entry.reject(new Error("DEVICE_TIMEOUT"));
      }
    }, ms);
  }

  private rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      if (entry.writer) {
        void entry.writer.abort(new Error(reason)).catch(() => undefined);
      } else {
        entry.reject(new Error(reason));
      }
      this.pending.delete(id);
    }
  }
}
