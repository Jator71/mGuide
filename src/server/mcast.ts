/**
 * mCast audit: reads mCast's channel playlist (its /playlist M3U) and compares each channel with the XML shells.
 * It finds mCast channels with no shell, and shell fields (mCast channel ID, number, logo, Gracenote ID) that are
 * empty or different from mCast. Nothing changes until the admin page sends back what the user ticked.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Shell, ShellSource } from "../shells.js";
import { validShellId } from "./shellstore.js";
import { dataDir, writeAtomic } from "./store.js";
import { nameKey } from "./suggest.js";

export interface McastChannel {
    /** mCast's channel key (the M3U channel-id), e.g. "espn". */
    id: string;
    name: string;
    number?: string;
    logo?: string;
    /** Whatever mCast has as tvc-guide-stationid (a Gracenote ID, or something like "lane.3"). */
    stationId?: string;
    /** stationId when it is a Gracenote station ID (all digits). */
    gracenote?: string;
}

export const mcastFields = ["mcast", "number", "icon", "gracenote"] as const;
export type McastField = (typeof mcastFields)[number];

export interface FieldCheck {
    field: McastField;
    mcast: string;
    shell: string;
    /** same: nothing to do; missing: the shell's is empty; differs: both set but not equal. */
    state: "same" | "missing" | "differs";
}

export interface AuditRow {
    channel: McastChannel;
    /** The shell this mCast channel belongs to, if one was found. */
    shell?: { id: string; name: string; locked: boolean; active: boolean };
    /** How the shell was found: by its mCast link, Gracenote ID, shell ID, or name. */
    match?: "mcast" | "gracenote" | "id" | "name";
    fields: FieldCheck[];
    /** Lineup channels with the same Gracenote ID, which a new shell would use as sources. */
    sources?: Array<{ lineup: string; channel: string; label: string }>;
}

/** "http://192.168.0.4:5589" -> "http://192.168.0.4:5589/playlist". A full playlist URL is used as it is. */
export function mcastPlaylistUrl(address: string): string {
    let text = address.trim();
    if (!text) return "";
    if (!/^https?:\/\//i.test(text)) text = "http://" + text;
    const url = new URL(text);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/playlist";
    return url.toString();
}

const attr = (line: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(line)?.[1]?.trim() ?? "";

/** Channels from mCast's M3U, keyed by channel-id (falling back to tvg-id). */
export function parseMcastM3u(text: string): McastChannel[] {
    const out = new Map<string, McastChannel>();
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("#EXTINF")) continue;
        const id = attr(line, "channel-id") || attr(line, "tvg-id");
        if (!id || out.has(id)) continue;
        const comma = line.lastIndexOf(",");
        const name = (comma >= 0 ? line.slice(comma + 1).trim() : "") || attr(line, "tvg-name") || id;
        const number = attr(line, "channel-number") || attr(line, "tvg-chno");
        const logo = attr(line, "tvg-logo");
        const stationId = attr(line, "tvc-guide-stationid");
        out.set(id, {
            id,
            name,
            ...(number ? { number } : {}),
            ...(logo ? { logo } : {}),
            ...(stationId ? { stationId } : {}),
            ...(/^\d{3,}$/.test(stationId) ? { gracenote: stationId } : {}),
        });
    }
    return [...out.values()];
}

const cacheFile = () => join(dataDir, "mcast-channels.json");

export interface McastSnapshot {
    url: string;
    fetchedAt: string;
    channels: McastChannel[];
}

export function loadMcastSnapshot(): McastSnapshot | undefined {
    try {
        return existsSync(cacheFile()) ? (JSON.parse(readFileSync(cacheFile(), "utf-8")) as McastSnapshot) : undefined;
    } catch {
        return undefined;
    }
}

export function saveMcastSnapshot(snapshot: McastSnapshot): void {
    writeAtomic(cacheFile(), JSON.stringify(snapshot, null, 1));
}

