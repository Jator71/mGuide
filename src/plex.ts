/**
 * Guide data for Plex's free live channels ("Live TV on Plex").
 *
 * Gracenote has no lineup for these channels, so they come from Plex's own
 * EPG provider instead and are converted to the same shape as Gracenote grid
 * data, so XMLTV building and merging work unchanged.
 */
import { randomUUID } from "node:crypto";
import { fetchWithBackoff } from "./ratelimit.js";
import { pickArtwork, type Artwork } from "./artwork.js";
import type { ListingConfig } from "./config.js";
import type { Channel, Event, GridApiResponse } from "./tvlistings.js";

export const plexEpgBaseUrl = "https://epg.provider.plex.tv";
export const plexAnonymousTokenUrl = "https://clients.plex.tv/api/v2/users/anonymous";

/** One client identifier per run, as the Plex web app uses. */
const clientId = randomUUID().replace(/-/g, "");

/** Query parameters the Plex web app sends with every request. */
const plexParams: Record<string, string> = {
    "X-Plex-Product": "Plex Web",
    "X-Plex-Version": "4.145.1",
    "X-Plex-Platform": "Chrome",
    "X-Plex-Platform-Version": "132.0",
    "X-Plex-Model": "standalone",
    "X-Plex-Device": "Linux",
    "X-Plex-Provider-Version": "7.2",
    "X-Plex-Text-Format": "plain",
    "X-Plex-Language": "en",
    "X-Plex-Client-Identifier": clientId,
};

const plexHeaders = {
    Accept: "application/json",
    Origin: "https://app.plex.tv",
    Referer: "https://app.plex.tv/",
    "x-plex-provider-version": "7.2",
    "x-plex-client-identifier": clientId,
};

export function plexUrl(base: string, params: Record<string, string> = {}, token?: string): string {
    const query = new URLSearchParams({ ...plexParams, ...params, ...(token ? { "X-Plex-Token": token } : {}) });
    return `${base}${base.includes("?") ? "&" : "?"}${query.toString()}`;
}

export interface PlexChannel {
    gridKey: string;
    title: string;
    thumb?: string;
    callSign?: string;
}

interface PlexMedia {
    beginsAt: number;
    endsAt: number;
    premiere?: boolean;
}

interface PlexMetadata {
    type?: string;
    title?: string;
    grandparentTitle?: string;
    summary?: string;
    contentRating?: string;
    originallyAvailableAt?: string;
    year?: number;
    parentIndex?: number;
    index?: number;
    thumb?: string;
    grandparentThumb?: string;
    art?: string;
    grandparentArt?: string;
    Genre?: { tag: string }[];
    Media?: PlexMedia[];
}

async function getText(url: string, init: RequestInit = {}): Promise<string> {
    // Plex's EPG answers 429 to bursts: space requests out and back off when it does.
    const response = await fetchWithBackoff(url, init, { spacingMs: 200 });
    if (!response.ok) {
        const body = await response.text();
        throw new Error(
            `Plex request failed (${url.replace(/X-Plex-Token=[^&]+/, "X-Plex-Token=***")}): ` +
                `${response.status} ${response.statusText} - ${body.substring(0, 200)}`,
        );
    }
    return response.text();
}

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    return JSON.parse(await getText(url, init)) as T;
}

/** Plex answers the token request in JSON or XML depending on the day. */
export function parseAuthToken(body: string): string | undefined {
    try {
        const parsed = JSON.parse(body) as { authToken?: unknown };
        if (typeof parsed?.authToken === "string") {
            return parsed.authToken;
        }
    } catch {
        // not JSON
    }
    return body.match(/authToken="([^"]+)"/)?.[1];
}

/** Uses the configured token, or asks Plex for an anonymous one. */
export async function getPlexToken(config: Pick<ListingConfig, "plexToken">): Promise<string> {
    if (config.plexToken) {
        return config.plexToken;
    }

    try {
        const body = await getText(plexUrl(plexAnonymousTokenUrl), {
            method: "POST",
            headers: plexHeaders,
        });
        const token = parseAuthToken(body);
        if (token) {
            return token;
        }
        throw new Error("no authToken in response");
    } catch (error) {
        throw new Error(
            `Could not get an anonymous Plex token (${error instanceof Error ? error.message : String(error)}). ` +
                `Set plexToken / PLEX_TOKEN / --plexToken to your own Plex token.`,
        );
    }
}

