import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { compress, takesGzip } from "./compress.js";

const request = (encodings?: string) =>
    new Request("http://mguide.test/api/shells", encodings ? { headers: { "Accept-Encoding": encodings } } : {});
const json = (text: string) => new Response(text, { status: 201, headers: { "Content-Type": "application/json" } });
const long = JSON.stringify({ channels: Array.from({ length: 500 }, (_, i) => ({ id: i, name: `Channel ${i}` })) });

describe("compressing answers", () => {
    it("knows who takes gzip", () => {
        expect(takesGzip("gzip, deflate, br")).toBe(true);
        expect(takesGzip("br;q=1.0, *;q=0.5")).toBe(true);
        expect(takesGzip("gzip;q=0, br")).toBe(false);
        expect(takesGzip("br")).toBe(false);
        expect(takesGzip(null)).toBe(false);
    });
    it("sends the same text, much smaller", async () => {
        const res = await compress(request("gzip"), json(long));
        expect(res.status).toBe(201);
        expect(res.headers.get("content-encoding")).toBe("gzip");
        const bytes = new Uint8Array(await res.arrayBuffer());
        expect(bytes.length).toBeLessThan(long.length / 4);
        expect(gunzipSync(bytes).toString()).toBe(long);
    });
    it("leaves it alone for those who don't take it, short answers and pictures", async () => {
        for (const res of [await compress(request(), json(long)), await compress(request("gzip"), json("{}"))])
            expect(res.headers.get("content-encoding")).toBeNull();
        const picture = new Response(long, { headers: { "Content-Type": "image/png" } });
        expect(await compress(request("gzip"), picture)).toBe(picture);
    });
});
