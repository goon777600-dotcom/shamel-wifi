import { afterEach, describe, expect, it, vi } from "vitest";
import { pingKeepAliveUrl, resolveKeepAliveUrl, startKeepAlive } from "./keepAlive";

describe("keepAlive", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns null in development when no URL is configured", () => {
    expect(resolveKeepAliveUrl({ NODE_ENV: "development" })).toBeNull();
  });

  it("uses RENDER_EXTERNAL_URL when available", () => {
    expect(
      resolveKeepAliveUrl({
        NODE_ENV: "production",
        RENDER_EXTERNAL_URL: "https://shamel-wifi.onrender.com/",
      })
    ).toBe("https://shamel-wifi.onrender.com/api/health");
  });

  it("falls back to default production URL in production", () => {
    expect(resolveKeepAliveUrl({ NODE_ENV: "production" })).toBe(
      "https://shamel-wifi.onrender.com/api/health"
    );
  });

  it("returns null when KEEP_ALIVE_ENABLED is false", () => {
    expect(
      resolveKeepAliveUrl({
        NODE_ENV: "production",
        RENDER_EXTERNAL_URL: "https://shamel-wifi.onrender.com",
        KEEP_ALIVE_ENABLED: "false",
      })
    ).toBeNull();
  });

  it("pings the health URL periodically when started", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const stop = startKeepAlive({
      env: { NODE_ENV: "production" },
      intervalMs: 60_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(stop).not.toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://shamel-wifi.onrender.com/api/health",
      expect.objectContaining({ method: "GET" })
    );

    stop?.();
  });

  it("handles fetch failures gracefully without throwing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    const ok = await pingKeepAliveUrl(
      "https://shamel-wifi.onrender.com/api/health",
      fetchMock as unknown as typeof fetch,
      1000
    );
    expect(ok).toBe(false);
    warnSpy.mockRestore();
  });
});
