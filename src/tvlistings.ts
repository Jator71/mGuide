import { defaultPref, type ListingConfig } from "./config.js";
import { fetchProviders, formatProviders, matchProvider } from "./providers.js";
import { fetchWithBackoff } from "./ratelimit.js";

/**
 * Gracenote answers HTTP 200 with `{"message": "No channels available..."}`
 * (and no `channels` array) when it does not recognise the lineup parameters.
 */
export class NoChannelsError extends Error {
    constructor(
        message: string,
        readonly apiMessage: string,
    ) {
        super(message);
        this.name = "NoChannelsError";
    }
}

/** How many 6-hour grid chunks are requested at the same time. */
const maxParallelChunks = 6;

export interface Program {
    title: string;
    id: string;
    tmsId: string;
    shortDesc: string | null;
    season: string | null;
    releaseYear: string | null;
    episode: string | null;
    episodeTitle: string | null;
    seriesId: string;
    isGeneric: string;
    originalAirDate?: string;
    episodeAirDate?: string;
    genres?: string[];
}

export interface Event {
    callSign: string;
    duration: string;
    startTime: string;
    endTime: string;
    thumbnail: string | null;
    channelNo: string;
    filter?: string[];
    seriesId: string;
    rating: string | null;
    flag: string[];
    tags: string[];
    program: Program;
}

export interface Channel {
    callSign: string;
    affiliateName: string | null;
    affiliateCallSign: string | null;
    channelId: string;
    channelNo: string | null;
    events: Event[];
    id: string;
    stationGenres: boolean[];
    stationFilters: string[];
    thumbnail: string | null;
    /** The logo is a URL the user chose, so it is written out as it is (query string included). */
    ownLogo?: boolean;
}

export interface GridApiResponse {
    channels: Channel[];
    /** The source is still preparing part of this, so it is worth asking again soon. */
    incomplete?: boolean;
}

interface RawGridApiResponse {
    channels?: Channel[];
    message?: string;
}

function parseApiMessage(body: string): string | undefined {
    try {
        const parsed = JSON.parse(body) as { message?: unknown };
        return typeof parsed?.message === "string" ? parsed.message : undefined;
    } catch {
        return undefined;
    }
}

function buildUrl(config: ListingConfig, time: number, timespan: number): string {
    // Build query string in a fixed order; timezone is intentionally left blank.
    const orderedParams: Array<[string, string]> = [
        ["lineupId", config.lineupId],
        ["timespan", timespan.toString()],
        ["headendId", config.headendId],
        ["country", config.country],
        ["timezone", ""], // no longer used
        ["device", config.device],
        ["postalCode", config.postalCode],
        ["isOverride", "true"],
        ["time", time.toString()],
        ["pref", config.pref || defaultPref],
        ["userId", "-"],
        ["aid", "chi"],
        ["languagecode", "en-us"],
    ];

    const query = orderedParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");

    return `${config.baseUrl}?${query}`;
}

export async function getTVListings(config: ListingConfig): Promise<GridApiResponse> {
    const totalHours = parseInt(config.timespan, 10);
    const chunkHours = 6;
    const now = Math.floor(Date.now() / 1000);
    const channelsMap: Map<string, Channel> = new Map();

    console.log(`Fetching ${totalHours} hours of TV listings in ${chunkHours}-hour chunks...`);

    const tasks: Array<() => Promise<void>> = [];

    for (let offset = 0; offset < totalHours; offset += chunkHours) {
        const time = now + offset * 3600;
        const url = buildUrl(config, time, chunkHours);

        tasks.push(() => {
            console.log(`Fetching chunk ${offset / chunkHours + 1}/${Math.ceil(totalHours / chunkHours)}: ${url}`);

            return fetchWithBackoff(url, { headers: { "User-Agent": config.userAgent || "" } }, { baseDelayMs: 5000 })
                .then(async (response) => {
                    if (!response.ok) {
                        const errorBody = await response.text();
                        // Gracenote sends "No channels available" as a 400 with a JSON message.
                        const apiMessage = parseApiMessage(errorBody);
                        if (apiMessage && /no channels/i.test(apiMessage)) {
                            throw new NoChannelsError(
                                `Gracenote returned no channels for lineupId=${config.lineupId} headendId=${config.headendId} device=${config.device}: ${apiMessage}`,
                                apiMessage,
                            );
                        }
                        throw new Error(
                            `Failed to fetch URL ${url}: ${response.status} ${response.statusText} - ${errorBody.substring(0, 200)}...`,
                        );
                    }
                    return response.json() as Promise<RawGridApiResponse>;
                })
                .then((raw: RawGridApiResponse) => {
                    if (!raw || !Array.isArray(raw.channels)) {
                        const apiMessage = raw?.message ?? JSON.stringify(raw).substring(0, 200);
                        throw new NoChannelsError(
                            `Gracenote returned no channels for lineupId=${config.lineupId} headendId=${config.headendId} device=${config.device}: ${apiMessage}`,
                            apiMessage,
                        );
                    }
                    const chunkData = raw as GridApiResponse;
                    console.log(`Chunk ${offset / chunkHours + 1} returned ${chunkData.channels.length} channels`);
                    for (const newChannel of chunkData.channels) {
                        const processedEvents = newChannel.events.map((event) => {
                            const newProgram = { ...event.program };
                            const currentGenres = new Set<string>(newProgram.genres || []);

                            if (event.filter && event.filter.length > 0) {
                                event.filter.forEach((filterTag) => {
                                    const genre = filterTag.replace(/filter-/i, "").toLowerCase();
                                    if (genre) {
                                        currentGenres.add(genre);
                                    }
                                });
                            }

                            const isMovie = newProgram.id?.startsWith("MV");

                            if (currentGenres.size === 0 && !isMovie) {
                                if (newProgram.seriesId && newProgram.seriesId !== "0") {
                                    currentGenres.add("series");
                                }
                            }

                            newProgram.genres = Array.from(currentGenres);

                            return { ...event, program: newProgram };
                        });

                        if (!channelsMap.has(newChannel.channelId)) {
                            channelsMap.set(newChannel.channelId, {
                                ...newChannel,
                                events: processedEvents,
                            });
                        } else {
                            const existingChannel = channelsMap.get(newChannel.channelId)!;
                            existingChannel.events.push(...processedEvents);
                        }
                    }
                })
                .catch((fetchError) => {
                    if (!(fetchError instanceof NoChannelsError)) {
                        console.error(`Error fetching chunk ${offset / chunkHours + 1}:`, fetchError);
                    }
                    throw fetchError;
                });
        });
    }

    // Long timespans (up to 14 days = 56 chunks) are fetched a few at a time
    // so Gracenote does not see a burst of parallel requests.
    console.log("Waiting for all chunks to complete...");
    let next = 0;
    let failed = false;
    const worker = async () => {
        while (!failed && next < tasks.length) {
            try {
                await tasks[next++]!();
            } catch (error) {
                failed = true; // stop starting new chunks once one has failed
                throw error;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(maxParallelChunks, tasks.length) }, worker));

    console.log(`Completed fetching TV listings. Total unique channels: ${channelsMap.size}`);
    return { channels: Array.from(channelsMap.values()) };
}

