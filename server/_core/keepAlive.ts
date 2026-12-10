const DEFAULT_PRODUCTION_URL = "https://shamel-wifi.onrender.com";
const DEFAULT_INTERVAL_MS = 8 * 60 * 1000; // 8 minutes (safely below Render's 15-minute idle timeout)
const DEFAULT_TIMEOUT_MS = 15_000;

export function resolveKeepAliveUrl(
  env: Record<string, string | undefined> = process.env
): string | null {
  if (env.KEEP_ALIVE_ENABLED === "false") {
    return null;
  }

  const configured =
    env.KEEP_ALIVE_URL?.trim() ||
    env.RENDER_EXTERNAL_URL?.trim() ||
    (env.NODE_ENV === "production" ? DEFAULT_PRODUCTION_URL : "");

  if (!configured) {
    return null;
  }

  const normalized = configured.replace(/\/+$/, "");
  if (normalized.endsWith("/api/health")) {
    return normalized;
  }
  return `${normalized}/api/health`;
}

export async function pingKeepAliveUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        "user-agent": "shamel-keep-alive/1.0",
        "cache-control": "no-cache",
      },
      signal: controller.signal,
    });
    return response.ok;
  } catch (error) {
    console.warn("[KeepAlive] Ping failed:", error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export function startKeepAlive(options?: {
  env?: Record<string, string | undefined>;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
}): (() => void) | null {
  const url = resolveKeepAliveUrl(options?.env ?? process.env);
  if (!url) {
    return null;
  }

  const intervalMs = options?.intervalMs ?? DEFAULT_INTERVAL_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;

  console.log(`[KeepAlive] Active: pinging ${url} every ${Math.round(intervalMs / 60000)} minutes`);

  const timer = setInterval(() => {
    void pingKeepAliveUrl(url, fetchImpl);
  }, intervalMs);

  timer.unref?.();

  return () => {
    clearInterval(timer);
  };
}
