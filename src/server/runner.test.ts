import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env["DATA_DIR"] = mkdtempSync(join(tmpdir(), "mguide-"));

const runner = await import("./runner.js");
const store = await import("./store.js");
const { clearFastCache } = await import("../fast.js");

const xml = (title: string) => `<tv><channel id="c1"><display-name>One</display-name></channel>
<programme start="20261214030000 +0000" stop="20361230040000 +0000" channel="c1"><title>${title}</title></programme></tv>`;

describe("per-lineup refresh", () => {
    beforeAll(() => store.ensureDirs());
    afterEach(() => vi.unstubAllGlobals());

    const settings = store.cleanSettings({
        refreshHours: 12,
        days: 1,
        lineups: [
            { id: "a", name: "A", source: "xmltv", url: "https://a.example/a.xml", selected: ["c1"] },
            { id: "b", name: "B", source: "xmltv", url: "https://b.example/b.xml", selected: ["c1"], refreshHours: 1 },
        ] as never,
    });

    it("uses each lineup's own cadence, or the global one", () => {
        const [a, b] = settings.lineups;
        const fetchedAt = "2026-12-14T00:00:00.000Z";
        const sig = (l: typeof a) => runner.lineupSignature(l!, settings);
        expect(runner.lineupNextAt(a!, settings, { fetchedAt, ok: true, signature: sig(a) })).toBe(
            Date.parse(fetchedAt) + 12 * 3600_000,
        );
        expect(runner.lineupNextAt(b!, settings, { fetchedAt, ok: true, signature: sig(b) })).toBe(
            Date.parse(fetchedAt) + 3600_000,
        );
        // Changed ticks make it due now.
        expect(runner.lineupNextAt(a!, settings, { fetchedAt, ok: true, signature: "old" })).toBe(0);
    });

    it("checks again within the hour when the source was still preparing listings", () => {
        const [a] = settings.lineups;
        const fetchedAt = "2026-12-14T00:00:00.000Z";
        const state = { fetchedAt, ok: true, signature: runner.lineupSignature(a!, settings), incomplete: true };
        expect(runner.lineupNextAt(a!, settings, state)).toBe(Date.parse(fetchedAt) + 3600_000);
    });

    it("knows which channels a download asked for, and which of them it didn't have", async () => {
        const lineup = { ...settings.lineups[0]!, id: "gone", name: "Gone", selected: ["c1", "33.1", "WITFK"] };
        const own = store.cleanSettings({ ...settings, lineups: [lineup] });
        vi.stubGlobal("fetch", async () => new Response(xml("A1")));
        clearFastCache();
        const run = await runner.runGuide(own, {}, false, Date.UTC(2026, 11, 14, 3, 30));
        clearFastCache();
        expect(run.results[0]!.missing).toEqual(["33.1", "WITFK"]);

        const state = run.lineups!["gone"];
        expect(runner.askedFor(state, "33.1")).toBe(true);
        expect(runner.askedFor(state, "8.1")).toBe(false);
        expect(runner.askedFor(undefined, "8.1")).toBe(false);

        // Names come from the channel list, and a tick saved as a name finds its channel by ID.
        const row = (id: string, number: string, name: string) => ({
            id,
            name,
            number,
            gracenoteId: "",
            key: id,
            aliases: [name, number],
        });
        const data = { channels: [{ channelId: "xmltv-33.2", id: "33.2", events: [] }] } as never;
        const rows = [row("33.1", "33.1", "WITF"), row("33.2", "33.2", "WITFK")];
        expect(runner.missingChannels(lineup, data, state, rows)).toEqual(["c1", "33.1 WITF"]);
    });

    it("says how to sign in when a Schedules Direct lineup has no account", async () => {
        const sd = { id: "s", name: "SD", source: "schedulesdirect", lineupId: "USA-NY1-X", selected: ["1"] };
        const result = await runner.runGuide(store.cleanSettings({ lineups: [sd] as never }), {});
        expect(result.results[0]!.error).toContain("sign in");
    });

    it("downloads only due lineups and reuses the last download for the others", async () => {
        const now = Date.UTC(2026, 11, 14, 3, 30);
        const fetchMock = vi.fn(async (url: string) => new Response(xml(url.includes("a.example") ? "A1" : "B1")));
        vi.stubGlobal("fetch", fetchMock);
        const first = await runner.runGuide(settings, {}, false, now);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(first.lastOk).toBe(true);

        // Two hours later only B (1 h cadence) is due; A comes from its cached download.
        fetchMock.mockClear();
        clearFastCache();
        fetchMock.mockImplementation(async () => new Response(xml("B2")));
        const later = now + 2 * 3600_000;
        const second = await runner.runGuide(settings, first.lineups!, false, later);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(second.results.map((r) => [r.id, Boolean(r.cached)])).toEqual([
            ["a", true],
            ["b", false],
        ]);
        expect(runner.lineupHealth(second.lineups!["b"])).toBe("ok");

        // B fails twice in a row: yellow, then red.
        fetchMock.mockImplementation(async () => new Response("nope", { status: 500 }));
        clearFastCache();
        const third = await runner.runGuide(settings, second.lineups!, false, later + 2 * 3600_000);
        expect(runner.lineupHealth(third.lineups!["b"])).toBe("warn");
        clearFastCache();
        const fourth = await runner.runGuide(settings, third.lineups!, false, later + 4 * 3600_000);
        expect(runner.lineupHealth(fourth.lineups!["b"])).toBe("bad");
    });
});

