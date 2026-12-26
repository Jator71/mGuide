/**
 * mTuner audit: reads mTuner's channel playlist (its /playlist M3U) and compares each channel with the XML shells.
 * It finds mTuner channels with no shell, shell fields that are empty and mTuner has, and details of mTuner that differ
 * from the shell's. mGuide goes first: an empty shell field is filled from mTuner, and where both have a value mTuner is
 * the one corrected. Nothing changes until the admin page sends back what the user ticked.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Shell, ShellSource } from "../shells.js";
import type { Correction } from "./corrections.js";
import { validShellId } from "./shellstore.js";
import { dataDir, writeAtomic } from "./store.js";
import { nameKey } from "./suggest.js";

export interface TunerChannel {
    /** mTuner's channel key (the M3U channel-id), e.g. "espn". */
    id: string;
    name: string;
    number?: string;
    logo?: string;
    /** Whatever mTuner has as tvc-guide-stationid (a Gracenote ID, or something like "lane.3"). */
    stationId?: string;
    /** stationId when it is a Gracenote station ID (all digits). */
    gracenote?: string;
    /** The ID it has in the guide (tvg-id), which should be its shell's ID. */
    guideId?: string;
}

export const tunerFields = ["tuner", "guideId", "name", "number", "icon", "gracenote"] as const;
export type TunerField = (typeof tunerFields)[number];

export interface FieldCheck {
    field: TunerField;
    tuner: string;
    shell: string;
    /** same: nothing to do; missing: one side is empty; differs: both set but not equal. */
    state: "same" | "missing" | "differs";
    /** Which one gets the other's value. */
    to: "shell" | "tuner";
    /** Why mTuner can't take the shell's value. */
    blocked?: string;
    /** The value is a logo found in the iptv-org database, because mTuner has none for this channel. */
    lookedUp?: boolean;
}

/** Finds a logo by channel name, for channels mTuner has no logo for. */
export type LogoFinder = (name: string) => string | undefined;

export interface AuditRow {
    channel: TunerChannel;
    /** The shell this mTuner channel belongs to, if one was found. */
    shell?: { id: string; name: string; locked: boolean; active: boolean };
    /** How the shell was found: by its mTuner link, Gracenote ID, shell ID, or name. */
    match?: "tuner" | "gracenote" | "id" | "name";
    fields: FieldCheck[];
    /** Lineup channels with the same Gracenote ID, which a new shell would use as sources. */
    sources?: Array<{ lineup: string; channel: string; label: string }>;
    /** A looked-up logo a new shell would get, because mTuner has none for this channel. */
    foundLogo?: string;
}

/** "http://192.168.0.4:5589" -> "http://192.168.0.4:5589/playlist". A full playlist URL is used as it is. */
export function tunerPlaylistUrl(address: string): string {
    let text = address.trim();
    if (!text) return "";
    if (!/^https?:\/\//i.test(text)) text = "http://" + text;
    const url = new URL(text);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/playlist";
    return url.toString();
}

/**
 * Splits an #EXTINF line into its attributes and the display name after them. Attribute values may hold commas
 * ("Wine, Watches & Whiskey") and backslash-escaped quotes, so the name is whatever follows the comma that ends
 * the attribute list, not the line's last comma.
 */
export function parseExtinf(line: string): { attrs: Map<string, string>; name: string } {
    const attrs = new Map<string, string>();
    const head = /^#EXTINF:\s*-?[\d.]+/.exec(line);
    let rest = head ? line.slice(head[0].length) : line.replace(/^#EXTINF:?/, "");
    const pair = /^\s+([A-Za-z0-9_-]+)="((?:\\.|[^"\\])*)"/;
    for (let m = pair.exec(rest); m; m = pair.exec(rest)) {
        attrs.set(m[1]!.toLowerCase(), m[2]!.replace(/\\(.)/g, "$1").trim());
        rest = rest.slice(m[0].length);
    }
    const comma = rest.indexOf(",");
    return { attrs, name: comma >= 0 ? rest.slice(comma + 1).trim() : "" };
}

