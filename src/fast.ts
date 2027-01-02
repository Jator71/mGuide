/**
 * Free ad-supported streaming (FAST) services: Stirr, LG Channels, TCL TV+,
 * Xumo, Local Now, Samsung TV Plus, Rakuten TV, or any XMLTV URL.
 *
 * Stirr and LG Channels are read from their own guide APIs (LG falls back to
 * a community-published copy). The others have no open guide API, so they use
 * XMLTV files that community projects publish on GitHub and refresh daily.
 * All of them are turned into the Gracenote grid shape, so XMLTV building and
 * merging work unchanged.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import type { ListingConfig } from "./config.js";
import type { Channel, Event, GridApiResponse } from "./tvlistings.js";
import { parseGuide, unescapeXml, type GuideProgramme } from "./xmltvparse.js";
import { fetchInTime } from "./timelimit.js";

const browserUA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const published = "https://raw.githubusercontent.com/BuddyChewChew";

export interface FastSourceInfo {
    label: string;
    /** Where the data comes from, shown in the admin. */
    note: string;
    /** XMLTV file for XMLTV-based sources (or LG's fallback). */
    xmltvUrl?: string;
    /** Keep only channels whose XMLTV id starts with this (multi-country feeds). */
    idPrefix?: string;
    /** Second XMLTV file to use if the first one fails. */
    fallback?: { url: string; idPrefix?: string };
}

export const fastSources = {
    stirr: { label: "Stirr", note: "Stirr's own guide API (stirr.com)" },
    lg: {
        label: "LG Channels",
        note: "LG's own guide API (US only), with community-published copies as fallback",
        xmltvUrl: `${published}/lg-playlist-generator/main/LG_Channels_EPG_output/LG_Channels_US.xml`,
        // Newer community copy; its IDs carry an "LG_" prefix that is stripped so they match LG's own channel IDs.
        fallback: { url: `${published}/fast-channels/main/lg/epg.xml` },
    },
    tcl: {
        label: "TCL TV+",
        note: "community-published guide (BuddyChewChew/tcl-playlist-generator)",
        xmltvUrl: `${published}/tcl-playlist-generator/refs/heads/main/tcl_epg.xml`,
    },
    xumo: {
        label: "Xumo Play",
        note: "community-published guide (BuddyChewChew/xumo-playlist-generator)",
        xmltvUrl: `${published}/xumo-playlist-generator/main/playlists/xumo_epg.xml.gz`,
    },
    samsung: {
        label: "Samsung TV Plus",
        note: "i.mjh.nz US guide, with BuddyChewChew/samsungtvplus as fallback",
        xmltvUrl: "https://i.mjh.nz/SamsungTVPlus/us.xml.gz",
        fallback: { url: `${published}/samsungtvplus/main/output/samsung_tvplus.xml`, idPrefix: "US" },
    },
    localnow: {
        label: "Local Now",
        note: "community-published guide (BuddyChewChew/localnow-playlist-generator)",
        xmltvUrl: `${published}/localnow-playlist-generator/refs/heads/main/epg.xml`,
    },
    rakuten: {
        label: "Rakuten TV",
        note: "community-published guide (BuddyChewChew/RakutenTV)",
        xmltvUrl: `${published}/RakutenTV/main/epg.xml`,
    },
    xmltv: { label: "Other XMLTV URL", note: "any XMLTV file (.xml or .xml.gz) you give it" },
} as const satisfies Record<string, FastSourceInfo>;

export type FastSource = keyof typeof fastSources;
export const fastSourceIds = Object.keys(fastSources) as FastSource[];

export function isFastSource(source: string): source is FastSource {
    return source in fastSources;
}

export interface FastChannel {
    id: string;
    name: string;
    number: string;
    icon: string;
    programmes: GuideProgramme[];
    /** Per-channel guide to fetch at build time when the bulk guide has nothing (Stirr). */
    epgUrl?: string;
    /** Used if the per-channel guide fails or is empty. */
    fallbackProgrammes?: GuideProgramme[];
}