describe("refresh one lineup", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("downloads only that lineup and reuses the others' saved downloads", async () => {
        const settings = store.cleanSettings({
            refreshHours: 24,
            days: 1,
            lineups: [
                { id: "r1", name: "R1", source: "xmltv", url: "https://r1.example/x.xml", selected: ["c1"] },
                { id: "r2", name: "R2", source: "xmltv", url: "https://r2.example/x.xml", selected: ["c1"] },
            ],
        });
        const now = Date.UTC(2026, 11, 14, 3, 30);
        const fetchMock = vi.fn(async () => new Response(xml("X")));
        vi.stubGlobal("fetch", fetchMock);
        const first = await runner.runGuide(settings, {}, true, now);
        fetchMock.mockClear();
        clearFastCache();
        const second = await runner.runGuide(settings, first.lineups!, true, now + 60_000, false, "r2");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String(fetchMock.mock.calls[0]![0])).toContain("r2.example");
        expect(second.results.map((r) => [r.id, Boolean(r.cached)])).toEqual([
            ["r1", true],
            ["r2", false],
        ]);
    });
});

describe("guideReach", () => {
    it("reports the furthest, typical and shortest channel", async () => {
        const { guideReach } = await import("./runner.js");
        const ch = (end: string) =>
            ({
                callSign: "X",
                events: [
                    {
                        startTime: new Date(Date.parse(end) - 3600e3).toISOString(),
                        endTime: end,
                        program: { title: "Show" },
                    },
                ],
            }) as never;
        const data = {
            channels: [
                ch("2026-12-15T00:00:00Z"),
                ch("2026-12-28T00:00:00Z"),
                ch("2026-12-16T00:00:00Z"),
                { events: [] },
            ],
        } as never;
        expect(guideReach(data)).toEqual({
            through: "2026-12-28T00:00:00.000Z",
            typical: "2026-12-16T00:00:00.000Z",
            shortest: "2026-12-15T00:00:00.000Z",
            placeholders: 0,
        });
        expect(guideReach(undefined)).toEqual({ placeholders: 0 });
    });
    it("leaves placeholder entries out of the reach", async () => {
        const { guideReach } = await import("./runner.js");
        const ev = (start: string, end: string, title: string) => ({
            startTime: start,
            endTime: end,
            program: { title },
        });
        const data = {
            channels: [
                {
                    callSign: "Pluto TV Westerns",
                    affiliateName: null,
                    events: [
                        ev("2026-12-15T23:00:00Z", "2026-12-16T00:00:00Z", "Gunsmoke"),
                        ev("2026-12-16T00:00:00Z", "2026-12-16T02:00:00Z", "Pluto TV Westerns"),
                        ev("2026-12-16T02:00:00Z", "2026-12-28T00:00:00Z", "Bonanza"),
                    ],
                },
            ],
        } as never;
        expect(guideReach(data)).toEqual({
            through: "2026-12-16T00:00:00.000Z",
            typical: "2026-12-16T00:00:00.000Z",
            shortest: "2026-12-16T00:00:00.000Z",
            padded: "2026-12-28T00:00:00.000Z",
            placeholders: 2,
        });
    });
});