/** Channels from mTuner's M3U, keyed by channel-id (falling back to tvg-id). */
export function parseTunerM3u(text: string): TunerChannel[] {
    const out = new Map<string, TunerChannel>();
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("#EXTINF")) continue;
        const parsed = parseExtinf(line);
        const attr = (name: string) => parsed.attrs.get(name) ?? "";
        const id = attr("channel-id") || attr("tvg-id");
        if (!id || out.has(id)) continue;
        const name = parsed.name || attr("tvg-name") || id;
        const number = attr("channel-number") || attr("tvg-chno");
        const logo = attr("tvg-logo");
        const stationId = attr("tvc-guide-stationid");
        const guideId = attr("tvg-id");
        out.set(id, {
            id,
            name,
            ...(number ? { number } : {}),
            ...(logo ? { logo } : {}),
            ...(stationId ? { stationId } : {}),
            ...(/^\d{3,}$/.test(stationId) ? { gracenote: stationId } : {}),
            ...(guideId ? { guideId } : {}),
        });
    }
    return [...out.values()];
}

const cacheFile = () => join(dataDir, "tuner-channels.json");

export interface TunerSnapshot {
    url: string;
    fetchedAt: string;
    channels: TunerChannel[];
}

export function loadTunerSnapshot(): TunerSnapshot | undefined {
    try {
        return existsSync(cacheFile()) ? (JSON.parse(readFileSync(cacheFile(), "utf-8")) as TunerSnapshot) : undefined;
    } catch {
        return undefined;
    }
}

export function saveTunerSnapshot(snapshot: TunerSnapshot): void {
    writeAtomic(cacheFile(), JSON.stringify(snapshot, null, 1));
}

