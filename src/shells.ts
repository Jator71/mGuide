/**
 * XML shells: one output channel per shell, fed by one or more sources.
 *
 * A shell lists where its guide can come from (a channel in one of the admin's lineups, or a channel in any
 * extra XMLTV URL or file). At build time every source is scored and the shell gets either the best one as a
 * whole, or (blended) the best one with gaps filled from the others. Either way, details its programmes lack
 * (pictures, descriptions, ...) are then filled in from sources that list the same programme (borrow.ts).
 *
 * Scoring: hours of real programmes from now forward come first. Sources within an hour of each other count
 * as equal, and then the richer one (descriptions, episode info, artwork, ...) wins.
 */
import { borrowDetails } from "./borrow.js";
import type { Channel, Event, GridApiResponse } from "./tvlistings.js";

export type ShellMode = "whole" | "blended";

export interface ShellSource {
    /** Lineup name or ID from the admin page. */
    lineup?: string;
    /** Extra XMLTV URL (.xml or .xml.gz). */
    url?: string;
    /** Extra XMLTV file path inside the container (for example /data/xmltv/bbc.xml). */
    file?: string;
    /** Channel ID, call sign, number or name in that source. */
    channel: string;
    /** Minutes to shift this source's times by (for example -60 when it runs an hour late). */
    offset?: number;
}

export interface Shell {
    /** Output channel ID. Set once (Gracenote station ID, else name slug) and kept from then on. */
    id: string;
    name: string;
    /** Gracenote station ID, when known. */
    gracenote?: string;
    /** Whole (default): best single source. Blended: best source plus gap-fill from the others. */
    mode: ShellMode;
    /** False: don't fill in missing details (pictures, descriptions, ...) from the other sources. Default true. */
    borrow?: boolean;
    /** Set once the shell has been checked; tools must not change a locked shell. */
    locked: boolean;
    /** False keeps the shell saved but out of the guide (not downloaded, not built). Default true. */
    active?: boolean;
    number?: string;
    icon?: string;
    /** mTuner channel ID (its M3U channel-id) this shell belongs to, set by the mTuner audit. */
    tuner?: string;
    sources: ShellSource[];
}

/** "BBC Adventure" -> "bbc_adventure". */
export function shellSlug(name: string): string {
    return (
        name
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[̀-ͯ]/g, "")
            .replace(/&/g, " and ")
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 60) || "channel"
    );
}

/** The ID a new shell gets: its Gracenote station ID if known, else the name slug. */
export function newShellId(shell: Pick<Shell, "name" | "gracenote">): string {
    return shell.gracenote?.trim() || shellSlug(shell.name);
}

// ---------- placeholders ----------

