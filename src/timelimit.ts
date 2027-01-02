/**
 * Time limits for downloads. Without one, a source that accepts a request and never answers keeps it open for
 * minutes, and a browser only has six connections to mGuide: a few such requests and its pages stop loading.
 */

/** Longest a single download may take, in ms. Generous, because some XMLTV guides are large and slow to arrive. */
export const downloadLimitMs = 180_000;

/** fetch() that gives up after `downloadLimitMs`, the body included. */
export async function fetchInTime(url: string, init: RequestInit = {}): Promise<Response> {
    return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(downloadLimitMs) });
}

/**
 * Waits at most `ms` for `work`, then fails with `message`. The work itself goes on, so its result can still be
 * saved for the next time it's asked for.
 */
export async function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        clearTimeout(timer);
    }
}
