/**
 * Shell settings (/data/shells.yml) and the extra XMLTV sources shells can use.
 *
 * shells.yml is edited by hand for now. mGuide only ever writes one thing back into it: the `id` of a shell that
 * doesn't have one yet, so the ID stays the same from then on even if the name or Gracenote ID changes later.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMap, isSeq, parseDocument, stringify } from "yaml";
import { decodeBody, fetchBytes, toEvent } from "../fast.js";
import { findChannel, newShellId, type Shell, type ShellSource } from "../shells.js";
import type { Channel, GridApiResponse } from "../tvlistings.js";
import { parseGuide } from "../xmltvparse.js";
import { dataDir, writeAtomic } from "./store.js";

export const shellsFile = process.env["SHELLS_FILE"] || join(dataDir, "shells.yml");
const sourceCacheDir = () => join(dataDir, "cache", "shells");

interface RawShell {
    id?: unknown;
    name?: unknown;
    gracenote?: unknown;
    mode?: unknown;
    borrow?: unknown;
    locked?: unknown;
    active?: unknown;
    number?: unknown;
    icon?: unknown;
    tuner?: unknown;
    /** The tuner link's name before mCast became mTuner; still read from older shells.yml files. */
    mcast?: unknown;
    sources?: unknown;
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());

function cleanSource(raw: unknown): ShellSource | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const r = raw as Record<string, unknown>;
    const channel = str(r["channel"]);
    const offset = Number(r["offset"] ?? 0);
    const source: ShellSource = { channel };
    if (str(r["lineup"])) source.lineup = str(r["lineup"]);
    else if (str(r["url"])) source.url = str(r["url"]);
    else if (str(r["file"])) source.file = str(r["file"]);
    else return undefined;
    if (!channel) return undefined;
    if (Number.isFinite(offset) && offset !== 0) source.offset = Math.round(offset);
    return source;
}

export interface LoadedShells {
    shells: Shell[];
    /** Shells (by position in the file) that have no id yet. */
    missingIds: number[];
    warnings: string[];
}

/** Parses shells.yml text. Shells without an id get a provisional one; see `assignShellIds`. */
export function parseShells(text: string): LoadedShells {
    const doc = parseDocument(text);
    const json = (doc.toJS() ?? {}) as { shells?: RawShell[] };
    const shells: Shell[] = [];
    const missingIds: number[] = [];
    const warnings: string[] = [];
    (Array.isArray(json.shells) ? json.shells : []).forEach((raw, index) => {
        const name = str(raw?.name);
        const sources = (Array.isArray(raw?.sources) ? raw.sources : []).map(cleanSource);
        if (!name) {
            warnings.push(`shell ${index + 1} has no name, so it was skipped`);
            return;
        }
        if (sources.some((s) => !s)) warnings.push(`${name}: a source is missing lineup/url/file or channel`);
        const valid = sources.filter((s): s is ShellSource => Boolean(s));
        const inactive = raw.active === false || str(raw.active).toLowerCase() === "false";
        // An inactive shell may have no sources yet (a placeholder); an active one needs at least one.
        if (valid.length === 0 && !inactive) {
            warnings.push(`${name} has no usable sources, so it was skipped (untick Active to keep it without any)`);
            return;
        }
        const shell: Shell = {
            id: str(raw.id),
            name,
            mode: str(raw.mode).toLowerCase() === "blended" ? "blended" : "whole",
            ...(raw.borrow === false || str(raw.borrow).toLowerCase() === "false" ? { borrow: false } : {}),
            locked: raw.locked === true || str(raw.locked).toLowerCase() === "true",
            ...(inactive ? { active: false } : {}),
            sources: valid,
        };
        if (str(raw.gracenote)) shell.gracenote = str(raw.gracenote);
        if (str(raw.number)) shell.number = str(raw.number);
        if (str(raw.icon)) shell.icon = str(raw.icon);
        const tuner = str(raw.tuner) || str(raw.mcast);
        if (tuner) shell.tuner = tuner;
        if (!shell.id) missingIds.push(shells.length);
        shells.push(shell);
    });
    return { shells, missingIds, warnings };
}

