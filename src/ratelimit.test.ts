import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithBackoff, resetRateLimits, retryAfterMs } from "./ratelimit.js";

describe("fetchWithBackoff", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        resetRateLimits();
    });
    it("reads Retry-After in seconds or as a date", () => {
        expect(retryAfterMs("3")).toBe(3000);
        expect(retryAfterMs(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
        expect(retryAfterMs(null)).toBeUndefined();
    });
    it("waits and retries after a 429", async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(new Response("slow down", { status: 429, headers: { "Retry-After": "0" } }))
            .mockResolvedValueOnce(new Response("ok"));
        vi.stubGlobal("fetch", fetchMock);
        const res = await fetchWithBackoff("https://epg.example/grid", {}, { baseDelayMs: 1 });
        expect(await res.text()).toBe("ok");
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    it("gives up after the retries and returns the last answer", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("no", { status: 429 })),
        );
        const res = await fetchWithBackoff("https://epg.example/grid", {}, { retries: 2, baseDelayMs: 1 });
        expect(res.status).toBe(429);
    });
});
