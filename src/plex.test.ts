import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListingConfig } from "./config.js";
import {
    fetchPlexChannels,
    getPlexListings,
    getPlexToken,
    parseAuthToken,
    plexMetadataToEvents,
    selectPlexChannels,
    type PlexChannel,
} from "./plex.js";
import { buildXmltv } from "./xmltv.js";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const channels: PlexChannel[] = [
    { gridKey: "abc", title: "24 Hour Free Movies", thumb: "https://img/1.png" },
    { gridKey: "def", title: "Heartland" },
    { gridKey: "ghi", title: "Classic TV" },
];

const metadata = [
    {
        type: "episode",
        title: "Riders on the Storm",
        grandparentTitle: "Heartland",
        summary: "Amy helps.",
        contentRating: "TV-PG",
        originallyAvailableAt: "2015-02-22T00:00:00Z",
        parentIndex: 8,
        index: 14,
        thumb: "https://img/ep.jpg",
        Genre: [{ tag: "Drama" }],
        Media: [
            { beginsAt: 1700007200, endsAt: 1700009000 },
            { beginsAt: 1700000000, endsAt: 1700001800 },
            { beginsAt: 1700001800, endsAt: 1700003600 },
        ],
    },
    {
        type: "movie",
        title: "Some Movie",
        year: 1999,
        Media: [{ beginsAt: 1700010000, endsAt: 1700016000, premiere: true }],
    },
];

const baseConfig = {
    source: "plex",
    channels: [],
    timespan: "24",
    plexToken: "TOKEN",
    appendAsterisk: false,
    mediaportal: false,
    nextpvr: false,
    stationid: false,
    sortname: false,
} as unknown as ListingConfig;

const json = (body: unknown) => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });

describe("plex", () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.restoreAllMocks());

    it("selects channels by title or grid key", () => {
        const { selected, unmatched } = selectPlexChannels(channels, ["heartland", "ghi", "missing"]);
        expect(selected.map((c) => c.gridKey)).toEqual(["def", "ghi"]);
        expect(unmatched).toEqual(["missing"]);
        expect(selectPlexChannels(channels, []).selected).toHaveLength(3);
    });

    it("converts metadata to events, joining back-to-back airings", () => {
        const events = plexMetadataToEvents(metadata, channels[1]!);
        expect(events).toHaveLength(3);
        expect(events[0]).toMatchObject({
            startTime: new Date(1700000000 * 1000).toISOString(),
            endTime: new Date(1700003600 * 1000).toISOString(),
            duration: "60",
            rating: "TV-PG",
            program: { title: "Heartland", episodeTitle: "Riders on the Storm", season: "8", episode: "14" },
        });
        expect(events[2]).toMatchObject({
            flag: ["Premiere"],
            program: { title: "Some Movie", releaseYear: "1999", episode: null, genres: ["movie"] },
        });
    });

    it("uses the configured token without asking Plex", async () => {
        expect(await getPlexToken({ plexToken: "MINE" })).toBe("MINE");
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it("gets an anonymous token when none is configured", async () => {
        mockFetch.mockResolvedValueOnce(json({ authToken: "ANON" }));
        expect(await getPlexToken({})).toBe("ANON");
        expect(mockFetch.mock.calls[0]![1]).toMatchObject({ method: "POST" });
    });

    it("explains how to set a token when the anonymous one fails", async () => {
        mockFetch.mockResolvedValueOnce({ ok: false, status: 401, statusText: "Unauthorized", text: async () => "" });
        await expect(getPlexToken({})).rejects.toThrow(/PLEX_TOKEN/);
    });

    it("builds XMLTV for the selected channels", async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (url.includes("/lineups/plex/channels")) {
                return json({ MediaContainer: { Channel: channels } });
            }
            return json({ MediaContainer: { Metadata: metadata } });
        });

        const data = await getPlexListings({ ...baseConfig, channels: ["Heartland"] }, new Date(1700000000 * 1000));

        expect(data.channels).toHaveLength(1);
        expect(data.channels[0]).toMatchObject({ channelId: "plex-def", callSign: "Heartland" });
        expect(data.channels[0]!.events).toHaveLength(3);
        const gridUrl = mockFetch.mock.calls[1]![0] as string;
        expect(gridUrl).toContain("channelGridKey=def");
        expect(gridUrl).toContain("date=2023-11-14");

        const xml = buildXmltv(data, baseConfig);
        expect(xml).toContain('<channel id="plex-def">');
        expect(xml).toContain("<title>Heartland</title>");
        expect(xml).toContain("<sub-title>Riders on the Storm</sub-title>");
        expect(xml).toContain('<icon src="https://img/ep.jpg" />');
    });

    it("reads the anonymous token from JSON or XML", () => {
        expect(parseAuthToken('{"authToken":"J"}')).toBe("J");
        expect(parseAuthToken('<user id="1" authToken="X1" />')).toBe("X1");
        expect(parseAuthToken("nothing")).toBeUndefined();
    });

    it("asks clients.plex.tv for the anonymous token with Plex web parameters", async () => {
        mockFetch.mockResolvedValueOnce(json({ authToken: "ANON" }));
        await getPlexToken({});
        const url = mockFetch.mock.calls[0]![0] as string;
        expect(url).toMatch(/^https:\/\/clients\.plex\.tv\/api\/v2\/users\/anonymous\?/);
        expect(url).toContain("X-Plex-Client-Identifier=");
        expect(url).toContain("X-Plex-Product=Plex+Web");
    });

    it("walks genres when the unfiltered channel list is empty", async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (url.includes("/lineups/plex/channels") && url.includes("genre=news")) {
                return json({ MediaContainer: { Channel: [channels[0], channels[1]] } });
            }
            if (url.includes("/lineups/plex/channels") && url.includes("genre=movies")) {
                return json({ MediaContainer: { Channel: [channels[1], channels[2]] } });
            }
            if (url.includes("/lineups/plex/channels")) {
                return json({ MediaContainer: { Channel: [] } });
            }
            return json({
                MediaProvider: { Feature: [{ GridChannelFilter: [{ identifier: "news" }, { identifier: "movies" }] }] },
            });
        });

        const result = await fetchPlexChannels("T");
        expect(result.map((c) => c.gridKey)).toEqual(["abc", "def", "ghi"]);
    });
});
