import { describe, expect, it } from "vitest";
import type { Shell } from "../shells.js";
import { applyMcast, auditMcast, mcastPlaylistUrl, parseMcastM3u } from "./mcast.js";
import { parseShells, serializeShells } from "./shellstore.js";

const m3u = `#EXTM3U url-tvg="http://192.168.0.4:5589/guide.xml"
#EXTINF:-1 channel-id="espn" channel-number="206" group-title="mCast" tvg-logo="http://192.168.0.4:5589/logos/espn.png" tvg-id="espn" tvg-name="ESPN" tvc-guide-stationid="32645",ESPN
http://192.168.0.4:5589/hls/espn/stream.m3u8
#EXTINF:-1 channel-id="fruit-lane-3" channel-number="903" tvg-name="Fruit Lane 3" tvc-guide-stationid="lane.3",Fruit Lane 3
http://x
#EXTINF:-1 channel-id="bbc-travel" tvg-name="BBC Travel" tvc-guide-stationid="124238",BBC Travel
http://x
#EXTINF:-1 channel-id="love-nature" channel-number="70" tvc-guide-stationid="128066",Love Nature
http://x
`;

const shell = (s: Partial<Shell>): Shell => ({
    id: "",
    name: "",
    mode: "whole",
    locked: false,
    sources: [{ lineup: "L", channel: "1" }],
    ...s,
});

describe("mCast audit", () => {
    it("builds the playlist URL from an address", () => {
        expect(mcastPlaylistUrl("http://192.168.0.4:5589")).toBe("http://192.168.0.4:5589/playlist");
        expect(mcastPlaylistUrl("192.168.0.4:5589/")).toBe("http://192.168.0.4:5589/playlist");
        expect(mcastPlaylistUrl("http://h:1/playlist?tag=news")).toBe("http://h:1/playlist?tag=news");
    });

    it("reads mCast's M3U", () => {
        const list = parseMcastM3u(m3u);
        expect(list).toHaveLength(4);
        expect(list[0]).toEqual({
            id: "espn",
            name: "ESPN",
            number: "206",
            logo: "http://192.168.0.4:5589/logos/espn.png",
            stationId: "32645",
            gracenote: "32645",
        });
        // "lane.3" is not a Gracenote ID.
        expect(list[1]).toEqual({ id: "fruit-lane-3", name: "Fruit Lane 3", number: "903", stationId: "lane.3" });
    });

    const channels = parseMcastM3u(m3u);
    const shells = [
        shell({ id: "32645", name: "ESPN HD", number: "206" }),
        shell({ id: "124238", name: "BBC Travel", gracenote: "124238", number: "115", locked: true }),
        shell({ id: "lane.3", name: "Lane 3", icon: "https://x/old.png", number: "1" }),
    ];

    it("finds missing shells and missing or different fields", () => {
        const rows = auditMcast(channels, shells, [
            { name: "Philo", channels: [{ id: "p1", name: "Love Nature", number: "5", gracenoteId: "128066" }] },
        ]);
        const espn = rows.find((r) => r.channel.id === "espn")!;
        expect(espn.match).toBe("gracenote");
        expect(espn.fields).toEqual([
            { field: "mcast", mcast: "espn", shell: "", state: "missing" },
            { field: "number", mcast: "206", shell: "206", state: "same" },
            { field: "icon", mcast: "http://192.168.0.4:5589/logos/espn.png", shell: "", state: "missing" },
            { field: "gracenote", mcast: "32645", shell: "", state: "missing" },
        ]);
        const lane = rows.find((r) => r.channel.id === "fruit-lane-3")!;
        expect(lane.match).toBe("id");
        expect(lane.fields.find((f) => f.field === "number")?.state).toBe("differs");
        const love = rows.find((r) => r.channel.id === "love-nature")!;
        expect(love.shell).toBeUndefined();
        expect(love.sources).toEqual([{ lineup: "Philo", channel: "p1", label: "Philo / 5 Love Nature" }]);
    });

    it("applies only ticked fields, skips locked shells and creates inactive shells", () => {
        const lineups = [
            { name: "Philo", channels: [{ id: "p1", name: "Love Nature", number: "5", gracenoteId: "128066" }] },
        ];
        const result = applyMcast(
            shells,
            channels,
            {
                update: [
                    { channel: "espn", fields: ["mcast", "icon"] },
                    { channel: "bbc-travel", fields: ["mcast"] },
                    { channel: "fruit-lane-3", fields: ["number"] },
                ],
                create: ["love-nature", "espn"],
            },
            lineups,
        );
        const espn = result.shells.find((s) => s.id === "32645")!;
        expect(espn.mcast).toBe("espn");
        expect(espn.icon).toBe("http://192.168.0.4:5589/logos/espn.png");
        expect(espn.gracenote).toBeUndefined(); // not ticked
        expect(result.shells.find((s) => s.id === "124238")!.mcast).toBeUndefined();
        expect(result.shells.find((s) => s.id === "lane.3")!.number).toBe("903");
        expect(result.skipped).toEqual(["BBC Travel (locked)", "ESPN (already has shell ESPN HD)"]);
        expect(result.created).toEqual(["Love Nature"]);
        expect(result.shells.at(-1)).toEqual({
            id: "128066",
            name: "Love Nature",
            mode: "whole",
            locked: false,
            active: false,
            mcast: "love-nature",
            gracenote: "128066",
            number: "70",
            sources: [{ lineup: "Philo", channel: "p1" }],
        });
        // The original list is untouched.
        expect(shells[0]!.mcast).toBeUndefined();
    });

    it("keeps the mCast ID through shells.yml", () => {
        const text = serializeShells([shell({ id: "32645", name: "ESPN", mcast: "espn" })]);
        expect(text).toContain("mcast: espn");
        expect(parseShells(text).shells[0]!.mcast).toBe("espn");
    });
});
