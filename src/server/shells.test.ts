import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "mguide-shells-"));
process.env["DATA_DIR"] = dir;

const runner = await import("./runner.js");
const store = await import("./store.js");
const shellstore = await import("./shellstore.js");
const { clearFastCache } = await import("../fast.js");

const now = Date.UTC(2026, 11, 15, 12);
const t = (hours: number) => {
    const d = new Date(now + hours * 3600_000);
    return d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
};
const guide = (id: string, name: string, hours: number, title = "Show") =>
    `<tv><channel id="${id}"><display-name>${name}</display-name></channel>` +
    Array.from(
        { length: hours },
        (_, i) =>
            `<programme start="${t(i)}" stop="${t(i + 1)}" channel="${id}"><title>${title} ${i}</title><desc>d</desc></programme>`,
    ).join("") +
    `</tv>`;

describe("shells.yml", () => {
    it("assigns ids once and writes them back, keeping comments", () => {
        const text = `# my shells
shells:
  - name: BBC Adventure   # keep me
    sources:
      - lineup: Pluto
        channel: BBC Adventure
  - name: WABC
    sources:
      - lineup: Locals
        channel: WABC
  - id: fixed
    name: Fixed
    locked: true
    sources:
      - url: https://x.example/a.xml
        channel: a
`;
        const loaded = shellstore.parseShells(text);
        expect(loaded.shells.map((s) => [s.mode, s.locked])).toEqual([
            ["whole", false],
            ["whole", false],
            ["whole", true],
        ]);
        const ids = shellstore.assignShellIds(loaded, (s) => (s.lineup === "Locals" ? "10003" : undefined));
        expect(ids).toEqual([
            { name: "BBC Adventure", id: "bbc_adventure" },
            { name: "WABC", id: "10003" },
        ]);
        const out = shellstore.writeShellIds(text, ids);
        expect(out).toContain("# keep me");
        expect(out).toContain("# my shells");
        const again = shellstore.parseShells(out);
        expect(again.missingIds).toEqual([]);
        expect(again.shells.map((s) => s.id)).toEqual(["bbc_adventure", "10003", "fixed"]);
    });
    it("skips shells without a name or sources", () => {
        const loaded = shellstore.parseShells("shells:\n  - name: X\n  - sources: [{url: u, channel: c}]\n");
        expect(loaded.shells).toEqual([]);
        expect(loaded.warnings).toHaveLength(2);
    });
});