function describe(config: ListingConfig): string {
    return `lineupId=${config.lineupId} headendId=${config.headendId} device=${config.device} pref=${config.pref || defaultPref}`;
}

/**
 * Fetches listings, and if Gracenote says the lineup has no channels, looks up
 * the providers for the listing's postal code and retries with the exact
 * lineupId / headendId / device Gracenote's own site uses for that provider.
 * If that still returns nothing and no custom `pref` was configured, one more
 * attempt is made without the default grid preference filters.
 */
export async function getTVListingsWithLookup(config: ListingConfig): Promise<GridApiResponse> {
    let firstError: NoChannelsError;
    try {
        return await getTVListings(config);
    } catch (error) {
        if (!(error instanceof NoChannelsError)) {
            throw error;
        }
        firstError = error;
    }

    console.warn(`No channels for ${describe(config)} (${firstError.apiMessage}).`);

    if (!config.postalCode || config.postalCode === "-") {
        throw new Error(
            `${firstError.message}\nSet postalCode (--postalCode / POSTAL_CODE) so zap2xml can look up the exact lineup ` +
                `parameters Gracenote uses, or run with --findLineups --postalCode=ZIP to list them.`,
        );
    }

    console.log(`Looking up Gracenote providers for ${config.country} ${config.postalCode}...`);
    const providers = await fetchProviders({
        country: config.country,
        postalCode: config.postalCode,
        userAgent: config.userAgent,
    });
    const match = matchProvider(providers, config.lineupId, config.headendId);

    if (!match) {
        throw new Error(
            `${firstError.message}\nNo Gracenote provider for ${config.country} ${config.postalCode} matches ` +
                `lineupId=${config.lineupId}. Providers available there:\n${formatProviders(providers)}\n` +
                `Use one of the LINEUP ID values above (and its HEADEND ID / DEVICE via headendId / device if needed).`,
        );
    }

    const attempts: ListingConfig[] = [
        { ...config, lineupId: match.lineupId, headendId: match.headendId, device: match.device || "-" },
    ];
    if (!config.pref) {
        attempts.push({ ...attempts[0]!, pref: "-" });
    }

    let lastError: NoChannelsError = firstError;
    for (const attempt of attempts) {
        if (describe(attempt) === describe(config)) {
            continue;
        }
        console.log(`Retrying "${match.name}" (${match.type}) with ${describe(attempt)}`);
        try {
            const data = await getTVListings(attempt);
            console.log(
                `Tip: set lineupId=${attempt.lineupId}, headendId=${attempt.headendId}, device=${attempt.device}` +
                    (attempt.pref ? `, pref=${attempt.pref}` : "") +
                    " to skip this lookup next time.",
            );
            return data;
        } catch (error) {
            if (!(error instanceof NoChannelsError)) {
                throw error;
            }
            lastError = error;
        }
    }

    throw new Error(
        `${lastError.message}\nGracenote lists "${match.name}" (${match.type}) for ${config.postalCode} but returned ` +
            `no channels for it with any parameter set tried. The provider may not be available on the free ` +
            `Gracenote grid.`,
    );
}
