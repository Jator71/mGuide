import { afterEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { getFastListings, lgScheduleToChannels, selectFastChannels, stirrEpgToChannels } from "./fast.js";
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
