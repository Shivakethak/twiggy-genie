import type { AgentEvent } from "@twiggy/shared";
import { API_URL, ApiError, getToken, notifyUnauthorized } from "./api.ts";

/** Reads a server-sent event stream over fetch, so the bearer token stays in a header. */
export async function streamEvents(path: string, opts: { body?: object; signal?: AbortSignal; onOpen?: () => void; onEvent: (e: AgentEvent) => void }) {
  const res = await fetch(API_URL + path, {
    method: opts.body ? "POST" : "GET", signal: opts.signal, cache: "no-store",
    headers: { Accept: "text/event-stream", Authorization: `Bearer ${getToken() ?? ""}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok || !res.body) {
    if (res.status === 401) notifyUnauthorized();
    const body = await res.json().catch(() => null);
    throw new ApiError(body?.error?.code ?? "STREAM_FAILED", body?.error?.message ?? "Genie could not answer just now. Try again.", res.status);
  }
  opts.onOpen?.();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value.replaceAll("\r\n", "\n");
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = "";
      const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      let payload: object;
      try { payload = JSON.parse(data.join("\n")); } catch { continue; }
      opts.onEvent({ type: event, ...payload } as AgentEvent);
    }
  }
}
