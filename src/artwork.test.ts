import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyGracenoteArtwork, gracenoteAlternates, gracenoteShape, pickArtwork } from "./artwork.js";
import type { GridApiResponse } from "./tvlistings.js";

describe("pickArtwork", () => {
    const candidates = [
        { url: "tile.jpg", shape: "landscape" as const },
        { url: null, shape: "landscape" as const },
        { url: "poster.jpg", shape: "portrait" as const },
    ];
    it("keeps the source order on auto", () => expect(pickArtwork(candidates)).toBe("tile.jpg"));
    it("uses the wanted shape when there is one", () => expect(pickArtwork(candidates, "portrait")).toBe("poster.jpg"));
    it("falls back to whatever exists", () =>
        expect(pickArtwork([{ url: "tile.jpg", shape: "landscape" }], "portrait")).toBe("tile.jpg"));
    it("returns null with no images", () => expect(pickArtwork([], "landscape")).toBeNull());
});

describe("Gracenote artwork", () => {
    it("reads the shape from the asset id", () => {
        expect(gracenoteShape("p30687311_b_v13_aa")).toBe("portrait");
        expect(gracenoteShape("p30687311_b_h10_ab")).toBe("landscape");
        expect(gracenoteShape("something")).toBe("unknown");
    });
    it("suggests other-shape ids, same size first", () => {
        expect(gracenoteAlternates("p1_b_v13_aa", "landscape")).toEqual(["p1_b_h13_aa", "p1_b_h9_aa"]);
        expect(gracenoteAlternates("p1_b_h10_aa", "portrait")).toEqual(["p1_b_v10_aa", "p1_b_v13_aa", "p1_b_v8_aa"]);
        expect(gracenoteAlternates("p1_b_v13_aa", "portrait")).toEqual([]);
        expect(gracenoteAlternates("p1_b_v13_aa", "auto")).toEqual([]);
    });
    it("swaps only images that exist, and remembers the answer", async () => {
        const data = {
            channels: [
                {
                    events: [
                        { thumbnail: "p1_b_h10_aa" },
                        { thumbnail: "p2_b_h10_aa" },
                        { thumbnail: "p3_b_v13_aa" },
                        { thumbnail: null },
                    ],
                },
            ],
        } as unknown as GridApiResponse;
        const asked: string[] = [];
        const check = async (url: string) => {
            asked.push(url);
            return url.includes("p1_b_v13_aa");
        };
        const cacheFile = join(mkdtempSync(join(tmpdir(), "art-")), "artwork.json");
        await applyGracenoteArtwork(data, "portrait", { check, cacheFile });
        expect(data.channels[0]!.events.map((e) => e.thumbnail)).toEqual([
            "p1_b_v13_aa",
            "p2_b_h10_aa",
            "p3_b_v13_aa",
            null,
        ]);
        expect(asked).toHaveLength(5); // p1: v10, v13 (found); p2: v10, v13, v8
        const again = {
            channels: [{ events: [{ thumbnail: "p1_b_h10_aa" }, { thumbnail: "p2_b_h10_aa" }] }],
        } as unknown as GridApiResponse;
        asked.length = 0;
        await applyGracenoteArtwork(again, "portrait", { check, cacheFile });
        expect(asked).toHaveLength(0);
        expect(again.channels[0]!.events[0]!.thumbnail).toBe("p1_b_v13_aa");
    });
});
