/**
 * Schedules Direct, the paid listings service (JSON API 20141201):
 * https://github.com/SchedulesDirect/JSON-Service/wiki/API-20141201
 *
 * It limits sign-ins and blocks clients that ask for too much, so tokens are reused, only the wanted stations are
 * asked for, and only days and programmes that changed since the last download are fetched. Results are converted
 * to the Gracenote grid shape, so XMLTV building, merging and shells work unchanged. Station IDs are Gracenote's.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { filterChannels } from "./channelfilter.js";
import type { ListingConfig } from "./config.js";
import { MGUIDE_VERSION } from "./server/version.js";
import type { Channel, Event, GridApiResponse } from "./tvlistings.js";

export const sdBaseUrl = "https://json.schedulesdirect.org/20141201";
/** Schedules Direct identifies programs by name/version, so this is never a browser's user agent. */
const userAgent = `mGuide/${MGUIDE_VERSION}`;
const stationsPerRequest = 500;
const programsPerRequest = 2000;
const dayMs = 86400_000;

export interface SdAccount {
    username: string;
    /** SHA-1 of the password: what the service asks for, so the password itself is never kept. */
    passwordHash: string;
}

export interface SdLineup {
    lineupId: string;
    name: string;
    location: string;
    transport: string;
}

export const hashSdPassword = (password: string) => createHash("sha1").update(password).digest("hex");

/** Account for the command line, from SD_USERNAME and SD_PASSWORD. */
export function sdAccountFromEnv(): SdAccount | undefined {
    const username = process.env["SD_USERNAME"];
    const password = process.env["SD_PASSWORD"];
    return username && password ? { username, passwordHash: hashSdPassword(password) } : undefined;
}

// ---------- requests ----------

export class SchedulesDirectError extends Error {
    constructor(
        readonly code: number,
        message: string,
    ) {
        super(message);
        this.name = "SchedulesDirectError";
    }
}

const knownErrors: Record<number, string> = {
    3000: "Schedules Direct is offline for now. Try again in an hour.",
    4001: "Your Schedules Direct account has expired.",
    4002: "Schedules Direct refused the user name or password.",
    4003: "Schedules Direct refused the user name or password.",
    4004: "Schedules Direct locked the account for 15 minutes after too many wrong passwords.",
    4008: "Your Schedules Direct account is inactive. Sign in on their website to turn it back on.",
    4009: "Schedules Direct got too many sign-ins today. Try again tomorrow.",
};
const tokenExpired = 4006;
const noLineups = 4102;
const scheduleQueued = 7100;
const programQueued = 6001;