async function fetchChannelPage(token: string, genre?: string): Promise<PlexChannel[]> {
    const data = await getJson<{ MediaContainer?: { Channel?: PlexChannel[] } }>(
        plexUrl(`${plexEpgBaseUrl}/lineups/plex/channels`, genre ? { genre } : {}, token),
        { headers: plexHeaders },
    );
    return data.MediaContainer?.Channel ?? [];
}

async function fetchGenres(token: string): Promise<string[]> {
    const data = await getJson<{
        MediaProvider?: { Feature?: { GridChannelFilter?: { identifier: string }[] }[] };
    }>(plexUrl(`${plexEpgBaseUrl}/`, {}, token), { headers: plexHeaders });
    const feature = data.MediaProvider?.Feature?.find((f) => Array.isArray(f.GridChannelFilter));
    return feature?.GridChannelFilter?.map((g) => g.identifier) ?? [];
}

/**
 * Lists Plex's free channels. The unfiltered list can come back empty for
 * anonymous tokens, so fall back to walking each genre like the Plex app does.
 */
export async function fetchPlexChannels(token: string): Promise<PlexChannel[]> {
    const all = await fetchChannelPage(token).catch(() => []);
    if (all.length > 0) {
        return all;
    }

    let genres = await fetchGenres(token).catch(() => [] as string[]);
    if (genres.length === 0) {
        genres = ["all", "news", "sports", "movies"];
    }

    const byKey = new Map<string, PlexChannel>();
    for (const genre of genres) {
        for (const channel of await fetchChannelPage(token, genre).catch(() => [])) {
            if (channel.gridKey && !byKey.has(channel.gridKey)) {
                byKey.set(channel.gridKey, channel);
            }
        }
    }
    return [...byKey.values()];
}

/** Picks channels by title, call sign or grid key (case-insensitive). Empty keeps all. */
export function selectPlexChannels(
    channels: PlexChannel[],
    wanted: string[],
): { selected: PlexChannel[]; unmatched: string[] } {
    if (wanted.length === 0) {
        return { selected: channels, unmatched: [] };
    }

    const norm = (value: string | undefined) => (value ?? "").trim().toLowerCase();
    const wantedKeys = new Map(wanted.map((entry) => [norm(entry), entry]));
    const matched = new Set<string>();
    const selected = channels.filter((channel) => {
        const hits = [channel.title, channel.callSign, channel.gridKey].map(norm).filter((k) => wantedKeys.has(k));
        hits.forEach((k) => matched.add(k));
        return hits.length > 0;
    });
    const unmatched = [...wantedKeys.entries()].filter(([key]) => !matched.has(key)).map(([, entry]) => entry);

    return { selected, unmatched };
}

function toIso(unixSeconds: number): string {
    return new Date(unixSeconds * 1000).toISOString();
}

