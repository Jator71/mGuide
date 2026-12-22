import { describe, expect, it } from "vitest";
import {
    buildShell,
    compareScores,
    fillGaps,
    findChannel,
    newShellId,
    scoreChannel,
    shellSlug,
    shiftEvents,
    type Shell,
} from "./shells.js";
import type { Channel, Event } from "./tvlistings.js";
import { buildChannelsXml } from "./xmltv.js";

const now = Date.UTC(2026, 11, 15, 12);
const h = (n: number) => new Date(now + n * 3600_000).toISOString();
const ev = (from: number, to: number, title = "Show", extra: Partial<Event["program"]> = {}, thumb?: string): Event =>
    ({
        startTime: h(from),
        endTime: h(to),
        thumbnail: thumb ?? null,
        rating: null,
        program: { title, shortDesc: null, episodeTitle: null, episode: null, season: null, ...extra },
    }) as Event;
const ch = (id: string, events: Event[], extra: Partial<Channel> = {}): Channel =>
    ({
        channelId: id,
        id,
        callSign: id,
        affiliateName: null,
        channelNo: null,
        thumbnail: null,
        events,
        ...extra,
    }) as Channel;
const shell = (mode: Shell["mode"] = "whole"): Shell => ({
    id: "bbc_adventure",
    name: "BBC Adventure",
    mode,
    locked: false,
    sources: [],
});

describe("shell ids", () => {
    it("uses the Gracenote ID, else the name slug", () => {
        expect(shellSlug("BBC Adventure")).toBe("bbc_adventure");
        expect(shellSlug("  Crime & Investigation HD! ")).toBe("crime_and_investigation_hd");
        expect(newShellId({ name: "BBC Adventure" })).toBe("bbc_adventure");
        expect(newShellId({ name: "BBC Adventure", gracenote: "123456" })).toBe("123456");
    });
});

describe("scoring", () => {
    it("counts hours from now forward, once for overlaps, and skips placeholders", () => {
        const s = scoreChannel(ch("x", [ev(-5, -1), ev(-1, 2), ev(1, 3), ev(3, 4, "x"), ev(4, 20, "Long")]), now);
        // -1..2 counts 0..2, 1..3 adds 2..3; "x" is the channel name, 16h block is filler.
        expect(s.hours).toBe(3);
        expect(s.programmes).toBe(2);
    });
    it("counts single-show channels whose programmes carry the channel name but have episode details", () => {
        const voyager = ch("Star Trek: Voyager", [
            ev(0, 1, "Star Trek: Voyager", { episodeTitle: "Caretaker", season: "1", episode: "1" }),
            ev(1, 2, "Star Trek: Voyager", { episode: "2" }),
            ev(2, 3, "Star Trek: Voyager"),
        ]);
        const s = scoreChannel(voyager, now);
        // The last entry has no episode details, so it is still filler.
        expect(s.hours).toBe(2);
        expect(s.programmes).toBe(2);
        expect(s.richness).toBeGreaterThan(0);
    });
    it("ranks by hours, then richness within an hour", () => {
        expect(
            compareScores({ hours: 50, richness: 0, programmes: 1 }, { hours: 10, richness: 9, programmes: 1 }),
        ).toBeLessThan(0);
        expect(
            compareScores({ hours: 10.5, richness: 2, programmes: 1 }, { hours: 10, richness: 6, programmes: 1 }),
        ).toBeGreaterThan(0);
    });
});