/** Downloads and parses mCast's playlist. Throws with a readable message when that fails. */
export async function fetchMcast(address: string): Promise<McastSnapshot> {
    const url = mcastPlaylistUrl(address);
    if (!url) throw new Error("Enter mCast's address first (for example http://192.168.0.4:5589).");
    let text: string;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        text = await res.text();
    } catch (error) {
        throw new Error(`Could not reach mCast at ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const channels = parseMcastM3u(text);
    if (!channels.length) throw new Error(`${url} answered, but it has no channels (is that mCast's playlist?)`);
    return { url, fetchedAt: new Date().toISOString(), channels };
}

const valueOf = (c: McastChannel, field: McastField) =>
    field === "mcast"
        ? c.id
        : field === "number"
          ? (c.number ?? "")
          : field === "icon"
            ? (c.logo ?? "")
            : (c.gracenote ?? "");

const shellValue = (s: Shell, field: McastField) => (s[field] ?? "").toString().trim();

function findShell(c: McastChannel, shells: Shell[]): { shell: Shell; match: AuditRow["match"] } | undefined {
    const lower = (v: string | undefined) => (v ?? "").trim().toLowerCase();
    const tries: Array<[NonNullable<AuditRow["match"]>, (s: Shell) => boolean]> = [
        ["mcast", (s) => lower(s.mcast) === lower(c.id)],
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

function sourcesFor(c: McastChannel, lineups: LineupRows[]): NonNullable<AuditRow["sources"]> {
    if (!c.gracenote) return [];
    const out: NonNullable<AuditRow["sources"]> = [];
    for (const lineup of lineups)
        for (const ch of lineup.channels)
            if (ch.gracenoteId === c.gracenote)
                out.push({
                    lineup: lineup.name,
                    channel: ch.id,
                    label: `${lineup.name} / ${ch.number ? ch.number + " " : ""}${ch.name}`,
                });
    return out;
}

/** One row per mCast channel: its shell (if any) and how each field compares. */
export function auditMcast(channels: McastChannel[], shells: Shell[], lineups: LineupRows[] = []): AuditRow[] {
    return channels.map((channel) => {
        const found = findShell(channel, shells);
        if (!found) return { channel, fields: [], sources: sourcesFor(channel, lineups) };
        const { shell, match } = found;
        const fields = mcastFields
            .map((field): FieldCheck | undefined => {
                const mcast = valueOf(channel, field);
                if (!mcast) return undefined;
                const current = shellValue(shell, field);
                const state = !current ? "missing" : current === mcast ? "same" : "differs";
                return { field, mcast, shell: current, state };
            })
            .filter((f): f is FieldCheck => Boolean(f));
        return {
            channel,
            shell: { id: shell.id, name: shell.name, locked: shell.locked, active: shell.active !== false },
            match,
            fields,
        };
    });
}

export interface McastApply {
    /** Field changes: mCast channel ID -> fields to copy from mCast onto its shell. */
    update?: Array<{ channel: string; fields: McastField[] }>;
    /** mCast channel IDs that get a new shell. */
    create?: string[];
}

export interface McastApplyResult {
    shells: Shell[];
    updated: string[];
    created: string[];
    skipped: string[];
}

/**
 * Applies what the user ticked, using mCast values from the saved snapshot (never values sent by the page).
 * Locked shells are left alone. New shells are inactive until the user checks them, with the Gracenote ID as their
 * ID when it is free, and lineup channels that share that Gracenote ID as their sources.
 */
export function applyMcast(
    existing: Shell[],
    channels: McastChannel[],
    picks: McastApply,
    lineups: LineupRows[] = [],
): McastApplyResult {
    const shells = existing.map((s) => ({ ...s, sources: [...s.sources] }));
    const byChannel = new Map(channels.map((c) => [c.id, c]));
    const result: McastApplyResult = { shells, updated: [], created: [], skipped: [] };

    for (const pick of picks.update ?? []) {
        const channel = byChannel.get(pick.channel);
        if (!channel) {
            result.skipped.push(`${pick.channel} (no longer in mCast)`);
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
            if (!mcastFields.includes(field)) continue;
            const value = valueOf(channel, field);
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
            result.skipped.push(`${id} (no longer in mCast)`);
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
        const shell: Shell = {
            id: shellId,
            name: channel.name,
            mode: "whole",
            locked: false,
            active: false,
            mcast: channel.id,
            ...(g ? { gracenote: g } : {}),
            ...(channel.number ? { number: channel.number } : {}),
            ...(channel.logo ? { icon: channel.logo } : {}),
            sources,
        };
        if (shellId) taken.add(shellId.toLowerCase());
        shells.push(shell);
        result.created.push(channel.name);
    }
    return result;
}