// ---- fetching (cached briefly: listing channels and a build often follow each other) ----

const cache = new Map<string, { at: number; channels: FastChannel[] }>();
const cacheMs = 20 * 60_000;

/** Forgets cached channel lists (tests, or to force a fresh download). */
export function clearFastCache(): void {
    cache.clear();
}

export async function fetchBytes(url: string, headers: Record<string, string> = {}): Promise<Uint8Array> {
    const response = await fetchInTime(url, { headers: { "User-Agent": browserUA, ...headers } });
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`${url}: ${response.status} ${response.statusText} - ${body.substring(0, 200)}`);
    }
    return new Uint8Array(await response.arrayBuffer());
}

export function decodeBody(bytes: Uint8Array): string {
    const gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
    return new TextDecoder().decode(gz ? gunzipSync(bytes) : bytes);
}

/** An XMLTV guide's bytes: downloaded for an http(s) URL, read from disk for a file path (an uploaded guide). */
export async function readXmltvBytes(url: string): Promise<Uint8Array> {
    if (/^https?:\/\//i.test(url)) return fetchBytes(url);
    const path = url.replace(/^file:\/\//i, "");
    if (!isAbsolute(path) || !existsSync(path)) throw new Error(`${url}: file not found`);
    return new Uint8Array(readFileSync(path));
}

export async function fetchXmltvChannels(url: string, idPrefix?: string): Promise<FastChannel[]> {
    const guide = parseGuide(decodeBody(await readXmltvBytes(url)));
    return guide.channels
        .filter((c) => !idPrefix || c.id.startsWith(idPrefix))
        .map((c) => ({
            id: c.id,
            name: c.name.trim(),
            number: c.number,
            icon: c.icon,
            programmes: guide.programmes.get(c.id) ?? [],
        }));
}

const emptyProgramme = (start: number, stop: number, title: string, desc = ""): GuideProgramme => ({
    start,
    stop,
    title,
    subTitle: "",
    desc,
    episode: "",
    categories: [],
    icon: "",
    rating: "",
    isNew: false,
    isLive: false,
});

interface LgSchedule {
    categories?: Array<{
        channels?: Array<{
            channelId?: string;
            channelName?: string;
            channelNumber?: string | number;
            channelLogoUrl?: string;
            programs?: Array<{
                programTitle?: string;
                description?: string;
                startDateTime?: string;
                endDateTime?: string;
                episodeTitle?: string;
                genre?: string;
                imageUrl?: string;
                ratingCode?: string;
            }>;
        }>;
    }>;
}

/** LG answers in JSON, sometimes base64 + zlib/gzip compressed. */
function decodeLg(bytes: Uint8Array): LgSchedule {
    const text = new TextDecoder().decode(bytes).trim();
    if (text.startsWith("{")) return JSON.parse(text) as LgSchedule;
    const raw = Buffer.from(text, "base64");
    const inflated = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : inflateSync(raw);
    return JSON.parse(inflated.toString("utf-8")) as LgSchedule;
}

export function lgScheduleToChannels(schedule: LgSchedule): FastChannel[] {
    const byId = new Map<string, FastChannel>();
    for (const category of schedule.categories ?? []) {
        for (const c of category.channels ?? []) {
            const id = (c.channelId ?? "").trim();
            if (!id) continue;
            let channel = byId.get(id);
            if (!channel) {
                channel = {
                    id,
                    name: (c.channelName ?? id).trim(),
                    number: c.channelNumber != null ? String(c.channelNumber).trim() : "",
                    icon: c.channelLogoUrl ?? "",
                    programmes: [],
                };
                byId.set(id, channel);
            }
            for (const p of c.programs ?? []) {
                const start = Date.parse(p.startDateTime ?? "");
                const stop = Date.parse(p.endDateTime ?? "");
                if (!p.programTitle || !(stop > start)) continue;
                channel.programmes.push({
                    ...emptyProgramme(start, stop, p.programTitle.trim(), p.description?.trim() ?? ""),
                    subTitle: p.episodeTitle?.trim() ?? "",
                    categories: p.genre ? [p.genre] : [],
                    icon: p.imageUrl ?? "",
                    rating: p.ratingCode ?? "",
                });
            }
        }
    }
    return [...byId.values()];
}

/** Headers LG's web player sends; the API turns away requests without them. */
export const lgHeaders: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
    Origin: "https://lgchannels.com",
    Referer: "https://lgchannels.com/",
    "x-device-country": "US",
    "x-device-language": "en",
    "x-device-type": "WEB",
};

/** Removes a leading "LG_" from channel IDs so community copies match LG's own IDs (ticks keep working). */
export function stripLgPrefix(channels: FastChannel[]): FastChannel[] {
    return channels.map((c) => (/^LG_/i.test(c.id) ? { ...c, id: c.id.slice(3) } : c));
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function fetchLgChannels(): Promise<FastChannel[]> {
    try {
        const bytes = await fetchBytes("https://api.lgchannels.com/api/v1.0/schedulelist", lgHeaders);
        const channels = lgScheduleToChannels(decodeLg(bytes));
        if (channels.length > 0) {
            console.log(`LG Channels: ${channels.length} channel(s) from LG's own API.`);
            return channels;
        }
        console.warn("LG Channels API returned no channels; using a published LG guide instead.");
    } catch (error) {
        console.warn(`LG Channels API failed (${errorText(error)}); using a published LG guide instead.`);
    }
    const copies = [fastSources.lg.xmltvUrl, fastSources.lg.fallback.url];
    let lastError: unknown;
    for (const url of copies) {
        try {
            const channels = stripLgPrefix(await fetchXmltvChannels(url));
            if (channels.length > 0) {
                console.log(`LG Channels: ${channels.length} channel(s) from ${url}.`);
                return channels;
            }
            lastError = new Error(`${url}: no channels`);
        } catch (error) {
            lastError = error;
            console.warn(`LG Channels copy failed (${errorText(error)}).`);
        }
    }
    throw lastError instanceof Error ? lastError : new Error(errorText(lastError));
}

interface StirrEpg {
    data?: {
        channels?: Array<{
            channel_id?: string | number;
            name?: string;
            programs?: Array<{
                title?: string;
                description?: string;
                start_epg_time?: string;
                end_epg_time?: string;
                start_time?: number;
                end_time?: number;
            }>;
        }>;
    };
}

/** Stirr times look like "2026-12-14 03:00:00 -05:00", with Unix seconds as a fallback. */
export function stirrTime(text: string | undefined, unix: number | undefined, now = Date.now()): number {
    const m = /^(\d{4})(-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ?([+-]\d{2}:?\d{2}|Z)?$/.exec((text ?? "").trim());
    const zone = m?.[4] ? (m[4] === "Z" ? "Z" : m[4].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")) : "Z";
    const at = (year: number) => Date.parse(`${String(year).padStart(4, "0")}${m![2]}T${m![3]}${zone}`);
    // Same order as Stirr's own site: the dated string with its offset, then the Unix time.
    if (m && m[4] && Number(m[1]) >= 2000) return at(Number(m[1]));
    if (unix && unix > 946_684_800) return unix * 1000;
    if (!m) return NaN;
    if (Number(m[1]) >= 2000) return at(Number(m[1]));
    // Some Stirr channels send year 0000; use whichever nearby year puts the time closest to now.
    const year = new Date(now).getUTCFullYear();
    return [year - 1, year, year + 1].map(at).reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
}

export function stirrEpgToChannels(epg: StirrEpg): FastChannel[] {
    return (epg.data?.channels ?? [])
        .filter((c) => c.channel_id != null && c.name)
        .map((c) => ({
            id: String(c.channel_id),
            name: unescapeXml(c.name!.trim()),
            number: "",
            icon: "",
            programmes: (c.programs ?? [])
                .map((p) => {
                    const start = stirrTime(p.start_epg_time, p.start_time);
                    const stop = stirrTime(p.end_epg_time, p.end_time);
                    return p.title && stop > start
                        ? emptyProgramme(start, stop, p.title.trim(), p.description?.trim() ?? "")
                        : null;
                })
                .filter((p): p is GuideProgramme => p !== null),
        }));
}

const stirrHeaders = {
    Origin: "https://stirr.com",
    Referer: "https://stirr.com/",
    Accept: "application/json, text/plain, */*",
};

interface StirrCatalogRow {
    videoid?: string | number;
    title?: string;
    channel_number?: string | number;
    epg_url?: string;
    epg_channel_id?: string | number;
    thumbs?: Record<string, string> | string[];
    square_thumbs?: Record<string, string> | string[];
}

/** The live channel list nests rows in arrays per category (or gives single rows). */
export function parseStirrCatalog(list: { videos?: { category_videos?: unknown[] } }): StirrCatalogRow[] {
    const rows: StirrCatalogRow[] = [];
    for (const chunk of list.videos?.category_videos ?? []) {
        if (Array.isArray(chunk)) rows.push(...(chunk as StirrCatalogRow[]));
        else if (chunk && typeof chunk === "object") rows.push(chunk as StirrCatalogRow);
    }
    return rows.filter((r) => r.videoid != null && String(r.videoid).trim() !== "");
}

function stirrLogo(row: StirrCatalogRow): string {
    for (const thumbs of [row.square_thumbs, row.thumbs]) {
        const values = Array.isArray(thumbs) ? thumbs : Object.values(thumbs ?? {});
        const url = values.find((u) => typeof u === "string" && u.startsWith("http"));
        if (url) return url;
    }
    return "";
}

function cleanUrl(raw: string | undefined): string | undefined {
    const value = (raw ?? "").replace(/&amp;/g, "&").trim();
    if (!value) return undefined;
    const url = value.startsWith("//") ? `https:${value}` : /^https?:\/\//.test(value) ? value : `https://${value}`;
    try {
        return new URL(url).hostname.includes(".") ? url : undefined;
    } catch {
        return undefined;
    }
}

/** Wurl schedule JSON, which Stirr links per channel for channels missing from its bulk guide. */
interface WurlItem {
    id?: string | number;
    title?: string | { value?: string; text?: string };
    description?: string | { value?: string; text?: string };
    name?: string;
}
interface WurlSchedule {
    schedules?: Array<{ id?: string | number; startDateTime?: string; durSecs?: number }>;
    movies?: WurlItem[];
    shortFormVideos?: WurlItem[];
    tvSpecials?: WurlItem[];
    series?: Array<{ title?: WurlItem["title"]; seasons?: Array<{ episodes?: WurlItem[] }> }>;
}

const wurlText = (value: WurlItem["title"]) =>
    (typeof value === "string" ? value : (value?.value ?? value?.text ?? "")).trim();

export function parseWurlSchedule(data: WurlSchedule): GuideProgramme[] {
    const items = new Map<string, WurlItem & { show?: string }>();
    for (const item of [...(data.movies ?? []), ...(data.shortFormVideos ?? []), ...(data.tvSpecials ?? [])]) {
        if (item.id != null) items.set(String(item.id), item);
    }
    for (const show of data.series ?? []) {
        for (const season of show.seasons ?? []) {
            for (const ep of season.episodes ?? []) {
                if (ep.id != null) items.set(String(ep.id), { ...ep, show: wurlText(show.title) });
            }
        }
    }
    const out: GuideProgramme[] = [];
    for (const slot of data.schedules ?? []) {
        const start = Date.parse(slot.startDateTime ?? "");
        if (slot.id == null || !slot.durSecs || Number.isNaN(start)) continue;
        const item = items.get(String(slot.id));
        const own = item ? wurlText(item.title) || (item.name ?? "").trim() : "";
        const title = item?.show || own || String(slot.id);
        out.push({
            ...emptyProgramme(start, start + slot.durSecs * 1000, title, item ? wurlText(item.description) : ""),
            subTitle: item?.show && own && own !== item.show ? own : "",
        });
    }
    return out;
}

/** Loose name key: "Craftsy TV", "CraftsyTV" and "Craftsy" all match. */
export function nameKey(name: string): string {
    return name
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]+/g, "")
        .replace(/(tv|channel)$/, "");
}

async function fetchStirrChannels(): Promise<FastChannel[]> {
    // The bulk guide only covers some channels; the live list has them all.
    const [list, epg] = await Promise.allSettled([
        fetchBytes(
            "https://stirr.com/api/videos/list/?categories=all_categories&content_type=4&no_limit=true",
            stirrHeaders,
        ),
        fetchBytes("https://stirr.com/api/epg", stirrHeaders),
    ]);
    const bulk = epg.status === "fulfilled" ? stirrEpgToChannels(JSON.parse(decodeBody(epg.value)) as StirrEpg) : [];
    if (list.status === "rejected") {
        if (bulk.length === 0) throw list.reason;
        console.warn(
            `Stirr channel list failed (${String(list.reason)}); only channels in Stirr's bulk guide are shown.`,
        );
        return bulk;
    }

    const bulkById = new Map(bulk.map((c) => [c.id, c]));
    const bulkByName = new Map(bulk.map((c) => [nameKey(c.name), c]));
    const seen = new Set<string>();
    const channels: FastChannel[] = [];
    for (const row of parseStirrCatalog(JSON.parse(decodeBody(list.value)))) {
        const id = String(row.videoid).trim();
        if (seen.has(id)) continue;
        seen.add(id);
        // Like Stirr's site: the bulk guide only for the same video id, otherwise the channel's own
        // schedule link. A bulk entry matched by name is only a fallback (its times can be off).
        const exact = bulkById.get(id);
        const loose =
            (row.epg_channel_id != null ? bulkById.get(String(row.epg_channel_id).trim()) : undefined) ??
            bulkByName.get(nameKey(unescapeXml(row.title ?? "")));
        const epgUrl = exact?.programmes.length ? undefined : cleanUrl(row.epg_url);
        channels.push({
            id,
            name: unescapeXml((row.title ?? "").trim()) || exact?.name || loose?.name || `Stirr ${id}`,
            number: row.channel_number != null && Number(row.channel_number) > 0 ? String(row.channel_number) : "",
            icon: stirrLogo(row),
            programmes: exact?.programmes.length ? exact.programmes : epgUrl ? [] : (loose?.programmes ?? []),
            ...(epgUrl ? { epgUrl, fallbackProgrammes: loose?.programmes } : {}),
        });
    }
    // Keep bulk-guide channels the live list did not mention.
    const used = new Set(channels.map((c) => nameKey(c.name)));
    for (const c of bulk) if (!seen.has(c.id) && !used.has(nameKey(c.name))) channels.push(c);
    return channels;
}

/** Reads a per-channel schedule: Wurl JSON (possibly wrapped in "data"), or XMLTV. */
export function parseChannelSchedule(body: string, channel: Pick<FastChannel, "id" | "name">): GuideProgramme[] {
    const text = body.trim();
    if (text.startsWith("<")) {
        const guide = parseGuide(text);
        const norm = (v: string) => v.trim().toLowerCase();
        const match =
            guide.channels.find((c) => c.id === channel.id || norm(c.name) === norm(channel.name)) ??
            (guide.channels.length === 1 ? guide.channels[0] : undefined);
        return match ? (guide.programmes.get(match.id) ?? []) : [];
    }
    let data = JSON.parse(text) as WurlSchedule & { data?: WurlSchedule };
    if (!data.schedules && data.data?.schedules) data = data.data;
    return parseWurlSchedule(data);
}

const range = (programmes: GuideProgramme[]) =>
    programmes.length
        ? `${new Date(Math.min(...programmes.map((p) => p.start))).toISOString()} to ` +
          new Date(Math.max(...programmes.map((p) => p.stop))).toISOString()
        : "";

/** Fills in guide data for selected channels that link their own schedule, logging what happened. */
async function loadChannelGuides(channels: FastChannel[], label: string): Promise<FastChannel[]> {
    for (const c of channels) {
        if (c.programmes.length === 0 && !c.epgUrl) {
            console.warn(`${label}: ${c.name} [${c.id}] has no guide data and no schedule link from ${label}.`);
        }
    }
    const todo = channels.filter((c) => c.programmes.length === 0 && c.epgUrl);
    let next = 0;
    const worker = async () => {
        while (next < todo.length) {
            const channel = todo[next++]!;
            const where = channel.epgUrl!.replace(/([?&](?:token|key|sig|signature)=)[^&]+/gi, "$1***");
            let body = "";
            try {
                body = decodeBody(await fetchBytes(channel.epgUrl!, stirrHeaders));
                channel.programmes = parseChannelSchedule(body, channel);
                if (channel.programmes.length > 0) {
                    console.log(
                        `${label}: ${channel.name} schedule from ${where}: ${channel.programmes.length} programme(s), ${range(channel.programmes)}`,
                    );
                } else {
                    console.warn(
                        `${label}: ${channel.name} schedule from ${where} had no programmes I could read. ` +
                            `It starts: ${body.trim().substring(0, 200).replace(/\s+/g, " ")}`,
                    );
                }
            } catch (error) {
                console.warn(
                    `${label}: ${channel.name} schedule from ${where} failed: ` +
                        `${error instanceof Error ? error.message : String(error)}` +
                        (body ? ` (it starts: ${body.trim().substring(0, 200).replace(/\s+/g, " ")})` : ""),
                );
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
    for (const c of todo) {
        if (c.programmes.length === 0 && c.fallbackProgrammes?.length) {
            c.programmes = c.fallbackProgrammes;
            console.warn(`${label}: using ${label}'s main guide for ${c.name} instead (${range(c.programmes)}).`);
        }
    }
    return channels;
}

/** All channels (with whatever guide data the source has) for a FAST source. */
export async function fetchFastChannels(source: FastSource, xmltvUrl?: string): Promise<FastChannel[]> {
    const key = `${source}|${xmltvUrl ?? ""}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < cacheMs) return hit.channels;

    let channels: FastChannel[];
    if (source === "stirr") {
        channels = await fetchStirrChannels();
    } else if (source === "lg") {
        channels = await fetchLgChannels();
    } else {
        const info: FastSourceInfo = fastSources[source];
        const url = source === "xmltv" ? xmltvUrl : info.xmltvUrl;
        if (!url) throw new Error("Set the XMLTV URL for this lineup (url).");
        try {
            channels = await fetchXmltvChannels(url, info.idPrefix);
            if (channels.length === 0 && info.fallback) throw new Error("no channels");
        } catch (error) {
            if (!info.fallback) throw error;
            console.warn(
                `${info.label} guide failed (${error instanceof Error ? error.message : String(error)}); ` +
                    `using ${info.fallback.url} instead.`,
            );
            channels = await fetchXmltvChannels(info.fallback.url, info.fallback.idPrefix);
        }
    }
    channels.sort((a, b) => (Number(a.number) || 1e9) - (Number(b.number) || 1e9) || a.name.localeCompare(b.name));
    cache.set(key, { at: Date.now(), channels });
    return channels;
}

const norm = (value: string) => value.trim().toLowerCase();

/** Picks channels by ID, name or number (case-insensitive). Empty keeps all. */
export function selectFastChannels(
    channels: FastChannel[],
    wanted: string[],
): { selected: FastChannel[]; unmatched: string[] } {
    if (wanted.length === 0) return { selected: channels, unmatched: [] };
    const wantedKeys = new Map(wanted.map((entry) => [norm(entry), entry]));
    const matched = new Set<string>();
    const selected = channels.filter((c) => {
        const hits = [c.id, c.name, c.number].map(norm).filter((k) => k !== "" && wantedKeys.has(k));
        hits.forEach((k) => matched.add(k));
        return hits.length > 0;
    });
    const unmatched = [...wantedKeys.entries()].filter(([key]) => !matched.has(key)).map(([, entry]) => entry);
    return { selected, unmatched };
}

export function toEvent(p: GuideProgramme, channel: Pick<FastChannel, "name" | "number">): Event {
    const se = /S(\d+)\s*E(\d+)/i.exec(p.episode);
    return {
        callSign: channel.name,
        duration: Math.round((p.stop - p.start) / 60000).toString(),
        startTime: new Date(p.start).toISOString(),
        endTime: new Date(p.stop).toISOString(),
        thumbnail: p.icon || null,
        channelNo: channel.number,
        seriesId: "",
        rating: p.rating || null,
        flag: [...(p.isNew ? ["New"] : []), ...(p.isLive ? ["Live"] : [])],
        tags: [],
        program: {
            title: p.title,
            id: "",
            tmsId: "",
            shortDesc: p.desc || null,
            season: se ? String(Number(se[1])) : null,
            releaseYear: null,
            episode: se ? String(Number(se[2])) : null,
            episodeTitle: p.subTitle || null,
            seriesId: "",
            isGeneric: "0",
            genres: p.categories.map((g) => g.toLowerCase()),
        },
    };
}

export async function getFastListings(config: ListingConfig, now = Date.now()): Promise<GridApiResponse> {
    const source = config.source as FastSource;
    const label = fastSources[source].label;
    const all = await fetchFastChannels(source, config.url);
    const picked = selectFastChannels(all, config.channels);
    const { unmatched } = picked;
    // Copy before filling per-channel guides so the shared cache stays untouched.
    const selected = await loadChannelGuides(
        picked.selected.map((c) => ({ ...c })),
        label,
    );
    if (unmatched.length > 0) {
        console.warn(`${label} channels not found (check --listChannels): ${unmatched.join(", ")}`);
    }
    if (config.channels.length === 0) {
        console.warn(`No channels list set for ${label}, so all ${selected.length} channels will be included.`);
    }

    // Keep from one hour ago up to the requested timespan.
    const from = now - 3600_000;
    const to = now + (parseInt(config.timespan, 10) || 72) * 3600_000;
    const channels: Channel[] = selected.map((c) => ({
        callSign: c.name,
        affiliateName: c.name,
        affiliateCallSign: null,
        channelId: `${source}-${c.id}`,
        channelNo: c.number || null,
        events: c.programmes.filter((p) => p.stop > from && p.start < to).map((p) => toEvent(p, c)),
        id: c.id,
        stationGenres: [],
        stationFilters: [],
        thumbnail: c.icon || null,
    }));
    selected.forEach((c, i) => {
        if (c.programmes.length > 0 && channels[i]!.events.length === 0) {
            console.warn(
                `${label}: ${c.name} has ${c.programmes.length} programme(s) but none in the guide window ` +
                    `(they run ${range(c.programmes)}).`,
            );
        }
    });
    const programmes = channels.reduce((n, c) => n + c.events.length, 0);
    console.log(`${label}: ${channels.length} channel(s), ${programmes} programme(s)`);
    if (channels.length > 0 && programmes === 0) {
        console.warn(`${label} returned channels but no guide data for this time range.`);
    }
    return { channels };
}
