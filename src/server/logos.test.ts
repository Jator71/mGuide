import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dir = vi.hoisted(() => {
    const path = `${process.env["TMPDIR"] || "/tmp"}/mguide-logos-${process.pid}-${Date.now()}`;
    process.env["DATA_DIR"] = path;
    return path;
});

import type { Shell } from "../shells.js";
import {
    buildLogoIndex,
    findLogos,
    joinLogoData,
    logoCountries,
    logoNamePattern,
    saveLogo,
    suggestLogo,
} from "./logos.js";
import { applyTuner, auditTuner, type TunerChannel } from "./tuner.js";

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ch = (id: string, name: string, more: object = {}) => ({
    id,
    name,
    alt_names: [],
    country: "US",
    is_nsfw: false,
    closed: null,
    ...more,
});
const logo = (channel: string, url: string, more: object = {}) => ({
    channel,
    feed: null,
    in_use: true,
    tags: [],
    width: 512,
    height: 512,
    format: "PNG",
    url,
    ...more,
});

const channels = [
    ch("ESPN.us", "ESPN"),
    ch("ESPN2.us", "ESPN2"),
    ch("ESPN.au", "ESPN", { country: "AU" }),
    ch("WABCDT1.us", "WABC-DT1", { alt_names: ["ABC 7 New York"] }),
    ch("FoodNetwork.us", "Food Network"),
    ch("Bounce.us", "Bounce TV"),
    ch("BounceXL.us", "Bounce", { closed: "2020-01-01" }),
    ch("Twin1.us", "Twin"),
    ch("Twin2.us", "Twin"),
    ch("Vector.us", "Vector"),
    ch("Adult.us", "Adult", { is_nsfw: true }),
    ch("Bare.us", "Bare"),
];
const logos = [
    logo("ESPN.us", "https://x/espn-old.png", { in_use: false, width: 2000, height: 2000 }),
    logo("ESPN.us", "https://x/espn.svg", { format: "SVG", width: 1000, height: 1000 }),
    logo("ESPN.us", "https://x/espn-west.png", { feed: "West", width: 900, height: 900 }),
    logo("ESPN.us", "https://x/espn.png"),
    logo("ESPN.au", "https://x/espn-au.png"),
    logo("ESPN2.us", "https://x/espn2.png"),
    logo("WABCDT1.us", "https://x/wabc.png"),
    logo("FoodNetwork.us", "https://x/food.png"),
    logo("Bounce.us", "https://x/bounce.png"),
    logo("BounceXL.us", "https://x/bouncexl.png"),
    logo("Twin1.us", "https://x/t1.png"),
    logo("Twin2.us", "https://x/t2.png"),
    logo("Vector.us", "https://x/v.svg", { format: "SVG" }),
    logo("Adult.us", "https://x/adult.png"),
    logo("Bare.us", "javascript:alert(1)"),
];
const index = buildLogoIndex(joinLogoData(channels, logos), "2026-12-22T00:00:00Z");

describe("logo lookup", () => {
    it("leaves out adult channels, and logos that aren't web addresses", () => {
        expect(index.channels.map((c) => c.id)).not.toContain("Adult.us");
        expect(index.channels.map((c) => c.id)).not.toContain("Bare.us");
    });

    it("lists the user's country first, then current, whole-channel pictures before others", () => {
        const found = findLogos(index, "espn", ["US"]);
        expect(found.map((l) => l.url)).toEqual([
            "https://x/espn.png",
            "https://x/espn.svg",
            "https://x/espn-west.png",
            "https://x/espn-old.png",
            "https://x/espn-au.png",
            "https://x/espn2.png",
        ]);
        expect(found[0]).toMatchObject({ channel: "ESPN", country: "US", match: "exact" });
        expect(findLogos(index, "ESPN", ["AU"])[0]!.url).toBe("https://x/espn-au.png");
    });

    it("matches other names, and names that differ by words like HD or Network", () => {
        expect(findLogos(index, "ABC 7 New York")[0]).toMatchObject({ channelId: "WABCDT1.us", match: "exact" });
        expect(findLogos(index, "Food HD")[0]).toMatchObject({ channelId: "FoodNetwork.us", match: "close" });
        expect(findLogos(index, "  ")).toEqual([]);
        expect(findLogos(index, "The Channel")).toEqual([]);
    });

    it("only suggests a logo by itself when there is one clear match", () => {
        expect(suggestLogo(index, "ESPN HD", ["US"])).toBe("https://x/espn.png");
        expect(suggestLogo(index, "Bounce", ["US"])).toBe("https://x/bounce.png"); // the other one has closed
        expect(suggestLogo(index, "Twin", ["US"])).toBeUndefined(); // two channels share the name
        expect(suggestLogo(index, "ESP", ["US"])).toBeUndefined(); // only part of a name
        expect(suggestLogo(index, "Vector", ["US"])).toBeUndefined(); // SVG only
        expect(suggestLogo(index, "ESPN2", ["CA"])).toBeUndefined(); // another country's channel
    });

    it("turns lineup countries into iptv-org's codes", () => {
        expect(logoCountries(["USA", "usa", "GBR", "CAN", "FRA"])).toEqual(["US", "UK", "CA", "FR"]);
    });
});