describe("editing shells from the admin page", () => {
    const saved = shellstore.parseShells(`shells:
  - id: "50747"
    name: Food
    locked: true
    sources: [{ lineup: Philo, channel: FOODHD }]
  - id: blend_test
    name: Blend
    sources: [{ lineup: Plex, channel: BBC Earth }]
  - id: gone
    name: Old
    sources: [{ lineup: Plex, channel: X }]
`).shells;

    it("keeps IDs, protects locked shells and lets new ones wait for an ID", () => {
        const { shells, warnings } = shellstore.mergeShellEdits(saved, [
            { id: "50747", name: "Renamed", locked: true, sources: [{ lineup: "Philo", channel: "FOODHD" }] },
            {
                id: "blend_test",
                name: "Blend 2",
                mode: "blended",
                sources: [{ url: "https://x/e.xml", channel: "a", offset: -60 }],
            },
            { id: "made_up", name: "New", sources: [{ lineup: "Plex", channel: "Y" }] },
        ]);
        expect(shells.map((s) => [s.id, s.name, s.mode])).toEqual([
            ["50747", "Food", "whole"],
            ["blend_test", "Blend 2", "blended"],
            ["", "New", "whole"],
        ]);
        expect(shells[1]!.sources[0]).toEqual({ url: "https://x/e.xml", channel: "a", offset: -60 });
        expect(warnings).toEqual([]);
    });

    it("fills in missing details unless a shell says borrow: false, and saves only the false", () => {
        const sources = [{ lineup: "Plex", channel: "Y" }];
        const { shells } = shellstore.mergeShellEdits(saved, [
            { name: "On", borrow: true, sources },
            { name: "Off", borrow: false, sources },
        ]);
        expect(shells.map((s) => s.borrow)).toEqual([undefined, false, undefined]);
        const text = shellstore.serializeShells(shells);
        expect(text.match(/borrow: false/g)).toHaveLength(1);
        expect(shellstore.parseShells(text).shells.map((s) => s.borrow)).toEqual([undefined, false, undefined]);
    });

    it("applies edits once a shell is unlocked, and won't delete a locked one", () => {
        expect(
            shellstore.mergeShellEdits(saved, [
                { id: "50747", name: "Renamed", locked: false, sources: [{ lineup: "Philo", channel: "FOODHD" }] },
            ]).shells[0]!.name,
        ).toBe("Renamed");
        const { shells, warnings } = shellstore.mergeShellEdits(saved, []);
        expect(shells.map((s) => s.id)).toEqual(["50747"]);
        expect(warnings[0]).toMatch(/locked/);
    });

    it("reports a source with no channel instead of dropping it quietly", () => {
        const { problems } = shellstore.mergeShellEdits(saved, [
            {
                name: "BBC Food",
                sources: [
                    { lineup: "Plex", channel: "BBC Food" },
                    { lineup: "Xumo Play", channel: "" },
                ],
            },
        ]);
        expect(problems).toEqual(["BBC Food: a source is missing lineup/url/file or channel"]);
    });

    it("uses an ID typed in the page, unless the shell is locked, and rejects bad or duplicate IDs", () => {
        const src = [{ lineup: "Plex", channel: "Love Nature" }];
        const ok = shellstore.mergeShellEdits(saved, [
            { id: "blend_test", newId: "128066", name: "Love Nature", sources: src },
            { name: "New", newId: "999", sources: src },
        ]);
        expect(ok.problems).toEqual([]);
        expect(ok.shells.map((s) => s.id)).toEqual(["128066", "999", "50747"]);
        const locked = shellstore.mergeShellEdits(saved, [
            { id: "50747", newId: "1", name: "Food", locked: true, sources: [{ lineup: "Philo", channel: "FOODHD" }] },
        ]);
        expect(locked.shells[0]!.id).toBe("50747");
        expect(shellstore.mergeShellEdits(saved, [{ name: "A", newId: "bad id!", sources: src }]).problems[0]).toMatch(
            /letters, numbers/,
        );
        expect(shellstore.mergeShellEdits(saved, [{ name: "A", newId: "50747", sources: src }]).problems[0]).toMatch(
            /more than one/,
        );
    });

    it("downloads channels shells use even when they aren't ticked", () => {
        const s = store.cleanSettings({
            lineups: [
                { id: "x", name: "Xumo Play", source: "xumo", selected: [] },
                { id: "p", name: "Plex", source: "plex", selected: ["BBC Food"] },
            ] as never,
        });
        const extra = runner.shellChannelsByLineup(s, [
            {
                id: "f",
                name: "F",
                mode: "whole",
                locked: false,
                sources: [
                    { lineup: "xumo play", channel: "99951177" },
                    { lineup: "Plex", channel: "bbc food" },
                ],
            },
        ]);
        expect(runner.activeLineups(s, extra).map((l) => [l.id, l.selected])).toEqual([
            ["x", ["99951177"]],
            ["p", ["BBC Food"]],
        ]);
    });

    it("follows a lineup rename, keeping comments", () => {
        const text =
            "shells:\n  - name: A # keep\n    sources:\n      - lineup: Old Name\n        channel: x\n      - url: u\n        channel: y\n";
        const out = shellstore.renameLineupInShells(text, "old name", "New Name");
        expect(out.changed).toBe(1);
        expect(out.text).toContain("lineup: New Name");
        expect(out.text).toContain("# keep");
    });

    it("writes a file that reads back the same", () => {
        const text = shellstore.serializeShells(saved);
        expect(shellstore.parseShells(text).shells).toEqual(saved);
    });
});