describe("buildShell", () => {
    it("writes a logo set on the shell exactly as given, and trims the source's own", () => {
        const source = ch("a", [ev(0, 5)], { thumbnail: "https://src/logo.png?w=55" });
        const xml = (s: Shell) =>
            buildChannelsXml({ channels: [buildShell(s, [{ label: "A", channel: source }], now).channel!] });
        expect(xml({ ...shell(), icon: "https://mine/logo?id=7&v=2" })).toContain(
            '<icon src="https://mine/logo?id=7&amp;v=2" />',
        );
        expect(xml(shell())).toContain('<icon src="https://src/logo.png" />');
    });
    const long = ch("pluto-1", [ev(0, 10), ev(10, 20)], { channelNo: "512", thumbnail: "logo.png" });
    const rich = ch("samsung-1", [
        ev(0, 10, "Show", { shortDesc: "A show", episodeTitle: "Pilot", episode: "1", season: "1" }, "art.jpg"),
    ]);

    it("uses a single source as is", () => {
        const { channel, result } = buildShell(shell(), [{ label: "Only", channel: rich }], now);
        expect(channel?.channelId).toBe("bbc_adventure");
        expect(channel?.events).toHaveLength(1);
        expect(result.best).toBe("Only");
    });
    it("whole mode takes the source that reaches further", () => {
        const { channel, result } = buildShell(
            shell(),
            [
                { label: "Samsung", channel: rich },
                { label: "Pluto", channel: long },
            ],
            now,
        );
        expect(result.best).toBe("Pluto");
        expect(channel?.events).toHaveLength(2);
        expect(channel?.channelNo).toBe("512");
        expect(channel?.thumbnail).toBe("logo.png");
    });
    it("whole mode takes the richer source when the timeframe is equal", () => {
        const plain = ch("p", [ev(0, 10)]);
        const { result } = buildShell(
            shell(),
            [
                { label: "Plain", channel: plain },
                { label: "Rich", channel: rich },
            ],
            now,
        );
        expect(result.best).toBe("Rich");
    });
    it("blended mode fills gaps from the other sources without overlaps", () => {
        const a = ch("a", [ev(0, 2, "A1"), ev(4, 10, "A2", { shortDesc: "d" })]);
        const b = ch("b", [ev(1, 3, "B1"), ev(2, 4, "B2"), ev(10, 11, "B3")]);
        const { channel, result } = buildShell(
            shell("blended"),
            [
                { label: "A", channel: a },
                { label: "B", channel: b },
            ],
            now,
        );
        expect(channel?.events.map((e) => e.program.title)).toEqual(["A1", "B2", "A2", "B3"]);
        expect(result.sources.find((s) => s.label === "B")).toMatchObject({ used: true, added: 2 });
    });
    it("falls back to the next source when one failed", () => {
        const { channel, result } = buildShell(
            shell(),
            [
                { label: "Broken", error: "404" },
                { label: "Backup", channel: rich },
            ],
            now,
        );
        expect(result.best).toBe("Backup");
        expect(channel).toBeDefined();
        expect(result.sources[0]).toMatchObject({ used: false, error: "404" });
    });
    it("reports an empty shell when nothing has data", () => {
        const { channel, result } = buildShell(shell(), [{ label: "Broken", error: "404" }], now);
        expect(channel).toBeUndefined();
        expect(result.error).toMatch(/no source/);
    });
});

describe("helpers", () => {
    it("shifts times by the offset", () => {
        expect(shiftEvents([ev(0, 1)], -60)[0]!.startTime).toBe(h(-1));
    });
    it("fillGaps keeps only programmes that fit in gaps", () => {
        expect(fillGaps([ev(0, 2)], [ev(1, 3), ev(2, 3)]).map((e) => e.startTime)).toEqual([h(2)]);
    });
    it("finds a channel by ID first, then by name or number", () => {
        const data = {
            channels: [
                ch("5", [], { callSign: "WABC" }),
                ch("pluto-abc", [], { callSign: "BBC Adventure", channelNo: "5" }),
            ],
        };
        expect(findChannel(data, "5")?.channelId).toBe("5");
        expect(findChannel(data, "bbc adventure")?.channelId).toBe("pluto-abc");
        expect(findChannel(data, "abc")?.channelId).toBe("pluto-abc");
        expect(findChannel(data, "nope")).toBeUndefined();
    });
});
