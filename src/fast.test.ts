import { afterEach, describe, expect, it, vi } from "vitest";
import { deflateSync, gzipSync } from "node:zlib";
import {
    clearFastCache,
    fetchFastChannels,
    getFastListings,
    lgHeaders,
    lgScheduleToChannels,
    nameKey,
    parseChannelSchedule,
    parseWurlSchedule,
    selectFastChannels,
    stirrEpgToChannels,
    stripLgPrefix,
    stirrTime,
} from "./fast.js";
import { resolveListing } from "./config.js";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("lgScheduleToChannels", () => {
    it("reads channels and programmes from LG's schedule list", () => {
        const channels = lgScheduleToChannels({
            categories: [
                {
                    channels: [
                        {
                            channelId: "LG1",
                            channelName: "BBC Adventure",
                            channelNumber: "105",
                            programs: [
                                {
                                    programTitle: "Top Gear",
                                    startDateTime: "2026-12-14T01:00:00Z",
                                    endDateTime: "2026-12-14T02:00:00Z",
                                },
                                { programTitle: "Bad", startDateTime: "x", endDateTime: "y" },
                            ],
                        },
                    ],
                },
                { channels: [{ channelId: "LG1", channelName: "BBC Adventure", programs: [] }] },
            ],
        });
        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({ id: "LG1", name: "BBC Adventure", number: "105" });
        expect(channels[0]!.programmes.map((p) => p.title)).toEqual(["Top Gear"]);
    });
});

describe("LG Channels download", () => {
    const xml = (id: string) =>
        `<tv><channel id="${id}"><display-name>LiveNOW from FOX</display-name></channel>` +
        `<programme channel="${id}" start="20261219120000 +0000" stop="20261219130000 +0000"><title>News</title></programme></tv>`;

    it("sends LG's web headers and decodes the base64 + zlib answer", async () => {
        clearFastCache();
        const body = Buffer.from(
            deflateSync(
                JSON.stringify({
                    categories: [
                        { channels: [{ channelId: "foxlivenow_foxlivenow_US", channelName: "LiveNOW from FOX" }] },
                    ],
                }),
            ),
        ).toString("base64");
        const fetchMock = vi.fn(async () => new Response(body));
        vi.stubGlobal("fetch", fetchMock);
        const channels = await fetchFastChannels("lg");
        expect(channels.map((c) => c.id)).toEqual(["foxlivenow_foxlivenow_US"]);
        const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
        expect(init.headers).toMatchObject(lgHeaders);
    });

    it("falls back to the newer community copy and strips its LG_ prefix", async () => {
        clearFastCache();
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                url.includes("fast-channels")
                    ? new Response(xml("LG_foxlivenow_foxlivenow_US"))
                    : new Response("nope", { status: 403 }),
            ),
        );
        const channels = await fetchFastChannels("lg");
        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({ id: "foxlivenow_foxlivenow_US", name: "LiveNOW from FOX" });
        expect(channels[0]!.programmes).toHaveLength(1);
    });

    it("only strips a leading LG_", () => {
        const c = { name: "x", number: "", icon: "", programmes: [] };
        expect(
            stripLgPrefix([
                { ...c, id: "LG_a_US" },
                { ...c, id: "a_LG_b" },
            ]).map((x) => x.id),
        ).toEqual(["a_US", "a_LG_b"]);
    });
});

describe("stirrEpgToChannels", () => {
    it("parses Stirr's offset times and Unix fallbacks", () => {
        const [channel] = stirrEpgToChannels({
            data: {
                channels: [
                    {
                        channel_id: 42,
                        name: "Stirr Movies",
                        programs: [
                            {
                                title: "Film",
                                start_epg_time: "2026-12-13 20:00:00 -05:00",
                                end_epg_time: "2026-12-13 22:00:00 -05:00",
                            },
                            { title: "Next", start_time: 1797217200, end_time: 1797220800 },
                        ],
                    },
                ],
            },
        });
        expect(channel!.id).toBe("42");
        expect(channel!.programmes[0]!.start).toBe(Date.UTC(2026, 11, 14, 1));
        expect(channel!.programmes[1]!.start).toBe(1797217200 * 1000);
    });
});

describe("selectFastChannels", () => {
    it("matches by id, name or number and reports misses", () => {
        const channels = [
            { id: "XU513512", name: "TCL Romance", number: "", icon: "", programmes: [] },
            { id: "FA210004", name: "Tennis Channel US", number: "12", icon: "", programmes: [] },
        ];
        const { selected, unmatched } = selectFastChannels(channels, ["tcl romance", "12", "Nope"]);
        expect(selected.map((c) => c.id)).toEqual(["XU513512", "FA210004"]);
        expect(unmatched).toEqual(["Nope"]);
    });
});

describe("getFastListings", () => {
    it("reads a gzipped XMLTV URL and keeps the requested window", async () => {
        const now = Date.UTC(2026, 11, 14, 3);
        const xml = `<tv>
<channel id="c1"><display-name>Sesame Street</display-name><icon src="https://x/s.png"/></channel>
<channel id="c2"><display-name>Other</display-name></channel>
<programme start="20261214020000 +0000" stop="20261214040000 +0000" channel="c1"><title>Elmo</title><episode-num system="onscreen">S2 E5</episode-num></programme>
<programme start="20261220000000 +0000" stop="20261220010000 +0000" channel="c1"><title>Too late</title></programme>
</tv>`;
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(gzipSync(xml))),
        );
        const config = resolveListing({
            source: "xmltv",
            url: "https://example.com/epg.xml.gz",
            channels: ["Sesame Street"],
            timespan: "24",
        });
        const { channels } = await getFastListings(config, now);
        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({
            channelId: "xmltv-c1",
            callSign: "Sesame Street",
            thumbnail: "https://x/s.png",
        });
        expect(channels[0]!.events).toHaveLength(1);
        expect(channels[0]!.events[0]!.program).toMatchObject({ title: "Elmo", season: "2", episode: "5" });
    });
});