describe("runGuide with shells", () => {
    beforeAll(() => store.ensureDirs());
    afterEach(() => {
        vi.unstubAllGlobals();
        clearFastCache();
    });

    const settings = store.cleanSettings({
        refreshHours: 12,
        days: 2,
        lineups: [
            { id: "a", name: "Pluto", source: "xmltv", url: "https://a.example/a.xml", selected: ["bbc", "other"] },
        ] as never,
    });

    it("leaves the guide unchanged with no shells.yml", async () => {
        vi.stubGlobal("fetch", async () => new Response(guide("bbc", "BBC Adventure", 4)));
        const result = await runner.runGuide(settings, {}, true, now);
        expect(result.shells).toBeUndefined();
    });

    it("doesn't save an ID while a lineup source can't be found", async () => {
        writeFileSync(
            shellstore.shellsFile,
            "shells:\n  - name: Typo\n    sources:\n      - lineup: Nope\n        channel: bbc\n      - lineup: Pluto\n        channel: bbc\n",
        );
        vi.stubGlobal("fetch", async () => new Response(guide("bbc", "BBC Adventure", 4)));
        const result = await runner.runGuide(settings, {}, true, now);
        expect(result.shells?.[0]?.id).toBe("typo");
        expect(readFileSync(shellstore.shellsFile, "utf-8")).not.toContain("id:");
    });

    it("says why a ticked channel has no data: dropped by the source, or not downloaded yet", async () => {
        const shell = (channel: string) =>
            `shells:\n  - id: witf\n    name: WITF\n    sources:\n      - lineup: Pluto\n        channel: "${channel}"\n`;
        vi.stubGlobal("fetch", async () => new Response(guide("bbc", "BBC Adventure", 4)));
        writeFileSync(shellstore.shellsFile, shell("other")); // ticked, but the source has only "bbc"
        const first = await runner.runGuide(settings, {}, true, now);
        expect(first.shells?.[0]?.sources[0]?.error).toBe(`"other" wasn't in that lineup's last download`);
        expect(first.results[0]!.missing).toEqual(["other"]);

        writeFileSync(shellstore.shellsFile, shell("33.1")); // added since that download
        const second = await runner.runGuide(settings, first.lineups!, true, now, true);
        expect(second.shells?.[0]?.sources[0]?.error).toMatch(/isn't downloaded yet/);
        expect(second.results[0]!.missing).toEqual(["other"]);
    });

    it("replaces source channels with the shell and falls back to the cached copy", async () => {
        writeFileSync(
            shellstore.shellsFile,
            `shells:
  - name: BBC Adventure
    sources:
      - lineup: Pluto
        channel: bbc
      - url: https://extra.example/epg.xml
        channel: BBC Adventure
        offset: -60
`,
        );
        const lineupXml =
            guide("bbc", "BBC Adventure", 4).replace("</tv>", "") + guide("other", "Other", 2).replace("<tv>", "");
        vi.stubGlobal(
            "fetch",
            async (url: string) =>
                new Response(url.includes("extra") ? guide("x1", "BBC Adventure", 10, "Extra") : lineupXml),
        );
        const first = await runner.runGuide(settings, {}, true, now);
        expect(first.shells?.[0]).toMatchObject({ id: "bbc_adventure", best: "epg.xml / BBC Adventure" });
        const xml = readFileSync(join(dir, "output", "guide.xml"), "utf-8");
        expect(xml).toContain('<channel id="bbc_adventure">');
        expect(xml).toContain('<channel id="xmltv-other">');
        expect(xml).not.toContain('<channel id="xmltv-bbc">');
        expect(xml).toContain("Extra 1"); // offset -60 moved "Extra 1" to start now
        expect(readFileSync(join(dir, "output", "shells.xml"), "utf-8")).toContain("bbc_adventure");
        // Shells come first in the guide, and the per-lineup file leaves out what a shell took.
        expect(xml.indexOf('<channel id="bbc_adventure">')).toBeLessThan(xml.indexOf('<channel id="xmltv-other">'));
        const own = readFileSync(join(dir, "output", "pluto.xml"), "utf-8");
        expect(own).not.toContain('<channel id="xmltv-bbc">');
        expect(own).toContain('<channel id="xmltv-other">');
        expect(readFileSync(shellstore.shellsFile, "utf-8")).toContain("id: bbc_adventure");

        // The extra source now fails: its last good copy is used.
        vi.stubGlobal("fetch", async (url: string) =>
            url.includes("extra") ? new Response("gone", { status: 500 }) : new Response(lineupXml),
        );
        const second = await runner.runGuide(settings, first.lineups!, true, now);
        expect(second.shells?.[0]?.best).toBe("epg.xml / BBC Adventure");
        expect(second.shells?.[0]?.sources[1]).toMatchObject({ cached: true, used: true });

        // Rebuild from cache: nothing is fetched, files are still written.
        const fetchMock = vi.fn(async () => new Response("should not be called", { status: 500 }));
        vi.stubGlobal("fetch", fetchMock);
        const third = await runner.runGuide(settings, second.lineups!, true, now, true);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(third.lastOk).toBe(true);
        expect(third.shells?.[0]?.programmes).toBeGreaterThan(0);
    });
});

describe("inactive shells without sources", () => {
    it("can be saved from the admin page and are skipped by the build", () => {
        const { shells, problems } = shellstore.mergeShellEdits([], [{ name: "Later", active: false, sources: [] }]);
        expect(problems).toEqual([]);
        expect(shells).toMatchObject([{ name: "Later", active: false, sources: [] }]);
        const settings = store.cleanSettings({ lineups: [] });
        expect(runner.shellChannelsByLineup(settings, shells).size).toBe(0);
    });
});