/** The last reading of shells.yml: parsing hundreds of shells is slow, and the admin page asks every 5 seconds. */
let lastRead: { key: string; loaded: LoadedShells } | undefined;

export function loadShells(): LoadedShells {
    if (!existsSync(shellsFile)) return { shells: [], missingIds: [], warnings: [] };
    try {
        // mGuide replaces the file when it saves, so the inode changes even within one tick of the clock.
        const { ino, mtimeMs, size } = statSync(shellsFile);
        const key = `${ino}:${mtimeMs}:${size}`;
        if (lastRead?.key !== key) lastRead = { key, loaded: parseShells(readFileSync(shellsFile, "utf-8")) };
        // Callers change what they get (IDs, filled numbers), so each gets a copy.
        return structuredClone(lastRead.loaded);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { shells: [], missingIds: [], warnings: [`could not read ${shellsFile}: ${message}`] };
    }
}

/**
 * Gives every shell without an id its permanent one: the Gracenote station ID (set on the shell, or the
 * station ID of its first source in a Gracenote lineup), else the name slug. Clashes get _2, _3, ...
 * `gracenoteIdOf` returns the station ID a source maps to, if any.
 */
export function assignShellIds(
    loaded: LoadedShells,
    gracenoteIdOf: (source: ShellSource) => string | undefined,
): Array<{ name: string; id: string }> {
    const taken = new Set(loaded.shells.filter((s) => s.id).map((s) => s.id));
    const assigned: Array<{ name: string; id: string }> = [];
    for (const index of loaded.missingIds) {
        const shell = loaded.shells[index]!;
        const gracenote = shell.gracenote || shell.sources.map(gracenoteIdOf).find(Boolean);
        const base = newShellId({ name: shell.name, gracenote });
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
        taken.add(id);
        shell.id = id;
        assigned.push({ name: shell.name, id });
    }
    loaded.missingIds = [];
    return assigned;
}

/** Writes newly assigned ids into shells.yml text, keeping the rest of the file (comments too). */
export function writeShellIds(text: string, ids: Array<{ name: string; id: string }>): string {
    const doc = parseDocument(text);
    const list = doc.get("shells");
    if (!isSeq(list)) return text;
    for (const item of list.items) {
        if (!isMap(item) || str(item.get("id"))) continue;
        const hit = ids.find((i) => i.name === str(item.get("name")));
        if (!hit) continue;
        // Put the id first so it's easy to spot.
        item.items.unshift(doc.createPair("id", hit.id));
        ids.splice(ids.indexOf(hit), 1);
    }
    return doc.toString();
}

export function saveShellIds(ids: Array<{ name: string; id: string }>): void {
    if (ids.length === 0 || !existsSync(shellsFile)) return;
    try {
        writeAtomic(shellsFile, writeShellIds(readFileSync(shellsFile, "utf-8"), [...ids]));
    } catch (error) {
        console.warn(`Could not save shell IDs into ${shellsFile}:`, error);
    }
}

// ---------- extra XMLTV sources (url / file) ----------

interface SourceCache {
    fetchedAt: string;
    data: GridApiResponse;
}

const cachePath = (key: string) =>
    join(sourceCacheDir(), `${createHash("sha1").update(key).digest("hex").slice(0, 16)}.json`);

function readSourceCache(key: string): SourceCache | undefined {
    try {
        return JSON.parse(readFileSync(cachePath(key), "utf-8")) as SourceCache;
    } catch {
        return undefined;
    }
}

function writeSourceCache(key: string, data: GridApiResponse, at: number): void {
    mkdirSync(sourceCacheDir(), { recursive: true });
    writeAtomic(cachePath(key), JSON.stringify({ fetchedAt: new Date(at).toISOString(), data }));
}

