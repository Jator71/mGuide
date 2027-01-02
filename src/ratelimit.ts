/**
 * Polite fetching for guide APIs that rate-limit (Plex's EPG, Gracenote): requests to one host are spaced out,
 * and a 429 pauses every request to that host (honouring Retry-After) before retrying.
 */
import { fetchInTime } from "./timelimit.js";

interface Gate {
    /** Earliest time the next request may start. */
    nextAt: number;
}

const gates = new Map<string, Gate>();

export interface BackoffOptions {
    /** Minimum gap between requests to the same host, in ms. */
    spacingMs?: number;
    /** Retries after a 429 (or 503). */
    retries?: number;
    /** First wait when the server gives no Retry-After, in ms; doubles each retry. */
    baseDelayMs?: number;
    /** Longest single wait, in ms. */
    maxDelayMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Retry-After in ms (seconds or an HTTP date), or undefined. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
    if (!value) return undefined;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Forgets the per-host pacing (tests). */
export function resetRateLimits(): void {
    gates.clear();
}

export async function fetchWithBackoff(
    url: string,
    init: RequestInit = {},
    options: BackoffOptions = {},
): Promise<Response> {
    const { spacingMs = 0, retries = 4, baseDelayMs = 2000, maxDelayMs = 60_000 } = options;
    let host = "";
    try {
        host = new URL(url).host;
    } catch {
        // leave unpaced
    }
    const gate = gates.get(host) ?? { nextAt: 0 };
    gates.set(host, gate);

    for (let attempt = 0; ; attempt++) {
        // Take a slot: wait until the host's gate opens, then push it forward for the next caller.
        const wait = gate.nextAt - Date.now();
        gate.nextAt = Math.max(gate.nextAt, Date.now()) + spacingMs;
        if (wait > 0) await sleep(wait);

        const response = await fetchInTime(url, init);
        const limited = response.status === 429 || response.status === 503;
        if (!limited || attempt >= retries) return response;

        const delay = Math.min(
            maxDelayMs,
            retryAfterMs(response.headers?.get?.("retry-after")) ?? baseDelayMs * 2 ** attempt,
        );
        // Everyone waiting on this host waits too, so a burst doesn't keep hitting the limit.
        gate.nextAt = Math.max(gate.nextAt, Date.now() + delay);
        console.warn(
            `${host}: rate limited (${response.status}), waiting ${Math.round(delay / 1000)}s before retry ${attempt + 1}/${retries}`,
        );
    }
}
