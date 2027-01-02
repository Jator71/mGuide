/**
 * Compresses what the admin page loads. The channel lists are megabytes of text, which takes many seconds over a
 * slow connection such as a VPN, and about a tenth of that compressed.
 */
import { gzipSync } from "node:zlib";

/** Smaller answers fit in a packet or two anyway. */
const worthIt = 1400;

/** Whether the request takes gzip: named, or "*", and not refused with q=0. */
export function takesGzip(header: string | null): boolean {
    return (header ?? "").split(",").some((part) => {
        const [name, ...options] = part.split(";").map((s) => s.trim().toLowerCase());
        return (name === "gzip" || name === "*") && !options.some((o) => /^q=0(\.0*)?$/.test(o));
    });
}

/** The same answer, compressed when the browser takes it and it is text worth compressing. */
export async function compress(req: Request, res: Response): Promise<Response> {
    if (!/^(application\/json|text\/html)/.test(res.headers.get("content-type") ?? "")) return res;
    const headers = new Headers(res.headers);
    headers.set("Vary", "Accept-Encoding");
    const body = new Uint8Array(await res.arrayBuffer());
    const init = { status: res.status, statusText: res.statusText, headers };
    if (body.length < worthIt || !takesGzip(req.headers.get("accept-encoding"))) return new Response(body, init);
    headers.set("Content-Encoding", "gzip");
    return new Response(gzipSync(body), init);
}