/** Turns an XMLTV document into channels, keeping only `wanted` channels within the time window. */
export function xmltvToGrid(xml: string, wanted: string[], from: number, to: number): GridApiResponse {
    const guide = parseGuide(xml);
    const all: GridApiResponse = {
        channels: guide.channels.map(
            (c): Channel => ({
                callSign: c.sub || c.name,
                affiliateName: c.name,
                affiliateCallSign: null,
                channelId: c.id,
                channelNo: c.number || null,
                events: [],
                id: c.id,
                stationGenres: [],
                stationFilters: [],
                thumbnail: c.icon || null,
            }),
        ),
    };
    const keep = new Set(wanted.map((w) => findChannel(all, w)).filter((c): c is Channel => Boolean(c)));
    return {
        channels: [...keep].map((c) => ({
            ...c,
            events: (guide.programmes.get(c.channelId) ?? [])
                .filter((p) => p.stop > from && p.start < to)
                .map((p) => toEvent(p, { name: c.affiliateName ?? c.callSign, number: c.channelNo ?? "" })),
        })),
    };
}

export interface ExtraSourceData {
    data?: GridApiResponse;
    error?: string;
    cached?: boolean;
}

/**
 * Downloads (or reads) each extra XMLTV URL/file once per build, keeping only the channels shells use.
 * A copy is cached; it is reused while fresh (`maxAgeHours`) and whenever the download fails.
 */
export async function loadExtraSources(
    shells: Shell[],
    options: { days: number; maxAgeHours: number; force?: boolean; now?: number; cacheOnly?: boolean },
): Promise<Map<string, ExtraSourceData>> {
    const now = options.now ?? Date.now();
    const wanted = new Map<string, string[]>();
    for (const shell of shells) {
        for (const s of shell.sources) {
            const key = s.url ? `url:${s.url}` : s.file ? `file:${s.file}` : "";
            if (!key) continue;
            wanted.set(key, [...(wanted.get(key) ?? []), s.channel]);
        }
    }
    const from = now - 3600_000;
    const to = now + options.days * 24 * 3600_000;
    const out = new Map<string, ExtraSourceData>();
    for (const [key, channels] of wanted) {
        const cacheKey = `${key}|${[...new Set(channels)].sort().join(",")}`;
        const cache = readSourceCache(cacheKey);
        const fresh = cache && !options.force && now - Date.parse(cache.fetchedAt) < options.maxAgeHours * 3600_000;
        const isUrl = key.startsWith("url:");
        if ((fresh || (cache && options.cacheOnly)) && isUrl) {
            out.set(key, { data: cache!.data, cached: true });
            continue;
        }
        if (options.cacheOnly && isUrl) {
            out.set(key, { error: "no saved copy yet (use Build guide now)" });
            continue;
        }
        if (fresh && isUrl) {
            out.set(key, { data: cache.data, cached: true });
            continue;
        }
        const target = key.slice(key.indexOf(":") + 1);
        try {
            const bytes = isUrl ? await fetchBytes(target) : new Uint8Array(readFileSync(target));
            const data = xmltvToGrid(decodeBody(bytes), channels, from, to);
            writeSourceCache(cacheKey, data, now);
            out.set(key, { data });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`Shell source ${target} failed: ${message}` + (cache ? " (using its last good copy)" : ""));
            out.set(key, cache ? { data: cache.data, cached: true, error: message } : { error: message });
        }
    }
    return out;
}

// ---------- editing from the admin page ----------

/** IDs that are safe in XMLTV and in players' channel mappings. */
export function validShellId(id: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
}

/** Plain shells.yml form of a shell, leaving out defaults. */
function toYamlShell(shell: Shell): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (shell.id) out["id"] = shell.id;
    out["name"] = shell.name;
    if (shell.gracenote) out["gracenote"] = shell.gracenote;
    out["mode"] = shell.mode;
    if (shell.borrow === false) out["borrow"] = false;
    if (shell.locked) out["locked"] = true;
    if (shell.active === false) out["active"] = false;
    if (shell.number) out["number"] = shell.number;
    if (shell.icon) out["icon"] = shell.icon;
    if (shell.tuner) out["tuner"] = shell.tuner;
    out["sources"] = shell.sources.map((s) => {
        const src: Record<string, unknown> = {};
        if (s.lineup) src["lineup"] = s.lineup;
        else if (s.url) src["url"] = s.url;
        else if (s.file) src["file"] = s.file;
        src["channel"] = s.channel;
        if (s.offset) src["offset"] = s.offset;
        return src;
    });
    return out;
}