/** Downloads and parses mTuner's playlist. Throws with a readable message when that fails. */
export async function fetchTuner(address: string): Promise<TunerSnapshot> {
    const url = tunerPlaylistUrl(address);
    if (!url) throw new Error("Enter mTuner's address first (for example http://192.168.0.4:5589).");
    let text: string;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        text = await res.text();
    } catch (error) {
        throw new Error(`Could not reach mTuner at ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const channels = parseTunerM3u(text);
    if (!channels.length) throw new Error(`${url} answered, but it has no channels (is that mTuner's playlist?)`);
    return { url, fetchedAt: new Date().toISOString(), channels };
}

const valueOf = (c: TunerChannel, field: TunerField) =>
    ({ tuner: c.id, guideId: c.guideId, name: c.name, number: c.number, icon: c.logo, gracenote: c.gracenote })[
        field
    ] ?? "";

const shellValue = (s: Shell, field: TunerField) => (s[field === "guideId" ? "id" : field] ?? "").toString().trim();

/** Which side a field is corrected on. The mTuner link is mGuide's own note, so that one follows mTuner. */
const sideOf = (field: TunerField, shell: string): FieldCheck["to"] =>
    field === "tuner" || !shell ? "shell" : "tuner";

/** Why mTuner can't take this value, if it can't. */
function blockedFor(field: TunerField, value: string): string | undefined {
    if (field === "number" && !(/^\d{1,5}$/.test(value) && Number(value) > 0))
        return "mTuner's numbers are whole, from 1 to 99999";
    if (field === "gracenote" && !/^\d{3,}$/.test(value)) return "a Gracenote ID is digits only";
    if (field === "icon" && !/^https?:\/\//i.test(value)) return "the logo isn't a complete web address";
    return undefined;
}

function findShell(c: TunerChannel, shells: Shell[]): { shell: Shell; match: AuditRow["match"] } | undefined {
    const lower = (v: string | undefined) => (v ?? "").trim().toLowerCase();
    const tries: Array<[NonNullable<AuditRow["match"]>, (s: Shell) => boolean]> = [
        ["tuner", (s) => lower(s.tuner) === lower(c.id)],
        ["id", (s) => Boolean(c.guideId) && s.id === c.guideId],
        ["gracenote", (s) => Boolean(c.gracenote) && (s.gracenote === c.gracenote || s.id === c.gracenote)],
        ["id", (s) => Boolean(s.id) && (lower(s.id) === lower(c.id) || lower(s.id) === lower(c.stationId))],
        ["name", (s) => Boolean(nameKey(c.name)) && nameKey(s.name) === nameKey(c.name)],
    ];
    for (const [match, test] of tries) {
        const shell = shells.find(test);
        if (shell) return { shell, match };
    }
    return undefined;
}

export interface LineupRows {
    name: string;
    channels: Array<{ id: string; name: string; number: string; gracenoteId: string }>;
}

/**
 * Lineup channels a new shell would use as sources: those with the channel's Gracenote ID, or, when it has none
 * (or none match), those with the same name (e.g. Stirr's "170 Wine, Watches & Whiskey").
 */
function sourcesFor(c: TunerChannel, lineups: LineupRows[]): NonNullable<AuditRow["sources"]> {
    const pick = (test: (ch: LineupRows["channels"][number]) => boolean) => {
        const out: NonNullable<AuditRow["sources"]> = [];
        for (const lineup of lineups)
            for (const ch of lineup.channels)
                if (test(ch))
                    out.push({
                        lineup: lineup.name,
                        channel: ch.id,
                        label: `${lineup.name} / ${ch.number ? ch.number + " " : ""}${ch.name}`,
                    });
        return out;
    };
    const byGracenote = c.gracenote ? pick((ch) => ch.gracenoteId === c.gracenote) : [];
    if (byGracenote.length) return byGracenote;
    const key = nameKey(c.name);
    return key ? pick((ch) => nameKey(ch.name) === key) : [];
}

/** One row per mTuner channel: its shell (if any) and how each field compares. */
export function auditTuner(
    channels: TunerChannel[],
    shells: Shell[],
    lineups: LineupRows[] = [],
    findLogo?: LogoFinder,
): AuditRow[] {
    return channels.map((channel) => {
        const found = findShell(channel, shells);
        if (!found) {
            const foundLogo = channel.logo ? undefined : findLogo?.(channel.name);
            return {
                channel,
                fields: [],
                sources: sourcesFor(channel, lineups),
                ...(foundLogo ? { foundLogo } : {}),
            };
        }
        const { shell, match } = found;
        const fields = tunerFields
            .map((field): FieldCheck | undefined => {
                const tuner = valueOf(channel, field);
                const current = shellValue(shell, field);
                // A shell gets its ID from the build, never from mTuner.
                if (tuner === current || (field === "guideId" && !current))
                    return tuner && current ? { field, tuner, shell: current, state: "same", to: "tuner" } : undefined;
                const to = sideOf(field, current);
                const blocked = to === "tuner" ? blockedFor(field, current) : undefined;
                const state = tuner && current ? "differs" : "missing";
                return { field, tuner, shell: current, state, to, ...(blocked ? { blocked } : {}) };
            })
            .filter((f): f is FieldCheck => Boolean(f));
        // Only a shell with no logo at all gets a looked-up one; it never competes with a logo already set.
        if (!channel.logo && !shellValue(shell, "icon")) {
            const logo = findLogo?.(shell.name);
            if (logo)
                fields.push({ field: "icon", tuner: logo, shell: "", state: "missing", to: "shell", lookedUp: true });
        }
        return {
            channel,
            shell: { id: shell.id, name: shell.name, locked: shell.locked, active: shell.active !== false },
            match,
            fields,
        };
    });
}

export interface TunerApply {
    /** Field changes: mTuner channel ID -> fields to copy from mTuner onto its shell. */
    update?: Array<{ channel: string; fields: TunerField[] }>;
    /** Corrections of mTuner: mTuner channel ID -> fields to copy from its shell to mTuner. */
    correct?: Array<{ channel: string; fields: TunerField[] }>;
    /** mTuner channel IDs that get a new shell. */
    create?: string[];
    /** Look up logos mTuner doesn't have, as the audit the user ticked did. */
    logos?: boolean;
}

export interface TunerApplyResult {
    shells: Shell[];
    updated: string[];
    created: string[];
    skipped: string[];
}

/**
 * Applies what the user ticked, using mTuner values from the saved snapshot (never values sent by the page).
 * Locked shells are left alone. New shells are inactive until the user checks them, with the Gracenote ID as their
 * ID when it is free, and lineup channels that share that Gracenote ID as their sources.
 */
export function applyTuner(
    existing: Shell[],
    channels: TunerChannel[],
    picks: TunerApply,
    lineups: LineupRows[] = [],
    findLogo?: LogoFinder,
): TunerApplyResult {
    const shells = existing.map((s) => ({ ...s, sources: [...s.sources] }));
    const byChannel = new Map(channels.map((c) => [c.id, c]));
    const result: TunerApplyResult = { shells, updated: [], created: [], skipped: [] };

    for (const pick of picks.update ?? []) {
        const channel = byChannel.get(pick.channel);
        if (!channel) {
            result.skipped.push(`${pick.channel} (no longer in mTuner)`);
            continue;
        }
        const found = findShell(channel, shells);
        if (!found) {
            result.skipped.push(`${channel.name} (no shell)`);
            continue;
        }
        const { shell } = found;
        if (shell.locked) {
            result.skipped.push(`${shell.name} (locked)`);
            continue;
        }
        let touched = false;
        for (const field of pick.fields) {
            if (!tunerFields.includes(field) || field === "guideId") continue;
            // A shell's own value goes first: mTuner only fills what the shell doesn't have.
            if (sideOf(field, shellValue(shell, field)) !== "shell") continue;
            const lookUp = field === "icon" && !channel.logo && !shellValue(shell, "icon");
            const value = lookUp ? (findLogo?.(shell.name) ?? "") : valueOf(channel, field);
            if (value && shellValue(shell, field) !== value) {
                shell[field] = value;
                touched = true;
            }
        }
        if (touched) result.updated.push(shell.name);
    }

    const taken = new Set(shells.map((s) => s.id.toLowerCase()).filter(Boolean));
    for (const id of picks.create ?? []) {
        const channel = byChannel.get(id);
        if (!channel) {
            result.skipped.push(`${id} (no longer in mTuner)`);
            continue;
        }
        const already = findShell(channel, shells);
        if (already) {
            result.skipped.push(`${channel.name} (already has shell ${already.shell.name})`);
            continue;
        }
        const g = channel.gracenote;
        const shellId = g && validShellId(g) && !taken.has(g.toLowerCase()) ? g : "";
        const sources: ShellSource[] = sourcesFor(channel, lineups).map((s) => ({
            lineup: s.lineup,
            channel: s.channel,
        }));
        const logo = channel.logo || findLogo?.(channel.name);
        const shell: Shell = {
            id: shellId,
            name: channel.name,
            mode: "whole",
            locked: false,
            active: false,
            tuner: channel.id,
            ...(g ? { gracenote: g } : {}),
            ...(channel.number ? { number: channel.number } : {}),
            ...(logo ? { icon: logo } : {}),
            sources,
        };
        if (shellId) taken.add(shellId.toLowerCase());
        shells.push(shell);
        result.created.push(channel.name);
    }
    return result;
}

const correctionNames = {
    guideId: "guideId",
    name: "name",
    number: "channelNumber",
    icon: "logoUrl",
    gracenote: "stationId",
} as const satisfies Partial<Record<TunerField, keyof Correction>>;

/** What to send mTuner for the ticked fields, by channel. The values are the shells', never the page's. */
export function tunerCorrections(
    channels: TunerChannel[],
    shells: Shell[],
    picks: NonNullable<TunerApply["correct"]>,
): Record<string, Correction> {
    const rows = new Map(auditTuner(channels, shells).map((row) => [row.channel.id, row]));
    const out: Record<string, Correction> = {};
    for (const pick of picks) {
        const row = rows.get(pick.channel);
        for (const check of row?.fields ?? []) {
            if (check.to !== "tuner" || check.state === "same" || check.blocked) continue;
            if (check.field === "tuner" || !pick.fields.includes(check.field)) continue;
            const value = check.field === "number" ? Number(check.shell) : check.shell;
            out[pick.channel] = { ...out[pick.channel], [correctionNames[check.field]]: value };
        }
    }
    return out;
}
