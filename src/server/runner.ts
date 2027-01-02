/**
 * One guide build: fetch every enabled lineup, write per-lineup and merged
 * XMLTV files plus .gz copies into the output folder.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { applyGracenoteArtwork } from "../artwork.js";
import { gzipSync } from "node:zlib";
import { filterChannels } from "../channelfilter.js";
import { getPlexListings } from "../plex.js";
import { getPlutoListings } from "../pluto.js";
import { getFastListings, isFastSource } from "../fast.js";
import { getTVListingsWithLookup, type Channel, type GridApiResponse } from "../tvlistings.js";
import { getSdListings } from "../schedulesdirect.js";
import { mergeListings, type MergeListingInput } from "../merge.js";
import { buildXmltv } from "../xmltv.js";
import {
    applyShells,
    buildShell,
    fillGaps,
    findChannel,
    isPlaceholder,
    shiftEvents,
    type ResolvedSource,
    type ShellResult,
    type ShellSource,
} from "../shells.js";
import { assignShellIds, loadExtraSources, loadShells, saveShellIds } from "./shellstore.js";
import { isSelected, readChannelCache, selectionSet, toListingConfig, type ChannelRow } from "./channels.js";
import { requireSdAccount } from "./sdaccount.js";
import { dataDir, outputDir, writeAtomic, type Lineup, type Settings } from "./store.js";

export const mergedName = "guide";
/** File with only the shell channels, next to the merged guide. */
export const shellsName = "shells";

export interface LineupResult {
    id: string;
    name: string;
    file: string;
    channels: number;
    programmes: number;
    error?: string;
    /** True when this run reused the last download instead of fetching. */
    cached?: boolean;
    /** End of the last programme, i.e. how far ahead this lineup's guide reaches. */
    through?: string;
    /** Median of each channel's last programme end: what a typical channel reaches. */
    typical?: string;
    /** The channel whose guide ends soonest (channels with no programmes are left out). */
    shortest?: string;
    /** End of the last placeholder entry, when placeholders run past the real programmes. */
    padded?: string;
    /** Number of placeholder entries (channel-name-only titles or 12h+ blocks). */
    placeholders?: number;
    /** Channels asked for (ticked, or used by a shell) that the last download didn't have: "33.1 WITF". */
    missing?: string[];
}

/** Per-lineup refresh bookkeeping. */
export interface LineupState {
    /** Last successful download. */
    fetchedAt?: string;
    /** Last download attempt (successful or not). */
    attemptedAt?: string;
    ok?: boolean;
    error?: string;
    /** Checks in a row that brought back no guide data (failed or empty); 0 after one that did. */
    misses?: number;
    /** What the download covered; a change (ticks, days, lineup IDs) makes it due again. */
    signature?: string;
    /** The last download was missing something the source was still preparing. */
    incomplete?: boolean;
}

/**
 * Status dot for a lineup's last checks: ok (last check brought back guide data), warn (the last one didn't),
 * bad (2 or more in a row didn't). Undefined before its first check.
 */
export function lineupHealth(state: LineupState | undefined): "ok" | "warn" | "bad" | undefined {
    if (!state?.attemptedAt) return undefined;
    const misses = state.misses ?? (state.ok === false ? 1 : 0);
    return misses >= 2 ? "bad" : misses === 1 ? "warn" : "ok";
}

export interface RunStatus {
    running: boolean;
    lastStart?: string;
    lastEnd?: string;
    lastOk?: boolean;
    lastMessage?: string;
    results: LineupResult[];
    lineups?: Record<string, LineupState>;
    /** XML shells built in this run (only when /data/shells.yml defines any). */
    shells?: ShellResult[];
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
        artwork: settings.artwork,
    });
    if (config.source === "plex") return getPlexListings(config);
    if (config.source === "pluto") return getPlutoListings(config);
    if (isFastSource(config.source)) return getFastListings(config);
    if (config.source === "schedulesdirect")
        return getSdListings(config, requireSdAccount(), join(cacheDir, "schedulesdirect.json"));

    const data = await getTVListingsWithLookup(config);
    const { data: filtered, unmatched } = filterChannels(data, config.channels);
    await applyGracenoteArtwork(filtered, config.artwork, { cacheFile: join(dataDir, "cache", "artwork.json") });
    if (unmatched.length > 0) {
        console.warn(`${lineup.name}: channels not in this lineup any more: ${unmatched.join(", ")}`);
    }
    return filtered;
}