export function serializeShells(shells: Shell[]): string {
    return (
        "# XML shells, edited in the mGuide admin page (you can also edit this file by hand).\n" +
        "# See shells.example.yml in the repository for every option.\n" +
        stringify({ shells: shells.map(toYamlShell) })
    );
}

/**
 * Applies the admin page's list to the saved one. IDs can't be changed: a shell keeps its saved ID when the
 * page sends it back, and an ID the page sends that isn't saved is dropped (the build assigns one). A shell that
 * is locked in the file and still locked in the edit is kept exactly as saved, and a locked shell can't be
 * deleted; unlock it first.
 */
export function mergeShellEdits(
    saved: Shell[],
    incoming: unknown[],
): { shells: Shell[]; warnings: string[]; problems: string[] } {
    const parsed = parseShells(stringify({ shells: incoming }));
    const problems = [...parsed.warnings];
    const byId = new Map(saved.filter((s) => s.id).map((s) => [s.id, s]));
    const seen = new Set<string>();
    // `newId` is an ID typed in the page (e.g. a Gracenote station ID). Only used when the whole list parsed,
    // so positions line up.
    const typed = problems.length ? [] : incoming.map((raw) => str((raw as { newId?: unknown })?.newId));
    const shells = parsed.shells.map((shell, i) => {
        const old = shell.id ? byId.get(shell.id) : undefined;
        if (old) seen.add(old.id);
        if (old?.locked && shell.locked) return old;
        const next: Shell = { ...shell, id: old ? old.id : "" };
        const wanted = typed[i];
        if (wanted && wanted !== next.id) {
            if (!validShellId(wanted))
                problems.push(`${shell.name}: ID "${wanted}" can only use letters, numbers, "_", "-" and "."`);
            else next.id = wanted;
        }
        return next;
    });
    const kept = saved.filter((s) => s.locked && s.id && !seen.has(s.id));
    const ids = [...shells, ...kept].map((s) => s.id).filter(Boolean);
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i)))
        problems.push(`ID "${id}" is used by more than one shell`);
    const warnings: string[] = [];
    if (kept.length) warnings.push(`kept locked shell(s): ${kept.map((s) => s.name).join(", ")} (unlock to delete)`);
    return { shells: [...shells, ...kept], warnings, problems };
}

export function saveShells(shells: Shell[]): void {
    mkdirSync(dirname(shellsFile), { recursive: true });
    if (existsSync(shellsFile)) copyFileSync(shellsFile, shellsFile.replace(/\.ya?ml$/, "") + ".previous.yml");
    writeAtomic(shellsFile, serializeShells(shells));
}

/** Points shell sources at a lineup's new name after it is renamed (comments in the file are kept). */
export function renameLineupInShells(
    text: string,
    oldName: string,
    newName: string,
): { text: string; changed: number } {
    const doc = parseDocument(text);
    const list = doc.get("shells");
    let changed = 0;
    if (isSeq(list)) {
        for (const shell of list.items) {
            const sources = isMap(shell) ? shell.get("sources") : undefined;
            if (!isSeq(sources)) continue;
            for (const src of sources.items) {
                if (isMap(src) && str(src.get("lineup")).toLowerCase() === oldName.trim().toLowerCase()) {
                    src.set("lineup", newName);
                    changed++;
                }
            }
        }
    }
    return { text: changed ? doc.toString() : text, changed };
}

export function renameLineupInShellsFile(oldName: string, newName: string): number {
    if (!existsSync(shellsFile) || oldName.trim().toLowerCase() === newName.trim().toLowerCase()) return 0;
    const { text, changed } = renameLineupInShells(readFileSync(shellsFile, "utf-8"), oldName, newName);
    if (changed) writeAtomic(shellsFile, text);
    return changed;
}
