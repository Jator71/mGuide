/**
 * Guide data for Pluto TV's free channels.
 *
 * Uses Pluto's current guide API (a session token from boot.pluto.tv, then
 * service-channels.clusters.pluto.tv), and falls back to the older
 * api.pluto.tv/v2/channels endpoint if that fails. Results are converted to
 * the Gracenote grid shape so XMLTV output and merging work unchanged.
 */
import { randomUUID } from "node:crypto";
import { pickArtwork, type Artwork } from "./artwork.js";
import type { ListingConfig } from "./config.js";
import type { Channel, Event, GridApiResponse } from "./tvlistings.js";
import { fetchInTime } from "./timelimit.js";

export const plutoBootUrl = "https://boot.pluto.tv/v4/start";
export const plutoGuideBaseUrl = "https://service-channels.clusters.pluto.tv/v2/guide";
export const plutoLegacyUrl = "https://api.pluto.tv/v2/channels";

const deviceId = randomUUID();
const appVersion = "9.1.0";

export interface PlutoChannel {
    id: string;
    name: string;
    slug?: string;
    number?: number;
    logo?: string;
}

export interface PlutoTimeline {
    start: string;
    stop: string;
    title?: string;
    episode?: {
        name?: string;
        description?: string;
        number?: number;
        season?: number;
        rating?: string;
        genre?: string;
        subGenre?: string;
        liveBroadcast?: boolean;
        clip?: { originalReleaseDate?: string };
        series?: { name?: string; type?: string; tile?: { path?: string } };
        poster?: { path?: string };
        poster16_9?: { path?: string };
        thumbnail?: { path?: string };
        featuredImage?: { path?: string };
    };
}

interface LegacyChannel {
    _id: string;
    name: string;
    slug?: string;
    number?: number;
    colorLogoPNG?: { path?: string };
    logo?: { path?: string };
    timelines?: PlutoTimeline[];
}

const browserHeaders = {
    Accept: "application/json, text/plain, */*",
    Origin: "https://pluto.tv",
    Referer: "https://pluto.tv/",
};

async function getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
    const response = await fetchInTime(url, { headers: { ...browserHeaders, ...headers } });
    if (!response.ok) {
        const body = await response.text();
        throw new Error(
            `Pluto request failed (${url}): ${response.status} ${response.statusText} - ${body.substring(0, 200)}`,
        );
    }
    return (await response.json()) as T;
}

export function buildBootUrl(): string {
    const params = new URLSearchParams({
        appName: "web",
        appVersion,
        deviceVersion: "128.0",
        deviceModel: "web",
        deviceMake: "firefox",
        deviceType: "web",
        clientID: deviceId,
        clientModelNumber: "1.0.0",
        serverSideAds: "false",
        includeExtendedEvents: "true",
        DNT: "1",
        deviceId,
    });
    return `${plutoBootUrl}?${params.toString()}`;
}

export async function getPlutoSessionToken(): Promise<string> {
    const boot = await getJson<{ sessionToken?: string }>(buildBootUrl());
    if (!boot.sessionToken) {
        throw new Error("Pluto boot response had no sessionToken");
    }
    return boot.sessionToken;
}

async function fetchModernChannels(token: string): Promise<PlutoChannel[]> {
    const data = await getJson<{
        data?: {
            id: string;
            name: string;
            slug?: string;
            number?: number;
            images?: { type?: string; url?: string }[];
        }[];
    }>(`${plutoGuideBaseUrl}/channels?channelIds=&offset=0&limit=1000&sort=number%3Aasc`, {
        Authorization: `Bearer ${token}`,
    });
    return (data.data ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        number: c.number,
        logo: c.images?.find((i) => i.type === "colorLogoPNG")?.url,
    }));
}

function legacyUrl(start: Date, stop: Date): string {
    const params = new URLSearchParams({
        start: start.toISOString(),
        stop: stop.toISOString(),
        sid: deviceId,
        deviceId,
    });
    return `${plutoLegacyUrl}?${params.toString()}`;
}