const countProgrammes = (data: GridApiResponse) => data.channels.reduce((n, c) => n + c.events.length, 0);

/**
 * Fills gaps in a fresh download from the previous one, per channel: cached programmes that haven't ended and
 * don't overlap anything fresh are added. Keeps a channel's guide when some of its requests failed (Plex 429s).
 * Changes `fresh` in place and reports what it added.
 */
export function fillFromCache(
    fresh: GridApiResponse,
    cached: GridApiResponse,
    now: number,
): { channels: number; programmes: number } {
    const old = new Map(cached.channels.map((c) => [c.channelId, c]));
    let channels = 0;
    let programmes = 0;
    for (const channel of fresh.channels) {
        const prev = old.get(channel.channelId);
        if (!prev) continue;
        const live = prev.events.filter((e) => Date.parse(e.endTime) > now);
        const added = fillGaps(channel.events, live);
        if (added.length === 0) continue;
        channel.events = [...channel.events, ...added].sort(
            (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime),
        );
        channels++;
        programmes += added.length;
    }
    return { channels, programmes };
}

/** ISO time of the latest programme end, or undefined. */
export function guideThrough(data: GridApiResponse | undefined): string | undefined {
    let max = -Infinity;
    for (const c of data?.channels ?? []) {
        for (const e of c.events) {
            const t = Date.parse(e.endTime);
            if (t > max) max = t;
        }
    }
    return Number.isFinite(max) ? new Date(max).toISOString() : undefined;
}

export { isPlaceholder };

const numberParts = (no: string | null | undefined) =>
    (no ?? "")
        .split(/[^\d]+/)
        .filter(Boolean)
        .map((n) => parseInt(n, 10));

/** Channel number order ("2.1" before "10"), channels without a number last, then by name. */
export function byNumberThenName(a: Channel, b: Channel): number {
    const pa = numberParts(a.channelNo);
    const pb = numberParts(b.channelNo);
    if (pa.length && !pb.length) return -1;
    if (!pa.length && pb.length) return 1;
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d) return d;
    }
    return a.callSign.localeCompare(b.callSign, undefined, { sensitivity: "base", numeric: true });
}

/**
 * How far ahead the lineup reaches with real programmes: furthest channel, typical (median) channel and
 * shortest channel, plus how far placeholder entries carry it.
 */
export function guideReach(
    data: GridApiResponse | undefined,
): Pick<LineupResult, "through" | "typical" | "shortest" | "padded" | "placeholders"> {
    const ends: number[] = [];
    let padded = -Infinity;
    let placeholders = 0;
    for (const c of data?.channels ?? []) {
        let max = -Infinity;
        for (const e of c.events) {
            const t = Date.parse(e.endTime);
            if (isPlaceholder(c, e)) {
                placeholders++;
                if (t > padded) padded = t;
            } else if (t > max) max = t;
        }
        if (Number.isFinite(max)) ends.push(max);
    }
    const iso = (t: number) => new Date(t).toISOString();
    ends.sort((a, b) => a - b);
    const result: ReturnType<typeof guideReach> = { placeholders };
    if (ends.length > 0) {
        result.through = iso(ends[ends.length - 1]!);
        result.typical = iso(ends[Math.floor((ends.length - 1) / 2)]!);
        result.shortest = iso(ends[0]!);
    }
    if (Number.isFinite(padded) && (!result.through || padded > Date.parse(result.through)))
        result.padded = iso(padded);
    return result;
}

