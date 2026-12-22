/**
 * Channel logos for XML shells: a lookup in the iptv-org database (https://github.com/iptv-org/api#logos) and the
 * user's own uploaded logo files. The lookup only ever suggests logos; a shell that has one keeps it until the user
 * picks another.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchBytes } from "../fast.js";
import { dataDir, writeAtomic } from "./store.js";

const apiBase = () => (process.env["LOGO_API_URL"] || "https://iptv-org.github.io/api").replace(/\/+$/, "");

export interface LogoFile {
    url: string;
    /** Set when the logo belongs to one feed of the channel (e.g. "West"), not to the channel as a whole. */
    feed?: string;
    width: number;
    height: number;
    format: string;
    /** False for an old logo the channel no longer uses. */
    inUse: boolean;
}

export interface LogoChannel {
    id: string;
    name: string;
    altNames: string[];
    country: string;
    closed: boolean;
    logos: LogoFile[];
}

export interface LogoCandidate extends LogoFile {
    channelId: string;
    channel: string;
    country: string;
    closed: boolean;
    /** exact: the channel has this very name; close: the same name apart from words like HD, TV or Channel. */
    match: "exact" | "close" | "partial";
}

// ---------- reading iptv-org's files ----------

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Joins iptv-org's channels.json and logos.json, keeping only channels that have a logo (and no adult ones). */
export function joinLogoData(channels: unknown, logos: unknown): LogoChannel[] {
    if (!Array.isArray(channels) || !Array.isArray(logos)) throw new Error("iptv-org's files are not lists");
    const byChannel = new Map<string, LogoFile[]>();
    for (const raw of logos as Array<Record<string, unknown> | null>) {
        const id = text(raw?.["channel"]);
        const url = text(raw?.["url"]);
        if (!raw || !id || !/^https?:\/\//i.test(url)) continue;
        const feed = text(raw["feed"]);
        const list = byChannel.get(id) ?? [];
        list.push({
            url,
            ...(feed ? { feed } : {}),
            width: Number(raw["width"]) || 0,
            height: Number(raw["height"]) || 0,
            format: text(raw["format"]).toUpperCase(),
            inUse: raw["in_use"] !== false,
        });
        byChannel.set(id, list);
    }
    const out: LogoChannel[] = [];
    for (const raw of channels as Array<Record<string, unknown> | null>) {
        const id = text(raw?.["id"]);
        const found = byChannel.get(id);
        if (!raw || !id || !found || raw["is_nsfw"] === true) continue;
        out.push({
            id,
            name: text(raw["name"]) || id,
            altNames: (Array.isArray(raw["alt_names"]) ? raw["alt_names"] : []).map(text).filter(Boolean),
            country: text(raw["country"]).toUpperCase(),
            closed: Boolean(raw["closed"]),
            logos: found,
        });
    }
    return out;
}

// ---------- matching ----------

const words = (name: string) =>
    name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/\+/g, " plus ")
        .replace(/['’]/g, "")
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
const filler = new Set(["the", "hd", "sd", "fhd", "uhd", "4k", "tv", "channel", "network", "east", "west"]);
const exactKey = (name: string) => words(name).join("");
/** The name without words that differ between guides. Empty when nothing else is left ("The Channel"). */
const looseKey = (name: string) =>
    words(name)
        .filter((w) => !filler.has(w))
        .join("");

export interface LogoIndex {
    fetchedAt: string;
    channels: LogoChannel[];
    keys: Array<{ exact: Set<string>; loose: Set<string>; words: string[] }>;
}

export function buildLogoIndex(channels: LogoChannel[], fetchedAt: string): LogoIndex {
    return {
        fetchedAt,
        channels,
        keys: channels.map((c) => {
            const names = [c.name, ...c.altNames];
            return {
                exact: new Set(names.map(exactKey).filter(Boolean)),
                loose: new Set(names.map(looseKey).filter(Boolean)),
                words: [...new Set(names.flatMap(words))],
            };
        }),
    };
}

const matchRank = { exact: 0, close: 1, partial: 2 } as const;
/** TV apps often can't draw SVG, so it goes after picture formats. */
const formatRank = (l: LogoFile) => (l.format === "SVG" || /\.svg(\?|$)/i.test(l.url) ? 1 : 0);

function bestLogos(logos: LogoFile[]): LogoFile[] {
    return [...logos].sort(
        (a, b) =>
            Number(b.inUse) - Number(a.inUse) ||
            Number(Boolean(a.feed)) - Number(Boolean(b.feed)) ||
            formatRank(a) - formatRank(b) ||
            b.width * b.height - a.width * a.height,
    );
}

/** Logos for a channel name, best first: exact names, then near ones, the user's own countries first in each. */
export function findLogos(index: LogoIndex, name: string, countries: string[] = [], limit = 40): LogoCandidate[] {
    const exact = exactKey(name);
    const loose = looseKey(name);
    const wanted = words(name).filter((w) => !filler.has(w));
    if (!exact) return [];
    const hits: Array<{ channel: LogoChannel; match: LogoCandidate["match"] }> = [];
    index.channels.forEach((channel, i) => {
        const key = index.keys[i]!;
        if (key.exact.has(exact)) hits.push({ channel, match: "exact" });
        else if (loose && key.loose.has(loose)) hits.push({ channel, match: "close" });
        else if (wanted.length && wanted.every((w) => key.words.some((k) => k.startsWith(w))))
            hits.push({ channel, match: "partial" });
    });
    const home = (c: LogoChannel) => (countries.includes(c.country) ? 0 : 1);
    hits.sort(
        (a, b) =>
            matchRank[a.match] - matchRank[b.match] ||
            home(a.channel) - home(b.channel) ||
            Number(a.channel.closed) - Number(b.channel.closed) ||
            a.channel.name.length - b.channel.name.length ||
            a.channel.name.localeCompare(b.channel.name),
    );
    return hits
        .flatMap(({ channel, match }) =>
            bestLogos(channel.logos).map((logo) => ({
                ...logo,
                channelId: channel.id,
                channel: channel.name,
                country: channel.country,
                closed: channel.closed,
                match,
            })),
        )
        .slice(0, limit);
}

/**
 * The one logo safe to suggest without the user choosing: exactly one open channel in the user's countries goes by
 * this name (or, failing that, by nearly this name), and it has a current logo in a format TV apps can draw.
 */
export function suggestLogo(index: LogoIndex, name: string, countries: string[]): string | undefined {
    const found = findLogos(index, name, countries, Infinity).filter(
        (c) => c.match !== "partial" && countries.includes(c.country) && !c.closed,
    );
    const best = found[0];
    if (!best) return undefined;
    const same = found.filter((c) => c.match === best.match);
    if (new Set(same.map((c) => c.channelId)).size > 1) return undefined;
    return same.find((c) => c.inUse && !c.feed && !formatRank(c))?.url;
}

/** Lineups use three-letter country codes; iptv-org uses two letters, with UK for Britain. */
const shortCountry: Record<string, string> = {
    USA: "US",
    CAN: "CA",
    GBR: "UK",
    GB: "UK",
    AUS: "AU",
    MEX: "MX",
    NZL: "NZ",
    IRL: "IE",
    DEU: "DE",
    AUT: "AT",
    CHE: "CH",
    ESP: "ES",
    PRT: "PT",
    SWE: "SE",
    DNK: "DK",
    POL: "PL",
    BRA: "BR",
};
export function logoCountries(countries: string[]): string[] {
    const out = countries.map((c) => c.trim().toUpperCase()).map((c) => shortCountry[c] ?? c.slice(0, 2));
    return [...new Set(out.filter(Boolean))];
}

// ---------- the saved copy ----------

const cacheFile = () => join(dataDir, "cache", "iptv-org-logos.json");
const maxAgeMs = 7 * 24 * 3600_000;
const retryMs = 3600_000;
let index: LogoIndex | undefined;
let lastFailure: { at: number; message: string } | undefined;
let inFlight: Promise<LogoIndex> | undefined;

function readCache(): LogoIndex | undefined {
    try {
        const saved = JSON.parse(readFileSync(cacheFile(), "utf-8")) as { fetchedAt: string; channels: LogoChannel[] };
        return buildLogoIndex(saved.channels, saved.fetchedAt);
    } catch {
        return undefined;
    }
}

async function download(): Promise<LogoIndex> {
    const get = async (name: string) =>
        JSON.parse(new TextDecoder().decode(await fetchBytes(`${apiBase()}/${name}.json`))) as unknown;
    const [channels, logos] = await Promise.all([get("channels"), get("logos")]);
    const joined = joinLogoData(channels, logos);
    if (!joined.length) throw new Error("iptv-org's files hold no logos");
    const fetchedAt = new Date().toISOString();
    mkdirSync(join(dataDir, "cache"), { recursive: true });
    writeAtomic(cacheFile(), JSON.stringify({ fetchedAt, channels: joined }));
    console.log(`Logo lookup: saved iptv-org's list (${joined.length} channels with logos).`);
    return buildLogoIndex(joined, fetchedAt);
}

/** The logo list: the saved copy, downloaded again once a week. A failed download falls back to the saved copy. */
export async function loadLogoIndex(now = Date.now()): Promise<LogoIndex> {
    index ??= readCache();
    if (index && now - Date.parse(index.fetchedAt) < maxAgeMs) return index;
    if (lastFailure && index && now - lastFailure.at < retryMs) return index;
    inFlight ??= download().finally(() => (inFlight = undefined));
    try {
        index = await inFlight;
        lastFailure = undefined;
        return index;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        lastFailure = { at: now, message };
        console.warn(`Logo lookup: could not download iptv-org's list: ${message}`);
        if (index) return index;
        throw new Error(`Could not download iptv-org's logo list: ${message}`);
    }
}

// ---------- the user's own logo files ----------

export const logosDir = join(dataDir, "logos");
export const maxLogoBytes = 5 * 1024 * 1024;
export const logoNamePattern = /^[a-f0-9]{16}\.(png|jpg|gif|webp)$/;

/** The picture type from the file's first bytes; its name is not trusted. */
export function logoType(bytes: Uint8Array): "png" | "jpg" | "gif" | "webp" | undefined {
    const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
    if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
    if (ascii(0, 4) === "GIF8") return "gif";
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
    return undefined;
}

/** Saves an uploaded logo and returns its path on this server. The same picture is only kept once. */
export function saveLogo(bytes: Uint8Array): string {
    if (!bytes.length) throw new Error("That file is empty.");
    if (bytes.length > maxLogoBytes) throw new Error("That logo is over 5 MB. Use a smaller picture.");
    const type = logoType(bytes);
    if (!type) throw new Error("Use a PNG, JPG, GIF or WebP picture (many TV apps can't show SVG).");
    const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${type}`;
    mkdirSync(logosDir, { recursive: true });
    const path = join(logosDir, name);
    if (!existsSync(path)) writeFileSync(path, bytes);
    return `/logos/${name}`;
}