describe("Stirr", () => {
    it("lists every live channel and fetches linked schedules for ones missing from the bulk guide", async () => {
        const now = Date.UTC(2026, 11, 14, 3);
        const list = {
            videos: {
                category_videos: [
                    [
                        { videoid: "7061", title: "Wild Nature", channel_number: 223, epg_url: "" },
                        {
                            videoid: "9001",
                            title: "Wine Watches & Whiskey",
                            channel_number: "149",
                            epg_url: "//epg.example.com/wwws.json?x=1&amp;y=2",
                            square_thumbs: { "300x300": "https://img/w.png" },
                        },
                    ],
                    { videoid: "7061", title: "Wild Nature (dupe)" },
                ],
            },
        };
        const bulk = {
            data: {
                channels: [
                    {
                        channel_id: "7061",
                        name: "Wild Nature",
                        programs: [{ title: "Lions", start_time: now / 1000, end_time: now / 1000 + 3600 }],
                    },
                ],
            },
        };
        const wurl = {
            schedules: [{ id: "e1", startDateTime: new Date(now).toISOString(), durSecs: 1800 }],
            series: [
                { title: "Whiskey Tales", seasons: [{ episodes: [{ id: "e1", title: "Bourbon", description: "d" }] }] },
            ],
        };
        const fetchMock = vi.fn(async (url: string) => {
            if (url.includes("/api/videos/list")) return Response.json(list);
            if (url.includes("/api/epg")) return Response.json(bulk);
            if (url === "https://epg.example.com/wwws.json?x=1&y=2") return Response.json(wurl);
            return new Response("nope", { status: 404 });
        });
        vi.stubGlobal("fetch", fetchMock);

        const config = resolveListing({
            source: "stirr",
            channels: ["Wine Watches & Whiskey", "7061"],
            timespan: "24",
        });
        const { channels } = await getFastListings(config, now);
        expect(channels.map((c) => [c.callSign, c.channelNo, c.events.length])).toEqual([
            ["Wine Watches & Whiskey", "149", 1],
            ["Wild Nature", "223", 1],
        ]);
        expect(channels[0]!.events[0]!.program).toMatchObject({ title: "Whiskey Tales", episodeTitle: "Bourbon" });
        expect(channels[0]!.thumbnail).toBe("https://img/w.png");
    });

    it("parses Wurl schedules with movies and unknown items", () => {
        const programmes = parseWurlSchedule({
            schedules: [
                { id: 1, startDateTime: "2026-12-14T01:00:00Z", durSecs: 3600 },
                { id: "x", startDateTime: "2026-12-14T02:00:00Z", durSecs: 60 },
                { id: 2, startDateTime: "bad", durSecs: 60 },
            ],
            movies: [{ id: 1, title: { value: "Casablanca" } }],
        });
        expect(programmes.map((p) => p.title)).toEqual(["Casablanca", "x"]);
    });
});

describe("parseChannelSchedule", () => {
    it("accepts Wurl JSON wrapped in data, and XMLTV", () => {
        const json = JSON.stringify({
            data: {
                schedules: [{ id: "m", startDateTime: "2026-12-14T01:00:00Z", durSecs: 600 }],
                movies: [{ id: "m", title: "M" }],
            },
        });
        expect(parseChannelSchedule(json, { id: "1", name: "X" }).map((p) => p.title)).toEqual(["M"]);
        const xml = `<tv><channel id="abc"><display-name>Wine Watches &amp; Whiskey</display-name></channel>
<programme start="20261214010000 +0000" stop="20261214020000 +0000" channel="abc"><title>Pour</title></programme></tv>`;
        expect(parseChannelSchedule(xml, { id: "9001", name: "Wine Watches & Whiskey" }).map((p) => p.title)).toEqual([
            "Pour",
        ]);
    });
});

describe("nameKey", () => {
    it("treats spacing, punctuation and a trailing TV as the same name", () => {
        expect(nameKey("Craftsy TV")).toBe(nameKey("Craftsy"));
        expect(nameKey("CraftsyTV")).toBe(nameKey("Craftsy"));
        expect(nameKey("Wine Watches & Whiskey")).toBe(nameKey("Wine, Watches and Whiskey"));
    });
});

describe("stirrTime", () => {
    const now = Date.UTC(2026, 11, 14, 4);
    it("prefers a real Unix time, and repairs year 0000 dates", () => {
        expect(stirrTime("0000-12-14 03:00:00 +00:00", 1797217200, now)).toBe(1797217200 * 1000);
        // A dated string with an offset wins over the Unix time, as on Stirr's site.
        expect(stirrTime("2026-12-13 23:10:00 -05:00", 1797199800, now)).toBe(Date.UTC(2026, 11, 14, 4, 10));
        expect(stirrTime("0000-12-14 03:00:00 -05:00", undefined, now)).toBe(Date.UTC(2026, 11, 14, 8));
        expect(stirrTime("0000-01-01 01:00:00 +00:00", 0, now)).toBe(Date.UTC(2027, 0, 1, 1));
        expect(stirrTime("2026-12-14 03:00:00 -05:00", undefined, now)).toBe(Date.UTC(2026, 11, 14, 8));
    });
});