const daysAhead = (iso: string | undefined, now: number) =>
    iso ? `${((Date.parse(iso) - now) / 86400_000).toFixed(1)} days ahead` : "no programmes";

const cacheDir = join(dataDir, "cache");

export function lineupSignature(lineup: Lineup, settings: Settings): string {
    return JSON.stringify([
        lineup.source,
        lineup.lineupId ?? "",
        lineup.headendId ?? "",
        lineup.device ?? "",
        lineup.country,
        lineup.postalCode,
        lineup.url ?? "",
        [...lineup.selected].sort(),
        settings.days,
        // Only part of the signature when set, so existing caches aren't all invalidated on upgrade.
        ...(settings.artwork && settings.artwork !== "auto" ? [settings.artwork] : []),
    ]);
}

/**
 * Whether the lineup's last download asked for this channel. Channels ticked or used by a shell since then
 * come with the next download.
 */
export function askedFor(state: LineupState | undefined, channel: string): boolean {
    try {
        const asked = (JSON.parse(state?.signature ?? "[]") as unknown[])[7]; // the channels in lineupSignature
        const key = channel.trim().toLowerCase();
        return Array.isArray(asked) && asked.some((c) => String(c).trim().toLowerCase() === key);
    } catch {
        return false;
    }
}

/** Channels the last download asked for and didn't get, with the names the saved channel list has for them. */
export function missingChannels(
    lineup: Lineup,
    data: GridApiResponse,
    state: LineupState | undefined,
    rows: ChannelRow[] = readChannelCache(lineup)?.channels ?? [],
): string[] {
    const missing = new Set<string>();
    for (const wanted of lineup.selected) {
        if (!askedFor(state, wanted) || findChannel(data, wanted)) continue;
        const row = rows.find((r) => isSelected(r, new Set([wanted.trim().toLowerCase()])));
        if (row && findChannel(data, row.id)) continue;
        missing.add(row ? [row.number, row.name].filter(Boolean).join(" ") : wanted);
    }
    return [...missing];
}

/** The lineup's own cadence, or the global one. */
export function lineupHours(lineup: Lineup, settings: Settings): number {
    return lineup.refreshHours ?? settings.refreshHours;
}

/** When the lineup should next be downloaded (epoch ms; 0 = now). */
export function lineupNextAt(lineup: Lineup, settings: Settings, state: LineupState | undefined): number {
    if (!state?.fetchedAt || state.signature !== lineupSignature(lineup, settings)) {
        // Never fetched, or its ticks/settings changed. After a failure, retry within the hour.
        return state?.attemptedAt && state.ok === false
            ? Date.parse(state.attemptedAt) + Math.min(1, lineupHours(lineup, settings)) * 3600_000
            : 0;
    }
    const hours = lineupHours(lineup, settings);
    if (state.ok === false && state.attemptedAt) {
        return Date.parse(state.attemptedAt) + Math.min(1, hours) * 3600_000;
    }
    return Date.parse(state.fetchedAt) + (state.incomplete ? Math.min(1, hours) : hours) * 3600_000;
}

/**
 * Channels that shells use from each lineup (by lineup ID). They are downloaded with the lineup even when they
 * aren't ticked, so a shell source never goes missing because of a tick.
 */
export function shellChannelsByLineup(settings: Settings, shells = loadShells().shells): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const shell of shells) {
        if (shell.active === false) continue;
        for (const s of shell.sources) {
            if (!s.lineup || !s.channel) continue;
            const k = s.lineup.trim().toLowerCase();
            const lineup =
                settings.lineups.find((l) => l.id.toLowerCase() === k) ??
                settings.lineups.find((l) => l.name.trim().toLowerCase() === k);
            if (lineup) out.set(lineup.id, [...(out.get(lineup.id) ?? []), s.channel]);
        }
    }
    return out;
}

