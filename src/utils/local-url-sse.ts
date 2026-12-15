// SSE parser: handles chunk boundaries, CR/LF/CRLF and multiline data fields.
export async function readExisted(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let line = "";
  let data: string[] = [];
  let afterCR = false;
  let eventSize = 0;
  function finishLine() {
    const current = line;
    line = "";
    if (current === "") {
      const payload = data.join("\n");
      data = [];
      eventSize = 0;
      if (!payload) return;
      let parsed;
      try { parsed = JSON.parse(payload); } catch { return; }
      if (typeof parsed?.existed === "boolean") return parsed.existed;
    } else if (current === "data" || current.startsWith("data:")) {
      data.push(current === "data" ? "" : current.slice(5).replace(/^ /, ""));
    }
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE завершён без existed: true/false");
      for (const char of decoder.decode(value, { stream: true })) {
        if (afterCR && char === "\n") { afterCR = false; continue; }
        afterCR = false;
        if (++eventSize > 65536) throw new Error("Слишком большое событие SSE");
        if (char === "\r" || char === "\n") {
          const result = finishLine();
          afterCR = char === "\r";
          if (typeof result === "boolean") return result;
        } else {
          line += char;
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function checkUrl(url: string, port: number, { signal, timeoutMs = 5000 }: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("config.json: port должен быть целым числом от 1 до 65535");
  }
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Тайм-аут SSE (5 сек)")), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/obsidian`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
      body: JSON.stringify({ url }),
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error"
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
      throw new Error("Сервер должен вернуть Content-Type: text/event-stream");
    }
    if (!response.body) throw new Error("Пустой ответ сервера");
    return await readExisted(response.body);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    controller.abort();
  }
}
