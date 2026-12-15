import { describe, expect, it } from "vitest";
import { buildSuggestions, fillShellsFromM3u, isPrivateUrl, nameKey, parseM3u } from "./suggest.js";

const m3u = `#EXTM3U
#EXTINF:-1 channel-id="54" tvg-chno="54" tvg-logo="http://192.168.0.4:5523/logos/x.png" tvc-guide-stationid="lg-channels.espn8ocho" tvg-name="ESPN 8",ESPN 8: The Ocho
http://192.168.0.4:8089/devices/ANY/channels/54/stream.mpg
#EXTINF:-1 channel-id="62" tvg-chno="62" tvg-logo="https://tmsimg.fancybits.co/assets/s121705.png?w=360" tvc-guide-stationid="121705" tvg-name="NFLDC1",NFL Channel
http://x
#EXTINF:-1 channel-id="70" tvg-chno="70" tvg-logo="http://192.168.0.4:5523/logos/y.png" tvc-guide-stationid="128066" tvg-name="LOVE",Love Nature
http://x
#EXTINF:-1 channel-id="215" tvg-chno="215" tvg-logo="https://cdn.example/l.svg" tvc-guide-stationid="215" tvg-name="Love Nature",Love Nature
http://x
`;

describe("M3U import", () => {
    it("keeps only Gracenote-ID channels and drops local-network logos", () => {
        expect(parseM3u(m3u)).toEqual([
            {
                gracenote: "121705",
                name: "NFL Channel",
                number: "62",
                logo: "https://tmsimg.fancybits.co/assets/s121705.png?w=360",
            },
            { gracenote: "128066", name: "Love Nature", number: "70" },
        ]);
    });
    it("spots private addresses", () => {
        for (const u of [
            "http://192.168.0.4/x",
            "http://10.1.2.3/x",
            "http://172.20.0.1/x",
            "http://localhost/x",
            "http://nas.local/x",
        ])
            expect(isPrivateUrl(u)).toBe(true);
        expect(isPrivateUrl("https://res.cloudinary.com/x.png")).toBe(false);
    });
    it("fills empty number and logo on unlocked shells only", () => {
        const shells = [
            { id: "128066", name: "Love Nature", mode: "whole", locked: false, sources: [] },
            { id: "121705", name: "NFL", mode: "whole", locked: true, sources: [] },
        ] as never[];
        expect(fillShellsFromM3u(shells, parseM3u(m3u))).toBe(1);
        expect(shells[0]).toMatchObject({ number: "70" });
    });
});

describe("suggestions", () => {
    const lineups = [
        {
            id: "g",
            name: "Philo",
            source: "gracenote",
            channels: [{ id: "121705", name: "NFL Network HD", number: "62", gracenoteId: "121705" }],
        },
        {
            id: "p",
            name: "Plex",
            source: "plex",
            channels: [
                { id: "a1", name: "BBC Food", number: "", gracenoteId: "" },
                { id: "a2", name: "NFL Network", number: "", gracenoteId: "" },
            ],
        },
        {
            id: "x",
            name: "Xumo Play",
            source: "xumo",
            channels: [{ id: "99", name: "BBC Food HD", number: "", gracenoteId: "" }],
        },
    ];
    it("groups the same channel across lineups and skips what shells already cover", () => {
        expect(nameKey("BBC Food HD")).toBe(nameKey("bbc-food"));
        const list = buildSuggestions(lineups, [], [
            { id: "x", name: "Something", mode: "whole", locked: false, sources: [] },
        ] as never);
        expect(list.map((s) => [s.name, s.id, s.match, s.sources.length])).toEqual([
            ["BBC Food", "bbc_food", "name", 2],
            ["NFL Network HD", "121705", "gracenote", 2],
        ]);
        const covered = buildSuggestions(lineups, [], [
            { id: "120076", name: "BBC Food", mode: "whole", locked: false, sources: [] },
        ] as never);
        expect(covered.map((s) => s.name)).toEqual(["NFL Network HD"]);
    });
    it("adds M3U channels with their number and logo", () => {
        const list = buildSuggestions(lineups, parseM3u(m3u), []);
        expect(list.find((s) => s.gracenote === "121705")).toMatchObject({
            name: "NFL Channel",
            number: "62",
            match: "gracenote",
        });
        expect(list.find((s) => s.gracenote === "128066")).toMatchObject({ name: "Love Nature", sources: [] });
    });
});