describe("fillFromCache", () => {
    it("keeps cached programmes where the new download has gaps", async () => {
        const { fillFromCache } = await import("./runner.js");
        const ev = (s: string, e: string, title: string) => ({ startTime: s, endTime: e, program: { title } });
        const fresh = {
            channels: [{ channelId: "p1", events: [ev("2026-12-15T10:00:00Z", "2026-12-15T11:00:00Z", "New")] }],
        } as never;
        const cached = {
            channels: [
                {
                    channelId: "p1",
                    events: [
                        ev("2026-12-14T10:00:00Z", "2026-12-14T11:00:00Z", "Ended"),
                        ev("2026-12-15T10:30:00Z", "2026-12-15T11:30:00Z", "Overlaps"),
                        ev("2026-12-16T10:00:00Z", "2026-12-16T11:00:00Z", "Day 2"),
                    ],
                },
            ],
        } as never;
        expect(fillFromCache(fresh, cached, Date.parse("2026-12-15T09:00:00Z"))).toEqual({
            channels: 1,
            programmes: 1,
        });
        expect(
            (fresh as { channels: { events: { program: { title: string } }[] }[] }).channels[0]!.events.map(
                (e) => e.program.title,
            ),
        ).toEqual(["New", "Day 2"]);
    });
});

describe("byNumberThenName", () => {
    it("orders by channel number, numberless channels last by name", async () => {
        const { byNumberThenName } = await import("./runner.js");
        const ch = (callSign: string, channelNo: string | null) => ({ callSign, channelNo }) as never;
        const list = [ch("Zed", null), ch("Ten", "10"), ch("Two", "2.1"), ch("Alpha", null), ch("Two B", "2.2")];
        expect([...list].sort(byNumberThenName).map((c: { callSign: string }) => c.callSign)).toEqual([
            "Two",
            "Two B",
            "Ten",
            "Alpha",
            "Zed",
        ]);
    });
});

describe("tickedChannels", () => {
    const ch = (channelId: string) => ({ channelId, callSign: channelId, events: [] }) as never;
    const row = (id: string, name = id) => ({ id, name, number: "", gracenoteId: "", key: id, aliases: [name] });
    const lineup = store.cleanLineup({ id: "x", name: "X", source: "xmltv", selected: ["681", "plexkey", "BBC One"] });
    const data = { channels: [ch("681"), ch("138"), ch("plex-plexkey"), ch("bbc1"), ch("204")] };
    const rows = [row("681"), row("138", "BBC Food"), row("plexkey"), row("bbc1", "BBC One"), row("204")];

    it("keeps only ticked channels, matching IDs with or without a source prefix and ticks by name", () => {
        const ids = runner.tickedChannels(lineup, data, rows).channels.map((c) => c.channelId);
        expect(ids).toEqual(["681", "plex-plexkey", "bbc1"]);
    });
    it("leaves the download alone when there's no channel list yet", () => {
        expect(runner.tickedChannels(lineup, data, undefined).channels).toHaveLength(5);
    });
});

describe("lineupHealth", () => {
    it("is green after a check with guide data, yellow after one miss, red after two", () => {
        const at = "2026-12-17T00:00:00Z";
        expect(runner.lineupHealth(undefined)).toBeUndefined();
        expect(runner.lineupHealth({ attemptedAt: at, ok: true, misses: 0 })).toBe("ok");
        expect(runner.lineupHealth({ attemptedAt: at, ok: false, misses: 1 })).toBe("warn");
        expect(runner.lineupHealth({ attemptedAt: at, ok: false, misses: 3 })).toBe("bad");
        // Saved before v0.1.21 (no miss count): a failed last check is yellow.
        expect(runner.lineupHealth({ attemptedAt: at, ok: false })).toBe("warn");
    });
});