/**
 * The part of a lineup's download that belongs in the guide: only channels ticked in the admin page. Channels
 * downloaded just for a shell, or left in an older saved download, are kept out (shells still get the full
 * download). Matching uses the lineup's channel list, the same rows the admin page ticks; with no channel list
 * saved yet, the download is used as is.
 */
export function tickedChannels(
    lineup: Lineup,
    data: GridApiResponse,
    rows: ChannelRow[] | undefined = readChannelCache(lineup)?.channels,
): GridApiResponse {
    if (!rows?.length) return data;
    const set = selectionSet(lineup);
    const ticked = new Set<string>();
    for (const row of rows) if (isSelected(row, set)) ticked.add(row.id.trim().toLowerCase());
    const tail = (id: string) => id.replace(/^[a-z]+-/, "");
    return {
        ...data,
        channels: data.channels.filter((c) => {
            const id = c.channelId.trim().toLowerCase();
            return ticked.has(id) || ticked.has(tail(id));
        }),
    };
}

/** Enabled lineups with something to download: ticked channels plus channels shells use. */
export function activeLineups(settings: Settings, extra = shellChannelsByLineup(settings)): Lineup[] {
    return settings.lineups
        .map((l) => {
            const more = (extra.get(l.id) ?? []).filter(
                (c) => !l.selected.some((x) => x.toLowerCase() === c.toLowerCase()),
            );
            return more.length ? { ...l, selected: [...l.selected, ...new Set(more)] } : l;
        })
        .filter((l) => l.enabled && l.selected.length > 0);
}

function readCache(id: string): GridApiResponse | undefined {
    const path = join(cacheDir, `${id}.json`);
    if (!existsSync(path)) return undefined;
    try {
        return JSON.parse(readFileSync(path, "utf-8")) as GridApiResponse;
    } catch {
        return undefined;
    }
}

function writeCache(id: string, data: GridApiResponse): void {
    mkdirSync(cacheDir, { recursive: true });
    writeAtomic(join(cacheDir, `${id}.json`), JSON.stringify(data));
}

/**
 * Downloads the lineups that are due (or all with `force`), reuses the last
 * download for the rest, and rewrites the per-lineup and merged files.
 */