describe("saved logo list", () => {
    beforeEach(() => vi.resetModules());
    afterEach(() => vi.unstubAllGlobals());
    const serve = () =>
        vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("logos.json") ? logos : channels)));

    it("downloads once, reuses the saved copy, and falls back to it when a refresh fails", async () => {
        const down = vi.fn(async () => new Response("no", { status: 500 }));
        vi.stubGlobal("fetch", down);
        await expect((await import("./logos.js")).loadLogoIndex()).rejects.toThrow(/iptv-org/);

        const good = serve();
        vi.stubGlobal("fetch", good);
        const first = await import("./logos.js");
        await Promise.all([first.loadLogoIndex(), first.loadLogoIndex()]);
        expect(good.mock.calls.map((c) => c[0]).sort()).toEqual([
            "https://iptv-org.github.io/api/channels.json",
            "https://iptv-org.github.io/api/logos.json",
        ]);

        vi.resetModules();
        vi.stubGlobal("fetch", down);
        down.mockClear();
        const second = await import("./logos.js");
        expect(second.findLogos(await second.loadLogoIndex(), "ESPN2")).toHaveLength(1);
        expect(down).not.toHaveBeenCalled();
        const later = Date.now() + 8 * 24 * 3600_000;
        expect((await second.loadLogoIndex(later)).channels.length).toBeGreaterThan(0);
        expect(down).toHaveBeenCalled();
    });
});

describe("uploaded logos", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    it("saves a picture under a name made from its content", () => {
        const path = saveLogo(png);
        expect(path).toMatch(/^\/logos\/[a-f0-9]{16}\.png$/);
        expect(saveLogo(png)).toBe(path);
        expect(logoNamePattern.test(path.slice("/logos/".length))).toBe(true);
        expect(new Uint8Array(readFileSync(join(dir, path)))).toEqual(png);
    });
    it("refuses anything that isn't a picture TV apps can show", () => {
        expect(() => saveLogo(new TextEncoder().encode("<svg onload=alert(1)>"))).toThrow(/PNG/);
        expect(() => saveLogo(new Uint8Array())).toThrow(/empty/);
        expect(() => saveLogo(new Uint8Array(6 * 1024 * 1024))).toThrow(/5 MB/);
        expect(logoNamePattern.test("../settings.json")).toBe(false);
    });
});

describe("mTuner audit with logo lookup", () => {
    const find = (name: string) => suggestLogo(index, name, ["US"]);
    const shell = (s: Partial<Shell>): Shell => ({
        id: "",
        name: "",
        mode: "whole",
        locked: false,
        sources: [{ lineup: "L", channel: "1" }],
        ...s,
    });
    const tuner: TunerChannel[] = [
        { id: "espn", name: "ESPN" },
        { id: "espn2", name: "ESPN2", logo: "https://mtuner/espn2.png" },
        { id: "food", name: "Food Network" },
        { id: "bounce", name: "Bounce TV" },
    ];
    const shells = [
        shell({ id: "a", name: "ESPN", tuner: "espn" }),
        shell({ id: "b", name: "ESPN2", tuner: "espn2" }),
        shell({ id: "c", name: "Food Network", tuner: "food", icon: "https://mine/food.png?v=2" }),
    ];

    it("suggests one only where neither the shell nor mTuner has a logo", () => {
        const rows = auditTuner(tuner, shells, [], find);
        expect(rows[0]!.fields.find((f) => f.field === "icon")).toMatchObject({
            tuner: "https://x/espn.png",
            state: "missing",
            lookedUp: true,
        });
        expect(rows[1]!.fields.find((f) => f.field === "icon")).toEqual({
            field: "icon",
            tuner: "https://mtuner/espn2.png",
            shell: "",
            state: "missing",
            to: "shell",
        });
        expect(rows[2]!.fields.find((f) => f.field === "icon")).toMatchObject({ to: "tuner", tuner: "" });
        expect(rows[3]!.foundLogo).toBe("https://x/bounce.png");
        expect(auditTuner(tuner, shells)[0]!.fields.find((f) => f.field === "icon")).toBeUndefined();
    });

    it("never overwrites a logo the user set", () => {
        const update = ["espn", "espn2", "food"].map((channel) => ({ channel, fields: ["icon" as const] }));
        const result = applyTuner(shells, tuner, { update, create: ["bounce"] }, [], find);
        expect(result.shells.map((s) => s.icon)).toEqual([
            "https://x/espn.png",
            "https://mtuner/espn2.png",
            "https://mine/food.png?v=2",
            "https://x/bounce.png",
        ]);
    });
});
