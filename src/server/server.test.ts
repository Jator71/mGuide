import { describe, expect, it } from "vitest";
import { cleanLineup, cleanSettings, lineupsFromYaml } from "./store.js";
import { isSelected, selectionSet, toListingConfig, type ChannelRow } from "./channels.js";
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

describe("guide view parsing", () => {
    it("reads channels and programmes from generated XMLTV, and windows them", async () => {
        const { parseGuide, guideWindow } = await import("./guidedata.js");
        const guide = parseGuide(`<?xml version="1.0"?>
<tv>
  <channel id="10179">
    <display-name>ESPNHD</display-name>
    <display-name>206 ESPNHD</display-name>
    <display-name>ESPN</display-name>
    <display-name>206</display-name>
    <icon src="https://x/espn.png" />
  </channel>
  <programme start="20261214010000 +0000" stop="20261214020000 +0000" channel="10179">
    <title>SportsCenter &amp; More</title>
    <sub-title>Late</sub-title>
    <category lang="en">Sports</category>
    <episode-num system="onscreen">S01E02</episode-num>
    <new />
  </programme>
  <programme start="20261214020000 +0000" stop="20261214030000 +0000" channel="10179">
    <title>NFL Live</title>
  </programme>
</tv>`);
        expect(guide.channels).toEqual([
            { id: "10179", name: "ESPN", sub: "ESPNHD", number: "206", icon: "https://x/espn.png" },
        ]);
        expect(guide.count).toBe(2);
        const p = guide.programmes.get("10179")![0]!;
        expect(p).toMatchObject({
            title: "SportsCenter & More",
            subTitle: "Late",
            episode: "S01E02",
            categories: ["Sports"],
            isNew: true,
            isLive: false,
            start: Date.UTC(2026, 11, 14, 1),
        });
        const win = guideWindow(guide, Date.UTC(2026, 11, 14, 2, 30), Date.UTC(2026, 11, 14, 4));
        expect(win.programmes["10179"]!.map((x) => x.title)).toEqual(["NFL Live"]);
    });
});

describe("cleanLineup", () => {
    it("gives a new LG Channels lineup a 3-hour refresh, but keeps an existing lineup's choice", () => {
        expect(cleanLineup({ source: "lg" }).refreshHours).toBe(3);
        expect(cleanLineup({ source: "lg", refreshHours: 6 }).refreshHours).toBe(6);
        expect(cleanLineup({ id: "abc", source: "lg" }).refreshHours).toBeUndefined();
        expect(cleanLineup({ source: "pluto" }).refreshHours).toBeUndefined();
    });
});

describe("Schedules Direct lineups", () => {
    it("keep their own lineup ID, antenna ones too", () => {
        const lineup = cleanLineup({ source: "schedulesdirect", name: "Antenna", lineupId: "CAN-OTA-K1A0B1" });
        expect(lineup).toMatchObject({ lineupId: "CAN-OTA-K1A0B1", country: "CAN" });
        expect(toListingConfig(lineup).lineupId).toBe("CAN-OTA-K1A0B1");
    });
});