export async function runGuide(
    settings: Settings,
    states: Record<string, LineupState>,
    force = false,
    now = Date.now(),
    /** Rebuild every file from the saved downloads only; nothing is fetched. */
    cacheOnly = false,
    /** Download only this lineup (by ID), now; the others use their saved downloads. */
    only?: string,
    /** Saves new shell IDs; the build process leaves that to the server, so only one of them writes shells.yml. */
    saveIds: typeof saveShellIds = saveShellIds,
): Promise<Omit<RunStatus, "running" | "lastStart">> {
    const results: LineupResult[] = [];
    const merged: MergeListingInput[] = [];
    const active = activeLineups(settings);
    const nextStates: Record<string, LineupState> = {};
    const lineupData = new Map<string, GridApiResponse>();
    /** Per-lineup files to write once shells are known (channels a shell uses are left out of them). */
    const lineupFiles: Array<{ lineup: Lineup; file: string; data: GridApiResponse }> = [];

    if (active.length === 0) {
        return {
            lastEnd: new Date().toISOString(),
            lastOk: false,
            lastMessage: "No lineup has any channels ticked (or used by a shell), so there is nothing to build.",
            results,
            lineups: states,
        };
    }

    const due = cacheOnly
        ? []
        : only
          ? active.filter((l) => l.id === only)
          : active.filter((l) => force || lineupNextAt(l, settings, states[l.id]) <= now);
    if (cacheOnly) console.log("Rebuilding from saved downloads only (nothing is downloaded)");
    console.log(
        `Building ${settings.days}-day guide: downloading ${due.length} of ${active.length} lineup(s)` +
            (due.length < active.length ? ", reusing the last download for the rest" : ""),
    );
    for (const lineup of active) {
        const file = lineupFileName(lineup, settings.lineups);
        const state: LineupState = { ...states[lineup.id] };
        const cached = readCache(lineup.id);
        const isDue = due.includes(lineup) || (!cached && !cacheOnly);
        let data: GridApiResponse | undefined;
        if (!cached && cacheOnly) {
            results.push({
                id: lineup.id,
                name: lineup.name,
                file,
                channels: 0,
                programmes: 0,
                error: "no saved download yet, so it was left out (use Build guide now)",
            });
            nextStates[lineup.id] = state;
            continue;
        }
        if (isDue) {
            console.log(
                `--- ${lineup.name} (${lineup.source}, ${lineup.selected.length} channel(s) ticked or used by shells)`,
            );
            state.attemptedAt = new Date(now).toISOString();
            try {
                data = await fetchLineup(lineup, settings);
                if (cached) {
                    const kept = fillFromCache(data, cached, now);
                    if (kept.programmes)
                        console.warn(
                            `${lineup.name}: kept ${kept.programmes} programme(s) from the last download for ` +
                                `${kept.channels} channel(s) where this download had gaps (e.g. rate-limited requests)`,
                        );
                }
                writeCache(lineup.id, data);
                Object.assign(state, {
                    ok: true,
                    error: undefined,
                    fetchedAt: state.attemptedAt,
                    signature: lineupSignature(lineup, settings),
                    incomplete: data.incomplete,
                });
                const programmes = countProgrammes(data);
                state.misses = programmes > 0 ? 0 : (state.misses ?? 0) + 1;
                const reach = guideReach(data);
                results.push({
                    id: lineup.id,
                    name: lineup.name,
                    file,
                    channels: data.channels.length,
                    programmes,
                    ...reach,
                });
                console.log(
                    `${lineup.name}: ${data.channels.length} channel(s), ${programmes} programme(s), ` +
                        `guide reaches ${reach.through ?? "-"} (furthest channel ${daysAhead(reach.through, now)}, ` +
                        `typical channel ${daysAhead(reach.typical, now)}, shortest ${daysAhead(reach.shortest, now)}; ` +
                        (reach.placeholders
                            ? `${reach.placeholders} placeholder entr${reach.placeholders === 1 ? "y" : "ies"} left out` +
                              (reach.padded ? `, which pad it to ${reach.padded}` : "") +
                              "; "
                            : "") +
                        `asked for ${settings.days})`,
                );
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                Object.assign(state, { ok: false, error: message, misses: (state.misses ?? 0) + 1 });
                console.error(`${lineup.name} failed: ${message}`);
                data = cached;
                results.push({
                    id: lineup.id,
                    name: lineup.name,
                    file,
                    channels: cached?.channels.length ?? 0,
                    programmes: cached ? countProgrammes(cached) : 0,
                    error: message + (cached ? " (kept its last download)" : ""),
                    cached: Boolean(cached),
                    ...guideReach(cached),
                });
            }
        } else {
            data = cached;
            results.push({
                id: lineup.id,
                name: lineup.name,
                file,
                channels: cached!.channels.length,
                programmes: countProgrammes(cached!),
                cached: true,
                ...guideReach(cached),
            });
        }
        nextStates[lineup.id] = state;
        if (data) {
            const missing = missingChannels(lineup, data, state);
            if (missing.length) {
                results.at(-1)!.missing = missing;
                console.warn(`${lineup.name}: its last download didn't have ${missing.join(", ")}`);
            }
            // Shells see everything downloaded; the guide and per-lineup files only get ticked channels.
            const own = settings.lineups.find((l) => l.id === lineup.id) ?? lineup;
            const shown = tickedChannels(own, data);
            const hidden = data.channels.length - shown.channels.length;
            if (hidden) console.log(`${lineup.name}: ${hidden} unticked channel(s) kept out of the guide`);
            merged.push({ label: lineup.name, data: shown });
            lineupData.set(lineup.id, data);
            lineupFiles.push({ lineup, file, data: shown });
        }
    }

    const failed = results.filter((r) => r.error).length;
    if (merged.length > 0) {
        const { data: pooled, stats } = mergeListings(merged, "first");
        const shells = await runShells(settings, lineupData, force && !only, now, cacheOnly, nextStates, saveIds);
        const data = shells ? applyShells(pooled, shells.channels, shells.replaced) : pooled;
        // Shells come first in the guide, in channel-number order (no number: after them, A to Z); the rest follow
        // in their usual number order.
        const firstChannels = shells ? [...shells.channels].sort(byNumberThenName).map((c) => c.channelId) : undefined;
        if (shells) {
            writeGuide(
                shellsName,
                buildXmltv({ channels: shells.channels }, { ...toListingConfig(active[0]!), firstChannels }),
            );
            stats.channels = data.channels.length;
            stats.programmes = countProgrammes(data);
        }
        for (const { lineup, file, data: own } of lineupFiles) {
            const kept = shells ? { channels: own.channels.filter((c) => !shells.replaced.has(c.channelId)) } : own;
            writeGuide(file, buildXmltv(kept, toListingConfig(lineup)));
        }
        writeGuide(mergedName, buildXmltv(data, { ...toListingConfig(active[0]!), firstChannels }));
        console.log(`Merged guide: ${stats.channels} channel(s), ${stats.programmes} programme(s)`);
        return {
            ...(shells ? { shells: shells.results } : {}),
            lastEnd: new Date().toISOString(),
            lastOk: failed === 0,
            lastMessage:
                `Wrote ${mergedName}.xml with ${stats.channels} channels and ${stats.programmes} programmes` +
                (cacheOnly
                    ? " (rebuilt from saved downloads, nothing downloaded)"
                    : ` (downloaded ${due.length} of ${active.length} lineups)`) +
                (failed ? `; ${failed} lineup(s) failed` : "") +
                (shells
                    ? `; ${shells.channels.length} of ${shells.results.length} shell(s) built` +
                      (shells.warnings.length ? ` (${shells.warnings.length} warning(s), see the log)` : "")
                    : ""),
            results,
            lineups: nextStates,
        };
    }

    return {
        lastEnd: new Date().toISOString(),
        lastOk: false,
        lastMessage: "Every lineup failed; the previous guide files were left in place.",
        results,
        lineups: nextStates,
    };
}