async function call<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
    const response = await fetch(`${sdBaseUrl}/${path}`, {
        method,
        signal: AbortSignal.timeout(180_000),
        headers: {
            "User-Agent": userAgent,
            "Accept-Encoding": "gzip, deflate",
            ...(token ? { token } : {}),
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let data: unknown;
    try {
        data = await response.json();
    } catch {
        throw new Error(`Schedules Direct answered ${response.status} without readable data.`);
    }
    const answer = (Array.isArray(data) ? {} : (data ?? {})) as { code?: number; message?: string; response?: string };
    if (answer.code || !response.ok) {
        const code = answer.code ?? 0;
        throw new SchedulesDirectError(
            code,
            knownErrors[code] ?? `Schedules Direct said: ${answer.message || answer.response || response.status}`,
        );
    }
    return data as T;
}

const tokens = new Map<string, { token: string; until: number }>();

/** Forgets sign-ins (tests). */
export function resetSdTokens(): void {
    tokens.clear();
}

/** Calls the service, signing in only when there is no usable token. */
async function ask<T>(account: SdAccount, method: string, path: string, body?: unknown): Promise<T> {
    const key = `${account.username}\n${account.passwordHash}`;
    for (let retried = false; ; retried = true) {
        let entry = tokens.get(key);
        if (!entry || entry.until <= Date.now()) {
            const signIn = await call<{ token: string; tokenExpires?: number }>("POST", "token", {
                username: account.username,
                password: account.passwordHash,
            });
            const until = signIn.tokenExpires ? signIn.tokenExpires * 1000 : Date.now() + dayMs;
            entry = { token: signIn.token, until: until - 60_000 };
            tokens.set(key, entry);
        }
        try {
            return await call<T>(method, path, body, entry.token);
        } catch (error) {
            if (retried || !(error instanceof SchedulesDirectError) || error.code !== tokenExpired) throw error;
            tokens.delete(key);
        }
    }
}

// ---------- lineups ----------

/** The lineups in the account. Also the way to check a user name and password. */
export async function listSdLineups(account: SdAccount): Promise<SdLineup[]> {
    interface Raw {
        lineup?: string;
        name?: string;
        location?: string;
        transport?: string;
        isDeleted?: boolean;
    }
    try {
        const { lineups = [] } = await ask<{ lineups?: Raw[] }>(account, "GET", "lineups");
        return lineups.flatMap((l) =>
            l.lineup && !l.isDeleted
                ? [
                      {
                          lineupId: l.lineup,
                          name: l.name || l.lineup,
                          location: l.location ?? "",
                          transport: l.transport ?? "",
                      },
                  ]
                : [],
        );
    } catch (error) {
        // An account without any lineup is reported as an error.
        if (error instanceof SchedulesDirectError && error.code === noLineups) return [];
        throw error;
    }
}

export async function findSdLineups(account: SdAccount, country: string, postalCode: string): Promise<SdLineup[]> {
    if (!/^[A-Z]{3}$/i.test(country.trim())) throw new Error("Enter the country as three letters, such as USA.");
    if (!postalCode.trim()) throw new Error("Enter a ZIP / postal code.");
    const query = new URLSearchParams({ country: country.trim().toUpperCase(), postalcode: postalCode.trim() });
    const headends = await ask<
        { transport?: string; location?: string; lineups?: { lineup: string; name?: string }[] }[]
    >(account, "GET", `headends?${query.toString()}`);
    return headends.flatMap((h) =>
        (h.lineups ?? []).map((l) => ({
            lineupId: l.lineup,
            name: l.name || l.lineup,
            location: h.location ?? "",
            transport: h.transport ?? "",
        })),
    );
}

/** Adds a lineup to the account or takes it out. The service allows 6 additions a day. */
export async function changeSdLineup(account: SdAccount, lineupId: string, action: "add" | "remove"): Promise<void> {
    await ask(account, action === "add" ? "PUT" : "DELETE", `lineups/${encodeURIComponent(lineupId)}`);
}

export interface SdChannel {
    channel: Channel;
    /** Every number the lineup has it on (the channel itself carries the first). */
    numbers: string[];
}

/** A lineup's channels, without programmes. */
export async function fetchSdChannels(account: SdAccount, lineupId: string): Promise<SdChannel[]> {
    const { map = [], stations = [] } = await ask<{
        map?: { stationID: string; channel?: string; atscMajor?: number; atscMinor?: number; uhfVhf?: number }[];
        stations?: {
            stationID: string;
            name?: string;
            callsign?: string;
            stationLogo?: { URL?: string }[];
            logo?: { URL?: string };
        }[];
    }>(account, "GET", `lineups/${encodeURIComponent(lineupId)}`);
    const numbers = new Map<string, string[]>();
    for (const m of map) {
        const number = m.atscMajor
            ? `${m.atscMajor}.${m.atscMinor ?? 1}`
            : (m.channel ?? m.uhfVhf?.toString() ?? "").replace(/^0+(?=\d)/, "");
        const known = numbers.get(m.stationID) ?? [];
        if (number && !known.includes(number)) known.push(number);
        numbers.set(m.stationID, known);
    }
    const seen = new Set<string>();
    return stations.flatMap((s) => {
        if (seen.has(s.stationID)) return [];
        seen.add(s.stationID);
        const own = numbers.get(s.stationID) ?? [];
        const channel: Channel = {
            callSign: s.callsign || s.name || s.stationID,
            affiliateName: s.name || null,
            affiliateCallSign: null,
            channelId: s.stationID,
            channelNo: own[0] ?? null,
            events: [],
            id: s.stationID,
            stationGenres: [],
            stationFilters: [],
            thumbnail: s.stationLogo?.[0]?.URL ?? s.logo?.URL ?? null,
        };
        return [{ channel, numbers: own }];
    });
}

// ---------- listings ----------

interface Airing {
    programID: string;
    airDateTime: string;
    /** Seconds. */
    duration: number;
    md5: string;
    new?: boolean;
    premiere?: boolean;
    liveTapeDelay?: string;
    isPremiereOrFinale?: string;
    audioProperties?: string[];
}

interface RawProgram {
    programID: string;
    code?: number;
    md5?: string;
    titles?: { title120?: string }[];
    episodeTitle150?: string;
    descriptions?: Record<string, { descriptionLanguage?: string; description?: string }[] | undefined>;
    originalAirDate?: string;
    entityType?: string;
    genres?: string[];
    metadata?: Record<string, { season?: number; episode?: number }>[];
    contentRating?: { body?: string; code?: string }[];
    movie?: { year?: string };
}

/** What is kept of a program between downloads. */
interface StoredProgram {
    md5: string;
    rating: string | null;
    program: Event["program"];
}

interface SdStore {
    /** Station ID, then day (UTC). */
    days: Record<string, Record<string, { md5: string; airings: Airing[] }>>;
    programs: Record<string, StoredProgram>;
}

function readStore(file: string | undefined): SdStore {
    if (file && existsSync(file)) {
        try {
            const data = JSON.parse(readFileSync(file, "utf-8")) as Partial<SdStore>;
            if (data.days && data.programs) return { days: data.days, programs: data.programs };
        } catch {
            // unreadable: download everything again
        }
    }
    return { days: {}, programs: {} };
}

function writeStore(file: string | undefined, store: SdStore): void {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(store));
    renameSync(`${file}.tmp`, file);
}

const homeRatings = ["USA Parental Rating", "Motion Picture Association of America"];

function toStoredProgram(raw: RawProgram, md5: string): StoredProgram {
    const id = raw.programID;
    const isMovie = id.startsWith("MV");
    const genres = new Set((raw.genres ?? []).map((g) => g.toLowerCase()));
    // The XMLTV builder and TV apps look for these exact words.
    if (isMovie) genres.add("movie");
    if (id.startsWith("SP") || raw.entityType === "Sports") genres.add("sports");
    if (genres.size === 0 && /^(EP|SH)/.test(id)) genres.add("series");

    const texts = raw.descriptions?.["description1000"] ?? raw.descriptions?.["description100"] ?? [];
    const text = texts.find((d) => d.descriptionLanguage?.startsWith("en")) ?? texts[0];
    const numbers = (raw.metadata ?? []).flatMap((m) => Object.values(m)).find((m) => m.episode);
    const ratings = raw.contentRating ?? [];
    const rating = ratings.find((r) => homeRatings.includes(r.body ?? "")) ?? ratings[0];
    return {
        md5,
        // Schedules Direct writes TVPG where Gracenote and TV apps write TV-PG.
        rating: rating?.code?.replace(/^TV(?=(Y7?|G|PG|14|MA)$)/, "TV-") ?? null,
        program: {
            title: raw.titles?.[0]?.title120 ?? "",
            id,
            tmsId: "",
            shortDesc: text?.description ?? null,
            season: numbers?.season ? String(numbers.season) : null,
            releaseYear: raw.movie?.year ?? null,
            episode: numbers?.episode ? String(numbers.episode) : null,
            episodeTitle: raw.episodeTitle150 ?? null,
            seriesId: "",
            isGeneric: "0",
            ...(raw.originalAirDate ? { originalAirDate: raw.originalAirDate } : {}),
            genres: [...genres],
        },
    };
}

function toEvent(airing: Airing, stored: StoredProgram, channel: Channel): Event {
    const start = Date.parse(airing.airDateTime);
    const special = airing.isPremiereOrFinale ?? "";
    const audio = airing.audioProperties ?? [];
    const flag = [
        airing.new && "New",
        airing.liveTapeDelay === "Live" && "Live",
        (airing.premiere || special.includes("Premiere")) && "Premiere",
        special.includes("Finale") && "Finale",
    ].filter((f): f is string => Boolean(f));
    return {
        callSign: channel.callSign,
        duration: Math.round(airing.duration / 60).toString(),
        startTime: new Date(start).toISOString(),
        endTime: new Date(start + airing.duration * 1000).toISOString(),
        // Their pictures can only be opened while signed in, so TV apps couldn't show them.
        thumbnail: null,
        channelNo: channel.channelNo ?? "",
        seriesId: "",
        rating: stored.rating,
        flag,
        tags: [...(audio.includes("stereo") ? ["Stereo"] : []), ...(audio.includes("cc") ? ["CC"] : [])],
        program: stored.program,
    };
}

function* batches<T>(items: T[], size: number): Generator<T[]> {
    for (let at = 0; at < items.length; at += size) yield items.slice(at, at + size);
}

/** Downloads the days that changed. Returns the stations whose listings the service is still preparing. */
async function updateDays(account: SdAccount, store: SdStore, stations: string[], days: string[]) {
    const waiting = new Set<string>();
    for (const some of batches(stations, stationsPerRequest)) {
        const current = await ask<Record<string, Record<string, { code?: number; md5?: string }>>>(
            account,
            "POST",
            "schedules/md5",
            some.map((stationID) => ({ stationID, date: days })),
        );
        const changed = some.flatMap((stationID) => {
            const date = Object.entries(current[stationID] ?? {})
                .filter(([day, d]) => {
                    if (d.code === scheduleQueued) waiting.add(stationID);
                    return !d.code && d.md5 && store.days[stationID]?.[day]?.md5 !== d.md5;
                })
                .map(([day]) => day);
            return date.length ? [{ stationID, date }] : [];
        });
        if (changed.length === 0) continue;
        const answer = await ask<
            {
                stationID: string;
                code?: number;
                programs?: Airing[];
                metadata?: { startDate?: string; md5?: string };
            }[]
        >(account, "POST", "schedules", changed);
        for (const { stationID, code, programs, metadata } of answer) {
            if (code === scheduleQueued) waiting.add(stationID);
            if (code || !programs || !metadata?.startDate) continue;
            (store.days[stationID] ??= {})[metadata.startDate] = {
                md5: metadata.md5 ?? "",
                airings: programs.map((a) => ({
                    programID: a.programID,
                    airDateTime: a.airDateTime,
                    duration: a.duration,
                    md5: a.md5,
                    new: a.new,
                    premiere: a.premiere,
                    liveTapeDelay: a.liveTapeDelay,
                    isPremiereOrFinale: a.isPremiereOrFinale,
                    audioProperties: a.audioProperties,
                })),
            };
        }
    }
    return waiting;
}

/** Downloads programmes that are new or changed. Returns how many the service is still preparing. */
async function updatePrograms(account: SdAccount, store: SdStore, stations: string[]): Promise<number> {
    const wanted = new Map<string, string>();
    for (const station of stations)
        for (const day of Object.values(store.days[station] ?? {}))
            for (const a of day.airings) if (store.programs[a.programID]?.md5 !== a.md5) wanted.set(a.programID, a.md5);
    let queued = 0;
    for (const some of batches([...wanted.keys()], programsPerRequest)) {
        for (const p of await ask<RawProgram[]>(account, "POST", "programs", some)) {
            if (p.code === programQueued) queued++;
            if (p.code || !p.titles?.[0]?.title120) continue;
            // Their md5 can be newer than the schedule's; the schedule catches up a few minutes later.
            store.programs[p.programID] = toStoredProgram(p, p.md5 ?? wanted.get(p.programID) ?? "");
        }
    }
    return queued;
}

/** Forgets days that are over and programmes nothing lists any more. */
function prune(store: SdStore, firstDay: string): void {
    const listed = new Set<string>();
    for (const [station, days] of Object.entries(store.days)) {
        for (const [day, { airings }] of Object.entries(days)) {
            if (day < firstDay) delete days[day];
            else for (const a of airings) listed.add(a.programID);
        }
        if (Object.keys(days).length === 0) delete store.days[station];
    }
    for (const id of Object.keys(store.programs)) if (!listed.has(id)) delete store.programs[id];
}

/**
 * Listings for a lineup's wanted channels (none listed = all of them). `storeFile` keeps what was downloaded, shared
 * by every Schedules Direct lineup, so the next call only fetches changes.
 */
export async function getSdListings(
    config: Pick<ListingConfig, "name" | "lineupId" | "channels" | "timespan">,
    account: SdAccount | undefined,
    storeFile?: string,
    now = Date.now(),
): Promise<GridApiResponse> {
    if (!account) throw new Error("Not signed in to Schedules Direct.");
    const label = config.name || config.lineupId;
    const all = (await fetchSdChannels(account, config.lineupId)).map((c) => c.channel);
    const { data, unmatched } = filterChannels({ channels: all }, config.channels);
    if (unmatched.length > 0) console.warn(`${label}: channels not in this lineup any more: ${unmatched.join(", ")}`);

    const end = now + parseInt(config.timespan, 10) * 3600_000;
    // Yesterday (UTC) holds what started before midnight and is still on. The service has about 14 days.
    const day = (offset: number) => new Date(now + offset * dayMs).toISOString().slice(0, 10);
    const days = Array.from({ length: 15 }, (_, i) => day(i - 1)).filter((d) => Date.parse(d) < end);
    const stations = data.channels.map((c) => c.channelId);

    const store = readStore(storeFile);
    let waiting: Set<string>;
    let queued: number;
    try {
        waiting = await updateDays(account, store, stations, days);
        queued = await updatePrograms(account, store, stations);
    } finally {
        // Kept after a failure too, so the next try goes on from here.
        prune(store, days[0]!);
        writeStore(storeFile, store);
    }

    for (const channel of data.channels) {
        channel.events = Object.values(store.days[channel.channelId] ?? {})
            .flatMap((d) => d.airings)
            .flatMap((a) => {
                const stored = store.programs[a.programID];
                const start = Date.parse(a.airDateTime);
                return stored && start < end && start + a.duration * 1000 > now ? [toEvent(a, stored, channel)] : [];
            })
            .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
    }
    if (waiting.size || queued) {
        console.warn(
            `${label}: Schedules Direct is still preparing listings for ${waiting.size} channel(s) and details of ` +
                `${queued} programme(s), so this lineup is checked again within the hour`,
        );
        return { ...data, incomplete: true };
    }
    return data;
}
