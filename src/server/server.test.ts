import { describe, expect, it } from "vitest";
import { cleanSettings, lineupsFromYaml } from "./store.js";
import { isSelected, selectionSet, type ChannelRow } from "./channels.js";
import { lineupFileName, slug } from "./runner.js";

describe("lineupsFromYaml", () => {
    it("imports Gracenote, Plex and Pluto listings with their channel lists", () => {
        const lineups = lineupsFromYaml(`
listings:
  - name: DirecTV
    lineupId: USA-DITV-DEFAULT
    headendId: DITV
    device: X
    postalCode: "17055"
    channels: [ESPNHD, 10179]
  - name: Plex
    source: plex
    channels: ["NFL Channel"]
  - name: Pluto
    source: pluto
    channels: "Star Trek, 80s Rewind"
`);
        expect(lineups).toHaveLength(3);
        expect(lineups[0]).toMatchObject({
            name: "DirecTV",
            source: "gracenote",
            lineupId: "USA-DITV-DEFAULT",
            headendId: "DITV",
            device: "X",
            postalCode: "17055",
            selected: ["ESPNHD", "10179"],
            enabled: true,
        });
        expect(lineups[1]).toMatchObject({ source: "plex", selected: ["NFL Channel"] });
        expect(lineups[1]!.lineupId).toBeUndefined();
        expect(lineups[2]!.selected).toEqual(["Star Trek", "80s Rewind"]);
        expect(new Set(lineups.map((l) => l.id)).size).toBe(3);
    });
});

describe("cleanSettings", () => {
    it("keeps only the offered refresh and day choices", () => {
        expect(cleanSettings({ refreshHours: 6, days: 14 })).toMatchObject({ refreshHours: 6, days: 14 });
        expect(cleanSettings({ refreshHours: 5, days: 30 })).toMatchObject({ refreshHours: 12, days: 7 });
    });
});

describe("channel selection", () => {
    const row: ChannelRow = {
        id: "10179",
        name: "ESPN",
        number: "206",
        gracenoteId: "10179",
        key: "ESPNHD",
        aliases: ["ESPNHD", "206", "ESPN"],
    };
    const lineup = (selected: string[]) => ({
        id: "a",
        name: "x",
        source: "gracenote" as const,
        enabled: true,
        country: "USA",
        postalCode: "-",
        selected,
    });

    it("matches saved IDs and imported call signs, case-insensitively", () => {
        expect(isSelected(row, selectionSet(lineup(["10179"])))).toBe(true);
        expect(isSelected(row, selectionSet(lineup(["espnhd"])))).toBe(true);
        expect(isSelected(row, selectionSet(lineup(["ESPN2HD"])))).toBe(false);
    });
});

describe("output file names", () => {
    it("slugs names and disambiguates clashes", () => {
        expect(slug("Philo (via DirecTV)")).toBe("philo-via-directv");
        const a = {
            id: "a1",
            name: "Pluto TV",
            source: "pluto" as const,
            enabled: true,
            country: "USA",
            postalCode: "-",
            selected: [],
        };
        const b = { ...a, id: "b2" };
        expect(lineupFileName(a, [a])).toBe("pluto-tv");
        expect(lineupFileName(b, [a, b])).toBe("pluto-tv-b2");
    });
});