/** Converts one Plex grid response into events, joining back-to-back airings of the same item. */
export function plexMetadataToEvents(
    metadata: PlexMetadata[],
    channel: PlexChannel,
    artwork: Artwork = "auto",
): Event[] {
    const events: Event[] = [];

    for (const item of metadata) {
        const media = [...(item.Media ?? [])]
            .filter((m) => typeof m.beginsAt === "number" && typeof m.endsAt === "number")
            .sort((a, b) => a.beginsAt - b.beginsAt);

        const segments: PlexMedia[] = [];
        for (const m of media) {
            const prev = segments[segments.length - 1];
            if (prev && prev.endsAt === m.beginsAt) {
                prev.endsAt = m.endsAt;
            } else {
                segments.push({ ...m });
            }
        }

        const isMovie = item.type === "movie";
        const title = item.grandparentTitle || item.title || "Unknown";
        const episodeTitle = item.grandparentTitle && item.title !== item.grandparentTitle ? item.title : null;
        const genres = new Set((item.Genre ?? []).map((g) => g.tag.toLowerCase()));
        if (isMovie) {
            genres.add("movie");
        }

        for (const segment of segments) {
            events.push({
                callSign: channel.title,
                duration: Math.round((segment.endsAt - segment.beginsAt) / 60).toString(),
                startTime: toIso(segment.beginsAt),
                endTime: toIso(segment.endsAt),
                thumbnail: pickArtwork(
                    isMovie
                        ? [
                              { url: item.thumb, shape: "portrait" },
                              { url: item.art, shape: "landscape" },
                          ]
                        : [
                              { url: item.thumb, shape: "landscape" },
                              { url: item.grandparentThumb, shape: "portrait" },
                              { url: item.grandparentArt, shape: "landscape" },
                              { url: item.art, shape: "landscape" },
                          ],
                    artwork,
                ),
                channelNo: "",
                seriesId: "",
                rating: item.contentRating || null,
                flag: segment.premiere ? ["Premiere"] : [],
                tags: [],
                program: {
                    title,
                    id: "",
                    tmsId: "",
                    shortDesc: item.summary || null,
                    season: item.parentIndex != null ? String(item.parentIndex) : null,
                    releaseYear: isMovie && item.year ? String(item.year) : null,
                    episode: item.index != null && !isMovie ? String(item.index) : null,
                    episodeTitle: episodeTitle ?? null,
                    seriesId: "",
                    isGeneric: "0",
                    ...(item.originallyAvailableAt ? { originalAirDate: item.originallyAvailableAt } : {}),
                    genres: [...genres],
                },
            });
        }
    }

    return events;
}

function gridDates(timespanHours: number, now: Date): string[] {
    const days = Math.max(1, Math.ceil(timespanHours / 24));
    const dates: string[] = [];
    for (let i = 0; i < days; i++) {
        const d = new Date(now.getTime() + i * 86400000);
        dates.push(d.toISOString().substring(0, 10));
    }
    return dates;
}

async function fetchChannelGrid(token: string, channel: PlexChannel, date: string): Promise<PlexMetadata[]> {
    const url = `${plexEpgBaseUrl}/grid?channelGridKey=${encodeURIComponent(channel.gridKey)}&date=${date}`;
    const data = await getJson<{ MediaContainer?: { Metadata?: PlexMetadata[] } }>(url, {
        headers: { ...plexHeaders, "x-plex-token": token },
    });
    return data.MediaContainer?.Metadata ?? [];
}

async function runLimited<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    const worker = async () => {
        while (next < tasks.length) {
            const index = next++;
            results[index] = await tasks[index]!();
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
}

export async function getPlexListings(config: ListingConfig, now = new Date()): Promise<GridApiResponse> {
    const token = await getPlexToken(config);
    const allChannels = await fetchPlexChannels(token);
    const { selected, unmatched } = selectPlexChannels(allChannels, config.channels);

    if (unmatched.length > 0) {
        console.warn(`Plex channels not found (check --listChannels): ${unmatched.join(", ")}`);
    }
    if (config.channels.length === 0) {
        console.warn(
            `No channels list set for the Plex source, so all ${selected.length} Plex channels will be fetched. ` +
                `Set channels to only fetch the ones you watch.`,
        );
    }

    const dates = gridDates(parseInt(config.timespan, 10) || 24, now);
    console.log(`Fetching ${dates.length} day(s) of Plex guide data for ${selected.length} channel(s)...`);

    const channels = await runLimited(
        selected.map((plexChannel) => async (): Promise<Channel> => {
            const seen = new Set<string>();
            const events: Event[] = [];
            for (const date of dates) {
                try {
                    const metadata = await fetchChannelGrid(token, plexChannel, date);
                    for (const event of plexMetadataToEvents(metadata, plexChannel, config.artwork)) {
                        if (!seen.has(event.startTime)) {
                            seen.add(event.startTime);
                            events.push(event);
                        }
                    }
                } catch (error) {
                    console.error(`Plex guide for "${plexChannel.title}" on ${date} failed:`, error);
                }
            }
            return {
                callSign: plexChannel.title,
                affiliateName: plexChannel.title,
                affiliateCallSign: null,
                channelId: `plex-${plexChannel.gridKey}`,
                channelNo: null,
                events,
                id: plexChannel.gridKey,
                stationGenres: [],
                stationFilters: [],
                thumbnail: plexChannel.thumb || null,
            };
        }),
        2,
    );

    return { channels };
}