function fromLegacy(channel: LegacyChannel): PlutoChannel {
    return {
        id: channel._id,
        name: channel.name,
        slug: channel.slug,
        number: channel.number,
        logo: channel.colorLogoPNG?.path ?? channel.logo?.path,
    };
}

export interface PlutoSession {
    /** null when the modern API is unavailable and the legacy one is used. */
    token: string | null;
    channels: PlutoChannel[];
}

/** Opens a session and lists channels, preferring the current API. */
export async function openPlutoSession(now = new Date()): Promise<PlutoSession> {
    try {
        const token = await getPlutoSessionToken();
        const channels = await fetchModernChannels(token);
        if (channels.length > 0) {
            return { token, channels };
        }
        console.warn("Pluto's guide API returned no channels; trying the older API.");
    } catch (error) {
        console.warn(
            `Pluto's guide API failed (${error instanceof Error ? error.message : String(error)}); trying the older API.`,
        );
    }

    const legacy = await getJson<LegacyChannel[]>(legacyUrl(now, new Date(now.getTime() + 3600000)));
    return { token: null, channels: legacy.map(fromLegacy) };
}

/** Picks channels by name, number, slug or ID (case-insensitive). Empty keeps all. */
export function selectPlutoChannels(
    channels: PlutoChannel[],
    wanted: string[],
): { selected: PlutoChannel[]; unmatched: string[] } {
    // Pluto lists some channels with number 0 (hidden); never return those.
    const visible = channels.filter((c) => (c.number ?? 0) > 0);
    if (wanted.length === 0) {
        return { selected: visible, unmatched: [] };
    }

    const norm = (value: string | number | undefined) => (value ?? "").toString().trim().toLowerCase();
    const wantedKeys = new Map(wanted.map((entry) => [norm(entry), entry]));
    const matched = new Set<string>();
    const selected = visible.filter((channel) => {
        const hits = [channel.name, channel.number, channel.slug, channel.id]
            .map(norm)
            .filter((k) => wantedKeys.has(k));
        hits.forEach((k) => matched.add(k));
        return hits.length > 0;
    });
    const unmatched = [...wantedKeys.entries()].filter(([key]) => !matched.has(key)).map(([, entry]) => entry);

    return { selected, unmatched };
}

export function plutoTimelineToEvent(
    item: PlutoTimeline,
    channel: PlutoChannel,
    artwork: Artwork = "auto",
): Event | null {
    const start = new Date(item.start);
    const stop = new Date(item.stop);
    if (isNaN(start.getTime()) || isNaN(stop.getTime()) || stop <= start) {
        return null;
    }

    const ep = item.episode ?? {};
    const isMovie = ep.series?.type === "film" || ep.series?.type === "movie";
    const title = item.title || ep.series?.name || ep.name || "Unknown";
    const genres = [ep.genre, ep.subGenre].filter((g): g is string => !!g).map((g) => g.toLowerCase());
    if (isMovie && !genres.includes("movie")) {
        genres.push("movie");
    }
    const episodeTitle = !isMovie && ep.name && ep.name !== title ? ep.name : null;
    const releaseDate = ep.clip?.originalReleaseDate;

    return {
        callSign: channel.name,
        duration: Math.round((stop.getTime() - start.getTime()) / 60000).toString(),
        startTime: start.toISOString(),
        endTime: stop.toISOString(),
        thumbnail: pickArtwork(
            [
                { url: ep.series?.tile?.path, shape: "landscape" },
                { url: ep.featuredImage?.path, shape: "landscape" },
                { url: ep.poster?.path, shape: "portrait" },
                { url: ep.poster16_9?.path, shape: "landscape" },
                { url: ep.thumbnail?.path, shape: "landscape" },
            ],
            artwork,
        ),
        channelNo: channel.number ? String(channel.number) : "",
        seriesId: "",
        rating: ep.rating && ep.rating !== "Not Rated" ? ep.rating : null,
        flag: ep.liveBroadcast ? ["Live"] : [],
        tags: [],
        program: {
            title,
            id: "",
            tmsId: "",
            shortDesc: ep.description && ep.description !== "No information available" ? ep.description : null,
            season: !isMovie && ep.season ? String(ep.season) : null,
            releaseYear: isMovie && releaseDate ? releaseDate.substring(0, 4) : null,
            episode: !isMovie && ep.number ? String(ep.number) : null,
            episodeTitle,
            seriesId: "",
            isGeneric: "0",
            ...(releaseDate && !isMovie ? { originalAirDate: releaseDate } : {}),
            genres,
        },
    };
}