/**
 * Builds the shells in /data/shells.yml from this run's lineup data and their extra XMLTV sources.
 * Returns undefined when no shells are defined, so builds without shells are unchanged.
 */
export async function runShells(
    settings: Settings,
    lineupData: Map<string, GridApiResponse>,
    force: boolean,
    now: number,
    cacheOnly = false,
    states: Record<string, LineupState> = {},
    saveIds: typeof saveShellIds = saveShellIds,
): Promise<{ channels: Channel[]; replaced: Set<string>; results: ShellResult[]; warnings: string[] } | undefined> {
    const loaded = loadShells();
    for (const w of loaded.warnings) console.warn(`shells.yml: ${w}`);
    if (loaded.shells.length === 0) return undefined;

    const findLineup = (key: string) => {
        const k = key.trim().toLowerCase();
        return (
            settings.lineups.find((l) => l.id.toLowerCase() === k) ??
            settings.lineups.find((l) => l.name.trim().toLowerCase() === k)
        );
    };
    const assigned = assignShellIds(loaded, (s) => {
        const lineup = s.lineup ? findLineup(s.lineup) : undefined;
        if (lineup?.source !== "gracenote" && lineup?.source !== "schedulesdirect") return undefined;
        const id = findChannel(lineupData.get(lineup.id), s.channel)?.channelId;
        return id && /^\d+$/.test(id) ? id : undefined;
    });
    // Only save an ID once every lineup source resolves, so a typo in a lineup or channel name doesn't lock in
    // a name-based ID where a Gracenote one was meant. Until then the shell uses the ID for this build only.
    const resolves = (s: ShellSource) => {
        if (!s.lineup) return true;
        const lineup = findLineup(s.lineup);
        return Boolean(lineup && findChannel(lineupData.get(lineup.id), s.channel));
    };
    const ready = assigned.filter((a) => loaded.shells.find((s) => s.id === a.id)?.sources.every(resolves));
    if (ready.length > 0) {
        saveIds(ready);
        console.log(`New shell IDs saved: ${ready.map((a) => `${a.name} = ${a.id}`).join(", ")}`);
    }
    const waiting = assigned.filter((a) => !ready.includes(a));
    if (waiting.length > 0) {
        console.warn(
            `Shell IDs not saved yet (a lineup source isn't found, see below): ` +
                waiting.map((a) => `${a.name} = ${a.id} for now`).join(", "),
        );
    }

    const live = loaded.shells.filter((s) => s.active !== false);
    const extra = await loadExtraSources(live, {
        days: settings.days,
        maxAgeHours: settings.refreshHours,
        force,
        now,
        cacheOnly,
    });
    const channels: Channel[] = [];
    const replaced = new Set<string>();
    const results: ShellResult[] = [];
    for (const shell of live) {
        const taken: string[] = [];
        const sources = shell.sources.map((s): ResolvedSource => {
            let label: string;
            let channel: Channel | undefined;
            let error: string | undefined;
            let cached = false;
            if (s.lineup) {
                const lineup = findLineup(s.lineup);
                label = `${lineup?.name ?? s.lineup} / ${s.channel}`;
                const data = lineup ? lineupData.get(lineup.id) : undefined;
                channel = findChannel(data, s.channel);
                if (!lineup) error = `no lineup called "${s.lineup}"`;
                else if (!data) error = "that lineup has no guide data (disabled, nothing ticked, or failed)";
                else if (!channel)
                    // Shell channels are downloaded ticked or not, so a tick is never the reason.
                    error = askedFor(states[lineup.id], s.channel)
                        ? `"${s.channel}" wasn't in that lineup's last download`
                        : `"${s.channel}" isn't downloaded yet; it comes with that lineup's next download`;
                if (channel) taken.push(channel.channelId);
            } else {
                const key = s.url ? `url:${s.url}` : `file:${s.file}`;
                const name = (s.url ?? s.file ?? "").split(/[/\\]/).pop() || key;
                label = `${name} / ${s.channel}`;
                const got = extra.get(key);
                channel = findChannel(got?.data, s.channel);
                cached = Boolean(got?.cached && got.error);
                if (!got?.data) error = got?.error ?? "not downloaded";
                else if (!channel) error = `"${s.channel}" isn't in that XMLTV file`;
            }
            if (channel && s.offset) channel = { ...channel, events: shiftEvents(channel.events, s.offset) };
            return { label, channel, ...(error ? { error } : {}), ...(cached ? { cached } : {}) };
        });
        const { channel, result } = buildShell(shell, sources, now);
        results.push(result);
        if (channel) {
            channels.push(channel);
            taken.forEach((id) => replaced.add(id));
        }
        const used = result.sources.filter((s) => s.used).map((s) => s.label);
        console.log(
            `Shell ${shell.name} (${shell.id}, ${shell.mode}): ` +
                (channel ? `${result.programmes} programme(s) from ${used.join(" + ")}` : `empty, ${result.error}`) +
                result.sources
                    .map(
                        (s) =>
                            `\n    ${s.label}: ` +
                            (s.error && !s.cached
                                ? s.error
                                : `${(s.hours ?? 0).toFixed(1)}h ahead, richness ${(s.richness ?? 0).toFixed(1)}` +
                                  (s.borrowed
                                      ? `, filled in details of ${s.borrowed} programme(s) (${s.borrowedPictures} picture(s))`
                                      : "") +
                                  (s.cached ? ` (download failed, used last good copy: ${s.error})` : "")),
                    )
                    .join(""),
        );
    }
    return { channels, replaced, results, warnings: loaded.warnings };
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
