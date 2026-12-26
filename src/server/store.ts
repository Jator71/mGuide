/**
 * Settings for the web admin, kept as JSON in the data volume.
 */
import { isArtwork, type Artwork } from "../artwork.js";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { parse } from "yaml";
import { listingSources, validCountries, type ListingSource } from "../config.js";

export const sourceLabels: Record<ListingSource, string> = {
    gracenote: "Gracenote",
    schedulesdirect: "Schedules Direct",
    plex: "Plex",
    pluto: "Pluto TV",
    stirr: "Stirr",
    lg: "LG Channels",
    tcl: "TCL TV+",
    xumo: "Xumo Play",
    samsung: "Samsung TV Plus",
    localnow: "Local Now",
    rakuten: "Rakuten TV",
    xmltv: "XMLTV",
};

export const refreshChoices = [1, 3, 6, 12, 24] as const;
/** Default cadence for a new LG Channels lineup (its guide is short). */
export const lgRefreshHours = 3;
export const dayChoices = [1, 3, 7, 14] as const;

export interface Lineup {
    id: string;
    name: string;
    source: ListingSource;
    enabled: boolean;
    /** Gracenote and Schedules Direct (each has its own IDs). */
    lineupId?: string;
    /** Gracenote only. */
    headendId?: string;
    device?: string;
    country: string;
    postalCode: string;
    /** XMLTV file URL (source "xmltv" only). */
    url?: string;
    /** Own refresh cadence in hours; unset = the global one. */
    refreshHours?: number;
    /**
     * Channels to include. Each entry is matched against the channel's ID,
     * call sign, number or name, so lists imported from YAML work too. The
     * admin grid saves channel IDs.
     */
    selected: string[];
}

export interface Settings {
    refreshHours: number;
    days: number;
    timezone: string;
    /** Programme artwork shape: auto, portrait or landscape. */
    artwork: Artwork;
    /** mTuner's address (e.g. http://192.168.0.4:5589) for the mTuner audit; empty = not set up. */
    tunerUrl?: string;
    /** mHub corrects mTuner, so mGuide doesn't. Turned on when mHub first sends a correction. */
    mhub?: boolean;
    lineups: Lineup[];
}

export const dataDir = process.env["DATA_DIR"] || "/data";
export const outputDir = join(dataDir, "output");
export const cacheDir = join(dataDir, "channels");
const settingsFile = join(dataDir, "settings.json");

export function ensureDirs(): void {
    for (const dir of [dataDir, outputDir, cacheDir]) {
        mkdirSync(dir, { recursive: true });
    }
}

/** Writes via a temp file and rename, so readers never see a half-written file. */
export function writeAtomic(path: string, data: string | Uint8Array): void {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, data);
    renameSync(tmp, path);
}

export function defaultSettings(): Settings {
    return {
        refreshHours: 12,
        days: 7,
        timezone: process.env["TZ"] || "America/New_York",
        artwork: "auto",
        lineups: [],
    };
}

function nearest(value: unknown, choices: readonly number[], fallback: number): number {
    const n = Number(value);
    return choices.includes(n) ? n : fallback;
}

export function cleanLineup(input: Partial<Lineup>): Lineup {
    const source = listingSources.includes(input.source as ListingSource)
        ? (input.source as ListingSource)
        : "gracenote";
    const str = (value: unknown) => (value === undefined || value === null ? "" : String(value).trim());
    const lineup: Lineup = {
        id: str(input.id) || randomUUID().slice(0, 8),
        name:
            str(input.name) ||
            (source === "gracenote" ? str(input.lineupId) || "Gracenote lineup" : sourceLabels[source]),
        source,
        enabled: input.enabled !== false,
        country: str(input.country).toUpperCase() || "USA",
        postalCode: str(input.postalCode) || "-",
        selected: Array.isArray(input.selected) ? [...new Set(input.selected.map(str).filter(Boolean))] : [],
    };
    if (source === "xmltv" && str(input.url)) lineup.url = str(input.url);
    if (refreshChoices.includes(Number(input.refreshHours) as (typeof refreshChoices)[number])) {
        lineup.refreshHours = Number(input.refreshHours);
    } else if (source === "lg" && !str(input.id)) {
        // LG's guide only reaches about 8 hours ahead, so a new LG lineup refreshes every 3 hours.
        lineup.refreshHours = lgRefreshHours;
    }
    if (source === "gracenote") {
        lineup.lineupId = str(input.lineupId) || `${lineup.country}-lineupId-DEFAULT`;
        if (str(input.headendId)) lineup.headendId = str(input.headendId);
        if (str(input.device)) lineup.device = str(input.device);
    }
    if (source === "schedulesdirect") {
        lineup.lineupId = str(input.lineupId);
        const country = lineup.lineupId.slice(0, 3);
        if ((validCountries as readonly string[]).includes(country)) lineup.country = country;
    }
    return lineup;
}