async function fetchModernTimelines(
    token: string,
    ids: string[],
    timespanHours: number,
    now: Date,
): Promise<Map<string, PlutoTimeline[]>> {
    const result = new Map<string, PlutoTimeline[]>();
    const startHour = new Date(now);
    startHour.setUTCMinutes(0, 0, 0);

    for (let offset = 0; offset < timespanHours; offset += 24) {
        const start = new Date(startHour.getTime() + offset * 3600000).toISOString().replace(/\.\d{3}Z$/, "Z");
        const duration = Math.min(24, timespanHours - offset) * 60;
        for (let i = 0; i < ids.length; i += 100) {
            const group = ids.slice(i, i + 100);
            const url =
                `${plutoGuideBaseUrl}/timelines?start=${encodeURIComponent(start)}` +
                `&channelIds=${encodeURIComponent(group.join(","))}&duration=${duration}`;
            try {
                const data = await getJson<{ data?: { channelId: string; timelines?: PlutoTimeline[] }[] }>(url, {
                    Authorization: `Bearer ${token}`,
                });
                for (const entry of data.data ?? []) {
                    const list = result.get(entry.channelId) ?? [];
                    list.push(...(entry.timelines ?? []));
                    result.set(entry.channelId, list);
                }
            } catch (error) {
                console.error(`Pluto guide request failed for ${start}:`, error);
            }
        }
    }
    return result;
}

async function fetchLegacyTimelines(timespanHours: number, now: Date): Promise<Map<string, PlutoTimeline[]>> {
    const channels = await getJson<LegacyChannel[]>(legacyUrl(now, new Date(now.getTime() + timespanHours * 3600000)));
    return new Map(channels.map((c) => [c._id, c.timelines ?? []]));
}

export async function getPlutoListings(config: ListingConfig, now = new Date()): Promise<GridApiResponse> {
    const session = await openPlutoSession(now);
    const { selected, unmatched } = selectPlutoChannels(session.channels, config.channels);

    if (unmatched.length > 0) {
        console.warn(`Pluto channels not found (check --listChannels): ${unmatched.join(", ")}`);
    }
    if (config.channels.length === 0) {
        console.warn(
            `No channels list set for the Pluto source, so all ${selected.length} Pluto channels will be fetched. ` +
                `Set channels to only fetch the ones you watch.`,
        );
    }

    const timespanHours = parseInt(config.timespan, 10) || 24;
    console.log(`Fetching ${timespanHours} hours of Pluto guide data for ${selected.length} channel(s)...`);

    const timelines = session.token
        ? await fetchModernTimelines(
              session.token,
              selected.map((c) => c.id),
              timespanHours,
              now,
          )
        : await fetchLegacyTimelines(timespanHours, now);

    const channels: Channel[] = selected.map((plutoChannel) => {
        const seen = new Set<string>();
        const events: Event[] = [];
        for (const item of timelines.get(plutoChannel.id) ?? []) {
            const event = plutoTimelineToEvent(item, plutoChannel, config.artwork);
            if (event && !seen.has(event.startTime)) {
                seen.add(event.startTime);
                events.push(event);
            }
        }
        return {
            callSign: plutoChannel.name,
            affiliateName: plutoChannel.name,
            affiliateCallSign: null,
            channelId: `pluto-${plutoChannel.id}`,
            channelNo: plutoChannel.number ? String(plutoChannel.number) : null,
            events,
            id: plutoChannel.id,
            stationGenres: [],
            stationFilters: [],
            thumbnail: plutoChannel.logo || null,
        };
    });

    return { channels };
}
