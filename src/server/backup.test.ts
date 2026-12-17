import { describe, expect, it } from "vitest";
import { exportSettings, importSettings, importShells } from "./backup.js";
import { cleanSettings } from "./store.js";
import { serializeShells } from "./shellstore.js";

const settings = cleanSettings({
    refreshHours: 6,
    days: 7,
    lineups: [
        { id: "a1", name: "Philo", source: "plex", selected: ["x"] },
        { id: "b2", name: "Local OTA", source: "gracenote", lineupId: "USA-OTA22030", selected: ["19580"] },
    ],
});

describe("settings import/export", () => {
    it("round-trips an export", () => {
        const text = JSON.stringify(exportSettings(settings, "0.1.16"));
        const result = importSettings(text);
        expect(result).toMatchObject({ ok: true, summary: "2 lineup(s)" });
        if (result.ok) expect(result.value).toEqual(settings);
    });
    it("accepts a plain settings.json", () => {
        expect(importSettings(JSON.stringify(settings)).ok).toBe(true);
    });
    it("refuses other files", () => {
        expect(importSettings("not json").ok).toBe(false);
        expect(importSettings("{}").ok).toBe(false);
        expect(importSettings(JSON.stringify({ kind: "shells" })).ok).toBe(false);
        const dup = { ...settings, lineups: [settings.lineups[0], settings.lineups[0]] };
        expect(importSettings(JSON.stringify(dup)).ok).toBe(false);
    });
});

describe("shells import", () => {
    const shells = [
        {
            id: "19580",
            name: "CBS (WUSA)",
            mode: "whole" as const,
            locked: true,
            sources: [{ lineup: "Local OTA", channel: "19580" }],
        },
    ];
    it("round-trips a saved shells.yml", () => {
        const result = importShells(serializeShells(shells));
        expect(result).toMatchObject({ ok: true, summary: "1 shell(s)" });
        if (result.ok) expect(result.value).toEqual(shells);
    });
    it("allows an empty list", () => {
        expect(importShells("shells: []\n").ok).toBe(true);
    });
    it("refuses files that would lose shells or clash", () => {
        expect(importShells("hello: world\n").ok).toBe(false);
        expect(importShells("shells:\n  - name: X\n    sources: []\n").ok).toBe(false);
        expect(importShells("shells: [\n").ok).toBe(false);
        const two = serializeShells([shells[0]!, { ...shells[0]!, name: "Other" }]);
        expect(importShells(two).ok).toBe(false);
    });
});

describe("shells without sources", () => {
    it("keeps an inactive shell with no sources and round-trips it", () => {
        const text = "shells:\n  - name: Placeholder\n    active: false\n    number: '300'\n";
        const result = importShells(text);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value[0]).toMatchObject({ name: "Placeholder", active: false, sources: [] });
        expect(importShells(serializeShells(result.value)).ok).toBe(true);
    });
    it("still refuses an active shell with no sources", () => {
        expect(importShells("shells:\n  - name: Empty\n    sources: []\n").ok).toBe(false);
    });
});
