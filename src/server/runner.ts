/**
 * One guide build: fetch every enabled lineup, write per-lineup and merged
 * XMLTV files plus .gz copies into the output folder.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { filterChannels } from "../channelfilter.js";
import { getPlexListings } from "../plex.js";
import { getPlutoListings } from "../pluto.js";
import { getFastListings, isFastSource } from "../fast.js";
import { getTVListingsWithLookup, type GridApiResponse } from "../tvlistings.js";
import { mergeListings, type MergeListingInput } from "../merge.js";
import { buildXmltv } from "../xmltv.js";
import { toListingConfig } from "./channels.js";
import { dataDir, outputDir, writeAtomic, type Lineup, type Settings } from "./store.js";

export const mergedName = "guide";

export interface LineupResult {
    id: string;
    name: string;
    file: string;
    channels: number;
    programmes: number;
    error?: string;
}

export interface RunStatus {
    running: boolean;
    lastStart?: string;
    lastEnd?: string;
    lastOk?: boolean;
    lastMessage?: string;
    results: LineupResult[];
}

const statusFile = join(dataDir, "status.json");

export function loadStatus(): RunStatus {
    try {
        if (existsSync(statusFile)) {
            return { ...(JSON.parse(readFileSync(statusFile, "utf-8")) as RunStatus), running: false };
        }
    } catch {
        // start fresh
    }
    return { running: false, results: [] };
}

export function saveStatus(status: RunStatus): void {
    writeAtomic(statusFile, JSON.stringify({ ...status, running: false }, null, 2));
}

/** File-name-safe version of a lineup name. */
export function slug(name: string): string {
    return (
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60) || "lineup"
    );
}

export function lineupFileName(lineup: Lineup, all: Lineup[]): string {
    const base = slug(lineup.name);
    const clash = all.some((other) => other.id !== lineup.id && slug(other.name) === base);
    return clash ? `${base}-${lineup.id}` : base;
}

function writeGuide(name: string, xml: string): void {
    writeAtomic(join(outputDir, `${name}.xml`), xml);
    writeAtomic(join(outputDir, `${name}.xml.gz`), gzipSync(xml, { level: 9 }));
}

async function fetchLineup(lineup: Lineup, settings: Settings): Promise<GridApiResponse> {
    const config = toListingConfig(lineup, {
        timespan: String(settings.days * 24),
        timezone: settings.timezone,
        channels: lineup.selected,
    });
    if (config.source === "plex") return getPlexListings(config);
    if (config.source === "pluto") return getPlutoListings(config);
    if (isFastSource(config.source)) return getFastListings(config);

    const data = await getTVListingsWithLookup(config);
    const { data: filtered, unmatched } = filterChannels(data, config.channels);
    if (unmatched.length > 0) {
        console.warn(`${lineup.name}: channels not in this lineup any more: ${unmatched.join(", ")}`);
    }
    return filtered;
}

const countProgrammes = (data: GridApiResponse) => data.channels.reduce((n, c) => n + c.events.length, 0);

export async function runGuide(settings: Settings): Promise<Omit<RunStatus, "running" | "lastStart">> {
    const results: LineupResult[] = [];
    const merged: MergeListingInput[] = [];
    const active = settings.lineups.filter((l) => l.enabled && l.selected.length > 0);

    if (active.length === 0) {
        return {
            lastEnd: new Date().toISOString(),
            lastOk: false,
            lastMessage: "No lineup has any channels ticked, so there is nothing to build.",
            results,
        };
    }

    console.log(`Building ${settings.days}-day guide for ${active.length} lineup(s)`);
    for (const lineup of active) {
        const file = lineupFileName(lineup, settings.lineups);
        console.log(`--- ${lineup.name} (${lineup.source}, ${lineup.selected.length} channel(s) ticked)`);
        try {
            const data = await fetchLineup(lineup, settings);
            const xml = buildXmltv(data, toListingConfig(lineup));
            writeGuide(file, xml);
            merged.push({ label: lineup.name, data });
            const programmes = countProgrammes(data);
            results.push({ id: lineup.id, name: lineup.name, file, channels: data.channels.length, programmes });
            console.log(`${lineup.name}: ${data.channels.length} channel(s), ${programmes} programme(s)`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`${lineup.name} failed: ${message}`);
            results.push({ id: lineup.id, name: lineup.name, file, channels: 0, programmes: 0, error: message });
        }
    }

    const failed = results.filter((r) => r.error).length;
    if (merged.length > 0) {
        const { data, stats } = mergeListings(merged, "first");
        writeGuide(mergedName, buildXmltv(data, toListingConfig(active[0]!)));
        console.log(`Merged guide: ${stats.channels} channel(s), ${stats.programmes} programme(s)`);
        return {
            lastEnd: new Date().toISOString(),
            lastOk: failed === 0,
            lastMessage:
                `Wrote ${mergedName}.xml with ${stats.channels} channels and ${stats.programmes} programmes` +
                (failed ? `; ${failed} lineup(s) failed and kept out of this run` : ""),
            results,
        };
    }

    return {
        lastEnd: new Date().toISOString(),
        lastOk: false,
        lastMessage: "Every lineup failed; the previous guide files were left in place.",
        results,
    };
}

export interface OutputFile {
    name: string;
    size: number;
    modified: string;
}

export function listOutputFiles(): OutputFile[] {
    if (!existsSync(outputDir)) return [];
    return readdirSync(outputDir)
        .filter((name) => /\.xml(\.gz)?$/.test(name))
        .map((name) => {
            const stat = statSync(join(outputDir, name));
            return { name, size: stat.size, modified: stat.mtime.toISOString() };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}