const looseName = (text: string | null | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Filler entries some services add to pad out their schedule: a programme titled with just the channel's name
 * and no episode details, or one block of 12 hours or more. They stay in the guide but don't count toward how
 * far it reaches. Single-show channels (Pluto's "Star Trek: Voyager" runs only that series) title every
 * programme with the channel's name, so an entry with an episode title, number or season is a real programme.
 */
export function isPlaceholder(channel: Pick<Channel, "callSign" | "affiliateName">, event: Event): boolean {
    const p = event.program;
    const title = looseName(p?.title);
    if (!title) return true;
    if (Date.parse(event.endTime) - Date.parse(event.startTime) >= 12 * 3600_000) return true;
    if (title !== looseName(channel.callSign) && title !== looseName(channel.affiliateName)) return false;
    const hasEpisode = !!(p?.episodeTitle?.trim() || p?.episode?.toString().trim() || p?.season?.toString().trim());
    return !hasEpisode;
}

// ---------- scoring ----------

/** Points per programme detail; the richness score is the average per programme. */
export const richnessWeights = {
    description: 3,
    episodeTitle: 2,
    episodeNumber: 2,
    season: 1,
    artwork: 1,
    categories: 1,
    rating: 1,
    originalAirDate: 1,
} as const;

export function programmeRichness(event: Event): number {
    const p = event.program ?? ({} as Event["program"]);
    const w = richnessWeights;
    return (
        (p.shortDesc?.trim() ? w.description : 0) +
        (p.episodeTitle?.trim() ? w.episodeTitle : 0) +
        (p.episode?.toString().trim() ? w.episodeNumber : 0) +
        (p.season?.toString().trim() ? w.season : 0) +
        (event.thumbnail?.trim() ? w.artwork : 0) +
        (p.genres?.length || event.filter?.length ? w.categories : 0) +
        (event.rating?.trim() ? w.rating : 0) +
        (p.originalAirDate?.trim() ? w.originalAirDate : 0)
    );
}

export interface SourceScore {
    /** Hours of real (non-placeholder) programmes from now forward, overlaps counted once. */
    hours: number;
    /** Average richness points per real programme from now forward. */
    richness: number;
    programmes: number;
}

export function scoreChannel(channel: Channel, now: number): SourceScore {
    const intervals: Array<[number, number]> = [];
    let points = 0;
    for (const e of channel.events) {
        const end = Date.parse(e.endTime);
        if (!(end > now) || isPlaceholder(channel, e)) continue;
        intervals.push([Math.max(now, Date.parse(e.startTime)), end]);
        points += programmeRichness(e);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    let ms = 0;
    let reach = -Infinity;
    for (const [start, end] of intervals) {
        const from = Math.max(start, reach);
        if (end > from) ms += end - from;
        reach = Math.max(reach, end);
    }
    return {
        hours: ms / 3600_000,
        richness: intervals.length ? points / intervals.length : 0,
        programmes: intervals.length,
    };
}

/** Coverage within this many hours counts as the same timeframe, and richness decides. */
export const sameTimeframeHours = 1;

/** Negative when a ranks above b. */
export function compareScores(a: SourceScore, b: SourceScore): number {
    if (Math.abs(a.hours - b.hours) >= sameTimeframeHours) return b.hours - a.hours;
    return b.richness - a.richness;
}

// ---------- building ----------

/** Shifts every programme by `minutes`. */
export function shiftEvents(events: Event[], minutes: number): Event[] {
    if (!minutes) return events;
    const ms = minutes * 60_000;
    const move = (iso: string) => new Date(Date.parse(iso) + ms).toISOString();
    return events.map((e) => ({ ...e, startTime: move(e.startTime), endTime: move(e.endTime) }));
}

/** Programmes from `extra` that fall entirely in gaps of `base`. */
export function fillGaps(base: Event[], extra: Event[]): Event[] {
    const taken = base.map((e) => [Date.parse(e.startTime), Date.parse(e.endTime)] as const);
    const added: Event[] = [];
    for (const e of extra) {
        const start = Date.parse(e.startTime);
        const end = Date.parse(e.endTime);
        if (!(end > start)) continue;
        if (taken.some(([s, t]) => start < t && end > s)) continue;
        taken.push([start, end]);
        added.push(e);
    }
    return added;
}

export interface ResolvedSource {
    /** Label for logs and status ("Pluto TV / BBC Adventure"). */
    label: string;
    /** The source's channel (already offset), or undefined when it had nothing. */
    channel?: Channel;
    /** Why the source has no data (download failed with no cache, channel not found, ...). */
    error?: string;
    /** True when this used a saved copy because the download failed. */
    cached?: boolean;
}

export interface ShellSourceResult extends Partial<SourceScore> {
    label: string;
    used: boolean;
    /** Programmes this source added to a blended shell (the best source adds all of its own). */
    added?: number;
    /** Programmes from other sources that got missing details from this one, and how many got a picture. */
    borrowed?: number;
    borrowedPictures?: number;
    error?: string;
    cached?: boolean;
}

export interface ShellResult {
    id: string;
    name: string;
    mode: ShellMode;
    programmes: number;
    /** Label of the source that ranked best, if any had data. */
    best?: string;
    sources: ShellSourceResult[];
    error?: string;
}

/**
 * Builds one shell channel from its resolved sources. Returns undefined channel when no source had any
 * programmes; the result still explains why.
 */
export function buildShell(
    shell: Shell,
    sources: ResolvedSource[],
    now = Date.now(),
): { channel?: Channel; result: ShellResult } {
    const scored = sources.map((s) => ({
        source: s,
        score: s.channel ? scoreChannel(s.channel, now) : undefined,
    }));
    const usable = scored
        .filter((s) => s.source.channel && s.source.channel.events.length > 0)
        .sort((a, b) => compareScores(a.score!, b.score!));

    const results = new Map<ResolvedSource, ShellSourceResult>(
        scored.map(({ source, score }) => [
            source,
            {
                label: source.label,
                used: false,
                ...(score ?? {}),
                ...(source.error ? { error: source.error } : {}),
                ...(source.cached ? { cached: true } : {}),
            },
        ]),
    );
    const result: ShellResult = {
        id: shell.id,
        name: shell.name,
        mode: shell.mode,
        programmes: 0,
        sources: sources.map((s) => results.get(s)!),
    };

    const best = usable[0];
    if (!best) {
        result.error = "no source had any programmes";
        return { result };
    }
    result.best = best.source.label;
    let events = [...best.source.channel!.events];
    Object.assign(results.get(best.source)!, { used: true, added: events.length });

    if (shell.mode === "blended") {
        for (const other of usable.slice(1)) {
            const added = fillGaps(events, other.source.channel!.events);
            if (added.length > 0) {
                events.push(...added);
                Object.assign(results.get(other.source)!, { used: true, added: added.length });
            }
        }
    }
    if (shell.borrow !== false && usable.length > 1) {
        // Filler entries have nothing worth lending.
        const lenders = usable.map(({ source }) => {
            const channel = source.channel!;
            return { ...channel, events: channel.events.filter((e) => !isPlaceholder(channel, e)) };
        });
        const filled = borrowDetails(events, lenders);
        events = filled.events;
        filled.borrowed.forEach(({ programmes, pictures }, i) => {
            if (programmes)
                Object.assign(results.get(usable[i]!.source)!, { borrowed: programmes, borrowedPictures: pictures });
        });
    }
    events.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
    events = events.map((e) => ({ ...e, callSign: shell.name }));

    const from = usable.map((u) => u.source.channel!);
    const pick = <T>(get: (c: Channel) => T | null | undefined): T | undefined => {
        for (const c of from) {
            const v = get(c);
            if (v) return v;
        }
        return undefined;
    };
    const number = shell.number || pick((c) => c.channelNo) || null;
    const channel: Channel = {
        callSign: shell.name,
        affiliateName: shell.name,
        affiliateCallSign: null,
        channelId: shell.id,
        channelNo: number,
        events: events.map((e) => ({ ...e, channelNo: number ?? e.channelNo })),
        id: shell.id,
        stationGenres: pick((c) => (c.stationGenres?.length ? c.stationGenres : undefined)) ?? [],
        stationFilters: pick((c) => (c.stationFilters?.length ? c.stationFilters : undefined)) ?? [],
        thumbnail: shell.icon || pick((c) => c.thumbnail) || null,
        ...(shell.icon ? { ownLogo: true } : {}),
    };
    result.programmes = events.length;
    return { channel, result };
}

// ---------- finding a source channel ----------

const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

/**
 * Finds `wanted` in a lineup's channels by ID, call sign, number or name. Exact ID matches win, then
 * the other fields, so "5" doesn't grab channel 5 when a channel's ID is "5".
 */
export function findChannel(data: GridApiResponse | undefined, wanted: string): Channel | undefined {
    const key = norm(wanted);
    if (!data || !key) return undefined;
    const tail = (id: string) => norm(id.replace(/^[a-z]+-/, ""));
    return (
        data.channels.find((c) => norm(c.channelId) === key) ??
        data.channels.find((c) => tail(c.channelId) === key || norm(c.id) === key) ??
        data.channels.find((c) =>
            [c.callSign, c.affiliateName, c.affiliateCallSign, c.channelNo].some((v) => norm(v) === key),
        )
    );
}

/** Replaces source channels that shells took over with the shell channels. */
export function applyShells(data: GridApiResponse, shellChannels: Channel[], replaced: Set<string>): GridApiResponse {
    const ids = new Set(shellChannels.map((c) => c.channelId));
    return {
        channels: [
            ...data.channels.filter((c) => !replaced.has(c.channelId) && !ids.has(c.channelId)),
            ...shellChannels,
        ],
    };
}
