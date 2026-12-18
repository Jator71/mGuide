/**
 * Suggested shells: a library of ready-made shells that mGuide spots in your lineups, plus channel numbers and logos
 * imported from an M3U (Channels DVR style). Suggestions never touch the guide until one is added as a shell.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Shell } from "../shells.js";
import { newShellId } from "../shells.js";
import { dataDir, writeAtomic } from "./store.js";

export interface M3uChannel {
    /** Gracenote station ID. */
    gracenote: string;
    name: string;
    number?: string;
    logo?: string;
}

const attr = (line: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(line)?.[1]?.trim() ?? "";

/** True for URLs that point at a home network or this machine, which other devices may not reach. */
export function isPrivateUrl(url: string): boolean {
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return true;
    }
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home")) return true;
    const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
    if (!ip) return host.startsWith("[") || !host.includes(".");
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return (
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
    );
}

/**
 * Channels from an M3U that carry a Gracenote station ID (tvc-guide-stationid, or a numeric tvg-id when that
 * is missing). Logos on private addresses are dropped.
 */
export function parseM3u(text: string): M3uChannel[] {
    const out = new Map<string, M3uChannel>();
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("#EXTINF")) continue;
        const station = attr(line, "tvc-guide-stationid") || attr(line, "tvg-id");
        const number = attr(line, "tvg-chno");
        // Channels DVR gives custom channels their own number as the station ID; that isn't a Gracenote ID.
        if (!/^\d{3,}$/.test(station) || station === number || station === attr(line, "channel-id")) continue;
        if (out.has(station)) continue;
        const name = line.slice(line.lastIndexOf(",") + 1).trim() || attr(line, "tvg-name");
        const logo = attr(line, "tvg-logo");
        out.set(station, {
            gracenote: station,
            name,
            ...(number ? { number } : {}),
            ...(logo && /^https?:\/\//.test(logo) && !isPrivateUrl(logo) ? { logo } : {}),
        });
    }
    return [...out.values()];
}

const m3uFile = () => join(dataDir, "m3u-channels.json");

export function loadM3uChannels(): M3uChannel[] {
    try {
        return existsSync(m3uFile()) ? (JSON.parse(readFileSync(m3uFile(), "utf-8")) as M3uChannel[]) : [];
    } catch {
        return [];
    }
}

export function saveM3uChannels(list: M3uChannel[]): void {
    writeAtomic(m3uFile(), JSON.stringify(list, null, 1));
}

/** Fills empty numbers and logos of unlocked shells from the M3U (matched by shell ID or Gracenote ID). */
export function fillShellsFromM3u(shells: Shell[], m3u: M3uChannel[]): number {
    const byId = new Map(m3u.map((c) => [c.gracenote, c]));
    let changed = 0;
    for (const shell of shells) {
        if (shell.locked) continue;
        const hit = byId.get(shell.gracenote || shell.id);
        if (!hit) continue;
        let touched = false;
        if (!shell.number && hit.number) {
            shell.number = hit.number;
            touched = true;
        }
        if (!shell.icon && hit.logo) {
            shell.icon = hit.logo;
            touched = true;
        }
        if (touched) changed++;
    }
    return changed;
}

// ---------- suggestions ----------

export interface LineupChannels {
    id: string;
    name: string;
    source: string;
    channels: Array<{ id: string; name: string; number: string; gracenoteId: string; key?: string }>;
}

export interface Suggestion {
    /** ID the shell would get. */
    id: string;
    name: string;
    gracenote?: string;
    number?: string;
    icon?: string;
    /** "gracenote": sources share a Gracenote ID; "name": matched by name only, so check them. */
    match: "gracenote" | "name";
    sources: Array<{ lineup: string; channel: string; label: string }>;
}

/** "BBC Food HD" and "bbc-food" -> "bbcfood". */
export function nameKey(name: string): string {
    return name
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/\b(hd|4k|uhd|sd)\b/g, " ")
        .replace(/[^a-z0-9]+/g, "");
}

/**
 * Groups channels that appear in more than one lineup (same Gracenote ID, or same name), plus every M3U channel
 * that has a Gracenote ID, leaving out what existing shells already cover.
 */
export function buildSuggestions(lineups: LineupChannels[], m3u: M3uChannel[], shells: Shell[]): Suggestion[] {
    type Row = LineupChannels["channels"][number] & { lineup: LineupChannels };
    const byKey = new Map<string, { rows: Row[]; gracenote?: string; name: string }>();
    const keyOfGracenote = new Map<string, string>();
    const add = (key: string, row: Row) => {
        const group = byKey.get(key) ?? { rows: [], name: row.name };
        if (!group.rows.some((r) => r.lineup.id === row.lineup.id && r.id === row.id)) group.rows.push(row);
        if (row.gracenoteId && !group.gracenote) group.gracenote = row.gracenoteId;
        byKey.set(key, group);
    };
    for (const lineup of lineups) {
        for (const ch of lineup.channels) {
            const key = nameKey(ch.name);
            if (!key) continue;
            add(key, { ...ch, lineup });
            if (ch.gracenoteId) keyOfGracenote.set(ch.gracenoteId, key);
        }
    }

    const taken = new Set<string>();
    const usedSources = new Set<string>();
    for (const shell of shells) {
        taken.add(shell.id);
        if (shell.gracenote) taken.add(shell.gracenote);
        taken.add("name:" + nameKey(shell.name));
        for (const s of shell.sources) usedSources.add(`${(s.lineup ?? "").toLowerCase()}|${s.channel.toLowerCase()}`);
    }
    const isUsed = (r: Row) =>
        usedSources.has(`${r.lineup.name.toLowerCase()}|${r.id.toLowerCase()}`) ||
        usedSources.has(`${r.lineup.id.toLowerCase()}|${r.id.toLowerCase()}`);

    const out = new Map<string, Suggestion>();
    const make = (key: string, extra?: M3uChannel): Suggestion | undefined => {
        const group = byKey.get(key);
        const rows = (group?.rows ?? []).filter((r) => !isUsed(r));
        const gracenote = extra?.gracenote ?? group?.gracenote;
        const name = extra?.name || group?.name || "";
        if (!name || taken.has("name:" + nameKey(name)) || (gracenote && taken.has(gracenote))) return undefined;
        return {
            id: newShellId({ name, gracenote }),
            name,
            ...(gracenote ? { gracenote } : {}),
            ...(extra?.number ? { number: extra.number } : {}),
            ...(extra?.logo ? { icon: extra.logo } : {}),
            match: rows.some((r) => r.gracenoteId) || (gracenote && rows.length === 0) ? "gracenote" : "name",
            sources: rows.map((r) => ({
                lineup: r.lineup.name,
                channel: r.id,
                label: `${r.lineup.name} / ${r.number ? r.number + " " : ""}${r.name}`,
            })),
        };
    };
    // M3U channels first: they bring numbers and logos.
    for (const c of m3u) {
        const key = keyOfGracenote.get(c.gracenote) ?? nameKey(c.name);
        const s = make(key, c);
        if (s) out.set(key, s);
    }
    // Then channels found in two or more lineups.
    for (const [key, group] of byKey) {
        if (out.has(key) || new Set(group.rows.map((r) => r.lineup.id)).size < 2) continue;
        const s = make(key);
        if (s && s.sources.length >= 2) out.set(key, s);
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}
