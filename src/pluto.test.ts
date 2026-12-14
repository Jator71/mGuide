import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListingConfig } from "./config.js";
import {
    buildBootUrl,
    getPlutoListings,
    plutoTimelineToEvent,
    selectPlutoChannels,
    type PlutoChannel,
    type PlutoTimeline,
} from "./pluto.js";
import { buildXmltv } from "./xmltv.js";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const json = (body: unknown) => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });

const channels: PlutoChannel[] = [
    { id: "c1", name: "Pluto TV Westerns", slug: "westerns", number: 520, logo: "https://img/w.png" },
    { id: "c2", name: "CSI", slug: "csi", number: 120 },
    { id: "c3", name: "Hidden", number: 0 },
];

const episodeTimeline: PlutoTimeline = {
    start: "2026-12-14T02:00:00.000Z",
    stop: "2026-12-14T02:45:00.000Z",
    title: "CSI: Crime Scene Investigation",
    episode: {
        name: "Pilot",
        description: "Grissom investigates.",
        number: 1,
        season: 1,
        rating: "TV-14",
        genre: "Crime",
        clip: { originalReleaseDate: "2000-10-06T00:00:00.000Z" },
        series: { name: "CSI", type: "tv", tile: { path: "https://img/csi.jpg" } },
    },
};

const movieTimeline: PlutoTimeline = {
    start: "2026-12-14T03:00:00.000Z",
    stop: "2026-12-14T04:30:00.000Z",
    title: "Rio Bravo",
    episode: {
        name: "Rio Bravo",
        description: "A sheriff holds a prisoner.",
        rating: "Not Rated",
        genre: "Westerns",
        clip: { originalReleaseDate: "1959-03-18T00:00:00.000Z" },
        series: { name: "Rio Bravo", type: "film" },
    },
};

const baseConfig = {
    source: "pluto",
    channels: [],
    timespan: "24",
    appendAsterisk: false,
    mediaportal: false,
    nextpvr: false,
    stationid: false,
    sortname: false,
} as unknown as ListingConfig;

describe("pluto", () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.restoreAllMocks());

    it("builds a boot URL with a device id", () => {
        const url = buildBootUrl();
        expect(url).toMatch(/^https:\/\/boot\.pluto\.tv\/v4\/start\?/);
        expect(url).toMatch(/deviceId=[0-9a-f-]{36}/);
    });

    it("selects channels by name, number or slug and hides number 0", () => {
        expect(selectPlutoChannels(channels, []).selected.map((c) => c.id)).toEqual(["c1", "c2"]);
        const { selected, unmatched } = selectPlutoChannels(channels, ["csi", "520", "Hidden"]);
        expect(selected.map((c) => c.id)).toEqual(["c1", "c2"]);
        expect(unmatched).toEqual(["Hidden"]);
    });

    it("uses the poster when portrait artwork is wanted", () => {
        const item = {
            ...episodeTimeline,
            episode: { ...episodeTimeline.episode, poster: { path: "https://img/poster.jpg" } },
        };
        expect(plutoTimelineToEvent(item, channels[1]!, "portrait")?.thumbnail).toBe("https://img/poster.jpg");
        expect(plutoTimelineToEvent(item, channels[1]!, "landscape")?.thumbnail).toBe("https://img/csi.jpg");
    });

    it("converts episodes and movies", () => {
        expect(plutoTimelineToEvent(episodeTimeline, channels[1]!)).toMatchObject({
            duration: "45",
            channelNo: "120",
            rating: "TV-14",
            thumbnail: "https://img/csi.jpg",
            program: {
                title: "CSI: Crime Scene Investigation",
                episodeTitle: "Pilot",
                season: "1",
                episode: "1",
                genres: ["crime"],
            },
        });
        expect(plutoTimelineToEvent(movieTimeline, channels[0]!)).toMatchObject({
            rating: null,
            program: { title: "Rio Bravo", episodeTitle: null, releaseYear: "1959", genres: ["westerns", "movie"] },
        });
        expect(plutoTimelineToEvent({ start: "x", stop: "y" }, channels[0]!)).toBeNull();
    });

    it("uses the current guide API with a session token", async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (url.startsWith("https://boot.pluto.tv")) return json({ sessionToken: "JWT" });
            if (url.includes("/v2/guide/channels")) {
                return json({
                    data: [
                        {
                            id: "c2",
                            name: "CSI",
                            number: 120,
                            images: [{ type: "colorLogoPNG", url: "https://img/c.png" }],
                        },
                    ],
                });
            }
            if (url.includes("/v2/guide/timelines")) {
                return json({ data: [{ channelId: "c2", timelines: [episodeTimeline, episodeTimeline] }] });
            }
            throw new Error(`unexpected ${url}`);
        });

        const data = await getPlutoListings({ ...baseConfig, channels: ["CSI"] }, new Date("2026-12-14T01:23:00Z"));

        expect(data.channels).toHaveLength(1);
        expect(data.channels[0]).toMatchObject({
            channelId: "pluto-c2",
            channelNo: "120",
            thumbnail: "https://img/c.png",
        });
        expect(data.channels[0]!.events).toHaveLength(1);
        const timelineCall = mockFetch.mock.calls.find(([u]) => (u as string).includes("timelines"))!;
        expect(timelineCall[0]).toContain("start=2026-12-14T01%3A00%3A00Z");
        expect(timelineCall[0]).toContain("duration=1440");
        expect(timelineCall[1].headers.Authorization).toBe("Bearer JWT");

        const xml = buildXmltv(data, baseConfig);
        expect(xml).toContain('<channel id="pluto-c2">');
        expect(xml).toContain("<sub-title>Pilot</sub-title>");
    });

    it("falls back to the older API when boot fails", async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (url.startsWith("https://boot.pluto.tv")) {
                return { ok: false, status: 403, statusText: "Forbidden", text: async () => "" };
            }
            if (url.startsWith("https://api.pluto.tv/v2/channels")) {
                return json([
                    {
                        _id: "c1",
                        name: "Pluto TV Westerns",
                        number: 520,
                        colorLogoPNG: { path: "https://img/w.png" },
                        timelines: [movieTimeline],
                    },
                ]);
            }
            throw new Error(`unexpected ${url}`);
        });

        const data = await getPlutoListings(baseConfig, new Date("2026-12-14T01:23:00Z"));

        expect(data.channels).toHaveLength(1);
        expect(data.channels[0]!.events[0]!.program.title).toBe("Rio Bravo");
    });
});