export function cleanSettings(input: Partial<Settings>): Settings {
    const defaults = defaultSettings();
    const tunerUrl = String(input.tunerUrl ?? (input as { mcastUrl?: unknown }).mcastUrl ?? "").trim();
    return {
        refreshHours: nearest(input.refreshHours, refreshChoices, defaults.refreshHours),
        days: nearest(input.days, dayChoices, defaults.days),
        timezone: (input.timezone || defaults.timezone).toString(),
        artwork: isArtwork(input.artwork) ? input.artwork : defaults.artwork,
        // mTuner was called mCast; settings saved before the rename keep their address.
        ...(tunerUrl ? { tunerUrl } : {}),
        ...(input.mhub === true ? { mhub: true } : {}),
        lineups: (input.lineups ?? []).map(cleanLineup),
    };
}

interface YamlListing {
    name?: string;
    source?: string;
    lineupId?: string;
    headendId?: string;
    device?: string;
    country?: string;
    postalCode?: string | number;
    url?: string;
    channels?: Array<string | number> | string;
}

/** Turns a zap2xml YAML config (the --config format) into admin lineups. */
export function lineupsFromYaml(text: string): Lineup[] {
    const doc = parse(text) as { defaults?: YamlListing; listings?: YamlListing[] } | null;
    const defaults = doc?.defaults ?? {};
    return (doc?.listings ?? []).map((raw) => {
        const item = { ...defaults, ...raw };
        const channels = Array.isArray(item.channels)
            ? item.channels.map(String)
            : (item.channels ?? "").toString().split(",");
        return cleanLineup({
            name: item.name,
            source: (item.source ?? "gracenote").toLowerCase() as ListingSource,
            lineupId: item.lineupId,
            headendId: item.headendId,
            device: item.device,
            country: item.country,
            postalCode: item.postalCode?.toString(),
            url: item.url,
            selected: channels.map((c) => c.trim()).filter(Boolean),
        });
    });
}

/**
 * Loads settings. On first start, imports lineups from a YAML config in the
 * data folder (IMPORT_CONFIG, default /data/streaming.yml) if one is there.
 */
export function loadSettings(): Settings {
    if (existsSync(settingsFile)) {
        const settings = cleanSettings(JSON.parse(readFileSync(settingsFile, "utf-8")) as Partial<Settings>);
        console.log(
            `Loaded ${settings.lineups.length} lineup(s) from ${settingsFile}: ` +
                (settings.lineups.map((l) => l.name).join(", ") || "none"),
        );
        return settings;
    }
    console.log(`No ${settingsFile} yet, so this is a first start.`);

    const settings = defaultSettings();
    const importPath = process.env["IMPORT_CONFIG"] || join(dataDir, "streaming.yml");
    if (existsSync(importPath)) {
        try {
            settings.lineups = lineupsFromYaml(readFileSync(importPath, "utf-8"));
            console.log(`Imported ${settings.lineups.length} lineup(s) from ${importPath}`);
        } catch (error) {
            console.error(`Could not import ${importPath}:`, error);
        }
    }
    saveSettings(settings);
    return settings;
}

export function saveSettings(settings: Settings): void {
    ensureDirs();
    // Keep the previous version, so an accidental change or copy can be undone.
    if (existsSync(settingsFile)) copyFileSync(settingsFile, `${settingsFile.replace(/\.json$/, "")}.previous.json`);
    writeAtomic(settingsFile, JSON.stringify(settings, null, 2));
}
