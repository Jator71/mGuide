import { describe, expect, it } from "vitest";
import type { Shell } from "../shells.js";
import { applyTuner, auditTuner, parseExtinf, parseTunerM3u, tunerCorrections, tunerPlaylistUrl } from "./tuner.js";
import { correctShells } from "./corrections.js";
import { cleanSettings } from "./store.js";
import { parseShells, serializeShells } from "./shellstore.js";

const m3u = `#EXTM3U url-tvg="http://192.168.0.4:5589/guide.xml"
#EXTINF:-1 channel-id="espn" channel-number="206" group-title="mTuner" tvg-logo="http://192.168.0.4:5589/logos/espn.png" tvg-id="espn" tvg-name="ESPN" tvc-guide-stationid="32645",ESPN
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

describe("mTuner audit", () => {
    it("builds the playlist URL from an address", () => {
        expect(tunerPlaylistUrl("http://192.168.0.4:5589")).toBe("http://192.168.0.4:5589/playlist");
        expect(tunerPlaylistUrl("192.168.0.4:5589/")).toBe("http://192.168.0.4:5589/playlist");
        expect(tunerPlaylistUrl("http://h:1/playlist?tag=news")).toBe("http://h:1/playlist?tag=news");
    });

    it("reads mTuner's M3U", () => {
        const list = parseTunerM3u(m3u);
        expect(list).toHaveLength(4);
        expect(list[0]).toEqual({
            id: "espn",
            name: "ESPN",
            number: "206",
            logo: "http://192.168.0.4:5589/logos/espn.png",
            stationId: "32645",
            gracenote: "32645",
            guideId: "espn",
        });
        // "lane.3" is not a Gracenote ID.
        expect(list[1]).toEqual({ id: "fruit-lane-3", name: "Fruit Lane 3", number: "903", stationId: "lane.3" });
    });

    const channels = parseTunerM3u(m3u);
    const shells = [
        shell({ id: "32645", name: "ESPN HD", number: "206" }),
        shell({ id: "124238", name: "BBC Travel", gracenote: "124238", number: "115", locked: true }),
        shell({ id: "lane.3", name: "Lane 3", icon: "https://x/old.png", number: "1" }),
    ];

    it("finds missing shells and missing or different fields", () => {
        const rows = auditTuner(channels, shells, [
            { name: "Philo", channels: [{ id: "p1", name: "Love Nature", number: "5", gracenoteId: "128066" }] },
        ]);
        const espn = rows.find((r) => r.channel.id === "espn")!;
        expect(espn.match).toBe("gracenote");
        expect(espn.fields).toEqual([
            { field: "tuner", tuner: "espn", shell: "", state: "missing", to: "shell" },
            { field: "guideId", tuner: "espn", shell: "32645", state: "differs", to: "tuner" },
            { field: "name", tuner: "ESPN", shell: "ESPN HD", state: "differs", to: "tuner" },
            { field: "number", tuner: "206", shell: "206", state: "same", to: "tuner" },
            {
                field: "icon",
                tuner: "http://192.168.0.4:5589/logos/espn.png",
                shell: "",
                state: "missing",
                to: "shell",
            },
            { field: "gracenote", tuner: "32645", shell: "", state: "missing", to: "shell" },
        ]);
        const lane = rows.find((r) => r.channel.id === "fruit-lane-3")!;
        expect(lane.match).toBe("id");
        expect(lane.fields.find((f) => f.field === "number")).toMatchObject({ state: "differs", to: "tuner" });
        const love = rows.find((r) => r.channel.id === "love-nature")!;
        expect(love.shell).toBeUndefined();
        expect(love.sources).toEqual([{ lineup: "Philo", channel: "p1", label: "Philo / 5 Love Nature" }]);
    });

    it("applies only ticked fields, skips locked shells and creates inactive shells", () => {
        const lineups = [
            { name: "Philo", channels: [{ id: "p1", name: "Love Nature", number: "5", gracenoteId: "128066" }] },
        ];
        const result = applyTuner(
            shells,
            channels,
            {
                update: [
                    { channel: "espn", fields: ["tuner", "icon"] },
                    { channel: "bbc-travel", fields: ["tuner"] },
                    { channel: "fruit-lane-3", fields: ["number", "tuner"] },
                ],
                create: ["love-nature", "espn"],
            },
            lineups,
        );
        const espn = result.shells.find((s) => s.id === "32645")!;
        expect(espn.tuner).toBe("espn");
        expect(espn.icon).toBe("http://192.168.0.4:5589/logos/espn.png");
        expect(espn.gracenote).toBeUndefined(); // not ticked
        expect(result.shells.find((s) => s.id === "124238")!.tuner).toBeUndefined();
        // The shell has a number, so mTuner's doesn't replace it.
        expect(result.shells.find((s) => s.id === "lane.3")).toMatchObject({ number: "1", tuner: "fruit-lane-3" });
        expect(result.skipped).toEqual(["BBC Travel (locked)", "ESPN (already has shell ESPN HD)"]);
        expect(result.created).toEqual(["Love Nature"]);
        expect(result.shells.at(-1)).toEqual({
            id: "128066",
            name: "Love Nature",
            mode: "whole",
            locked: false,
            active: false,
            tuner: "love-nature",
            gracenote: "128066",
            number: "70",
            sources: [{ lineup: "Philo", channel: "p1" }],
        });
        // The original list is untouched.
        expect(shells[0]!.tuner).toBeUndefined();
    });

    it("corrects mTuner from the shells, ticked fields only", () => {
        const picks = (channel: string) => ({ channel, fields: ["guideId", "name", "number", "icon"] as const });
        const sent = tunerCorrections(channels, shells, [
            { channel: "espn", fields: ["guideId"] },
            { channel: "fruit-lane-3", fields: [...picks("").fields] },
            { channel: "love-nature", fields: ["number"] }, // no shell
        ]);
        expect(sent).toEqual({
            espn: { guideId: "32645" },
            "fruit-lane-3": {
                guideId: "lane.3",
                name: "Lane 3",
                channelNumber: 1,
                logoUrl: "https://x/old.png",
            },
        });
        // mTuner's numbers are whole.
        const odd = [shell({ id: "lane.3", name: "Fruit Lane 3", number: "2.1" })];
        expect(tunerCorrections(channels, odd, [{ channel: "fruit-lane-3", fields: ["number"] }])).toEqual({});
        expect(auditTuner(channels, odd)[1]!.fields.find((f) => f.field === "number")!.blocked).toMatch(/whole/);
    });

    it("finds a shell by the guide ID mTuner sends", () => {
        const [channel] = parseTunerM3u(
            '#EXTINF:-1 channel-id="abc" tvg-id="some_shell" tvg-name="Abc",Abc\nhttp://x\n',
        );
        expect(auditTuner([channel!], [shell({ id: "some_shell", name: "Other" })])[0]!.match).toBe("id");
    });

    it("keeps the mTuner ID through shells.yml", () => {
        const text = serializeShells([shell({ id: "32645", name: "ESPN", tuner: "espn" })]);
        expect(text).toContain("tuner: espn");
        expect(parseShells(text).shells[0]!.tuner).toBe("espn");
    });

    it("reads shells.yml files saved before mCast became mTuner", () => {
        const text =
            "shells:\n  - id: '32645'\n    name: ESPN\n    mcast: espn\n    sources: [{ lineup: L, channel: '1' }]\n";
        expect(parseShells(text).shells[0]!.tuner).toBe("espn");
        expect(serializeShells(parseShells(text).shells)).toContain("tuner: espn");
        expect(cleanSettings({ mcastUrl: " http://h:5589 " } as never).tunerUrl).toBe("http://h:5589");
    });

    // mTuner's own playlist line for a channel whose name has a comma, with a number and a logo but no station ID.
    const wine =
        '#EXTINF:-1 channel-id="wine-watches-and-whiskey" channel-number="149" group-title="Lifestyle" ' +
        'tvg-logo="https://res.cloudinary.com/x/image/upload/v1/tv-logos/w.png" tvg-name="Wine, Watches & Whiskey" ' +
        'tvc-guide-tags="Lifestyle",Wine, Watches & Whiskey';

    it("keeps commas and escaped quotes in names", () => {
        expect(parseExtinf(wine).name).toBe("Wine, Watches & Whiskey");
        const quoted = parseExtinf('#EXTINF:-1 channel-id="q" tvg-name="The \\"Q\\", Live",The "Q", Live');
        expect(quoted.attrs.get("tvg-name")).toBe('The "Q", Live');
        expect(quoted.name).toBe('The "Q", Live');
    });

    it("creates a shell with the mTuner ID, number, logo and a source matched by name", () => {
        const channels = parseTunerM3u(wine + "\nhttp://x\n");
        expect(channels).toEqual([
            {
                id: "wine-watches-and-whiskey",
                name: "Wine, Watches & Whiskey",
                number: "149",
                logo: "https://res.cloudinary.com/x/image/upload/v1/tv-logos/w.png",
            },
        ]);
        const lineups = [
            {
                name: "Stirr",
                channels: [{ id: "170", name: "Wine, Watches & Whiskey", number: "170", gracenoteId: "" }],
            },
        ];
        expect(auditTuner(channels, [], lineups)[0]!.sources).toEqual([
            { lineup: "Stirr", channel: "170", label: "Stirr / 170 Wine, Watches & Whiskey" },
        ]);
        const { shells, created } = applyTuner([], channels, { create: ["wine-watches-and-whiskey"] }, lineups);
        expect(created).toEqual(["Wine, Watches & Whiskey"]);
        const saved = parseShells(serializeShells(shells)).shells[0]!;
        expect(saved).toMatchObject({
            name: "Wine, Watches & Whiskey",
            tuner: "wine-watches-and-whiskey",
            number: "149",
            icon: "https://res.cloudinary.com/x/image/upload/v1/tv-logos/w.png",
            sources: [{ lineup: "Stirr", channel: "170" }],
        });
    });

    it("offers a new shell again once the one it made is deleted", () => {
        const channels = parseTunerM3u(wine + "\nhttp://x\n");
        const first = applyTuner([], channels, { create: ["wine-watches-and-whiskey"] });
        expect(auditTuner(channels, first.shells)[0]!.shell).toBeDefined();
        expect(auditTuner(channels, [])[0]!.shell).toBeUndefined();
        expect(applyTuner([], channels, { create: ["wine-watches-and-whiskey"] }).created).toHaveLength(1);
    });
});

describe("corrections from mHub", () => {
    const shells = [shell({ id: "one", name: "One", number: "1" }), shell({ id: "two", name: "Two", locked: true })];

    it("sets the details of a shell and never its ID", () => {
        const result = correctShells(shells, {
            one: { name: "First", channelNumber: 10, logoUrl: "https://x/1.png", stationId: "90001", guideId: "new" },
        });
        expect(result.shells[0]).toMatchObject({
            id: "one",
            name: "First",
            number: "10",
            icon: "https://x/1.png",
            gracenote: "90001",
        });
        expect(result.applied).toHaveLength(4);
        expect(shells[0]!.name).toBe("One");
    });

    it("refuses locked and unknown shells, and empty or wrong values", () => {
        const result = correctShells(shells, {
            two: { name: "X" },
            three: { name: "X" },
            one: { name: "", channelNumber: "ten", logoUrl: "/logos/a.png", stationId: "lane.1" },
        });
        expect(result.applied).toEqual([]);
        expect(result.refused.map((r) => [r.key, r.field])).toEqual([
            ["two", "key"],
            ["three", "key"],
            ["one", "name"],
            ["one", "channelNumber"],
            ["one", "logoUrl"],
            ["one", "stationId"],
        ]);
        expect(result.shells).toEqual(shells);
        expect(() => correctShells(shells, undefined)).toThrow();
    });
});
