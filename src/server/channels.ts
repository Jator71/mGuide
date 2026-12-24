/**
 * Channel lists for the admin grid, one row per channel, with the same
 * columns for every source.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveListing, type ListingConfig } from "../config.js";
import { getTVListingsWithLookup } from "../tvlistings.js";
import { fetchPlexChannels, getPlexToken } from "../plex.js";
import { openPlutoSession, selectPlutoChannels } from "../pluto.js";
import { fetchFastChannels, isFastSource } from "../fast.js";
import { fetchSdChannels } from "../schedulesdirect.js";
import { requireSdAccount } from "./sdaccount.js";
import { cacheDir, writeAtomic, type Lineup } from "./store.js";

export interface ChannelRow {
    /** What the grid saves when the box is ticked. */
    id: string;
    name: string;
    number: string;
    /** Gracenote station ID (Gracenote and Schedules Direct lineups only). */
    gracenoteId: string;
    /** Call sign or short key, e.g. ESPNHD. */
    key: string;
    /** Other values a saved selection may use for this channel. */
    aliases: string[];
    /** False when the source lists the channel but has no guide data for it. */
    guide?: boolean;
}

export interface ChannelCache {
    fetchedAt: string;
    channels: ChannelRow[];
}

/** Builds the zap2xml listing config for a lineup. */
export function toListingConfig(
    lineup: Lineup,
    extra: { timespan?: string; timezone?: string; channels?: string[]; outputFile?: string; artwork?: string } = {},
): ListingConfig {
    return resolveListing({
        name: lineup.name,
        source: lineup.source,
        lineupId: lineup.lineupId,
        headendId: lineup.headendId,
        device: lineup.device,
        country: lineup.country,
        postalCode: lineup.postalCode,
        url: lineup.url,
        plexToken: process.env["PLEX_TOKEN"] || undefined,
        userAgent: process.env["USER_AGENT"] || undefined,
        baseUrl: process.env["BASE_URL"] || undefined,
        ...extra,
    });
}

export async function fetchChannelRows(lineup: Lineup): Promise<ChannelRow[]> {
    if (lineup.source === "plex") {
        const channels = await fetchPlexChannels(await getPlexToken({ plexToken: process.env["PLEX_TOKEN"] }));
        return channels
            .map((c) => ({
                id: c.gridKey,
                name: c.title,
                number: "",
                gracenoteId: "",
                key: c.callSign ?? "",
                aliases: [c.title, c.callSign ?? ""],
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    if (isFastSource(lineup.source)) {
        const channels = await fetchFastChannels(lineup.source, lineup.url);
        return channels.map((c) => ({
            id: c.id,
            name: c.name,
            number: c.number,
            gracenoteId: "",
            key: c.id,
            aliases: [c.name, c.number],
            guide: c.programmes.length > 0 || Boolean(c.epgUrl) || Boolean(c.fallbackProgrammes?.length),
        }));
    }

    if (lineup.source === "pluto") {
        const { selected } = selectPlutoChannels((await openPlutoSession()).channels, []);
        return selected
            .map((c) => ({
                id: c.id,
                name: c.name,
                number: c.number ? String(c.number) : "",
                gracenoteId: "",
                key: c.slug ?? "",
                aliases: [c.name, c.slug ?? "", c.number ? String(c.number) : ""],
            }))
            .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
    }

    if (lineup.source === "schedulesdirect") {
        const channels = await fetchSdChannels(requireSdAccount(), lineup.lineupId ?? "");
        return channels
            .map(({ channel: c, numbers }) => ({
                id: c.channelId,
                name: c.affiliateName || c.callSign,
                number: c.channelNo ?? "",
                gracenoteId: c.channelId,
                key: c.callSign,
                aliases: [c.affiliateName ?? "", ...numbers],
            }))
            .sort((a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0) || a.key.localeCompare(b.key));
    }

    const data = await getTVListingsWithLookup(toListingConfig(lineup, { timespan: "6" }));
    return data.channels
        .map((c) => ({
            id: c.channelId,
            name: c.affiliateName || c.callSign,
            number: c.channelNo ?? "",
            gracenoteId: c.channelId,
            key: c.callSign ?? "",
            aliases: [c.callSign, c.channelNo ?? "", c.affiliateName ?? "", c.affiliateCallSign ?? ""],
        }))
        .sort((a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0) || a.key.localeCompare(b.key));
}

function cachePath(lineup: Lineup): string {
    return join(cacheDir, `${lineup.id}.json`);
}

export function readChannelCache(lineup: Lineup): ChannelCache | undefined {
    const path = cachePath(lineup);
    if (!existsSync(path)) return undefined;
    try {
        return JSON.parse(readFileSync(path, "utf-8")) as ChannelCache;
    } catch {
        return undefined;
    }
}

export async function getChannels(lineup: Lineup, refresh = false): Promise<ChannelCache> {
    const cached = refresh ? undefined : readChannelCache(lineup);
    if (cached) return cached;
    const cache: ChannelCache = { fetchedAt: new Date().toISOString(), channels: await fetchChannelRows(lineup) };
    writeAtomic(cachePath(lineup), JSON.stringify(cache));
    return cache;
}

const norm = (value: string) => value.trim().toLowerCase();

/** Which rows a saved selection covers (by ID, or by call sign / number / name for imported lists). */
export function isSelected(row: ChannelRow, selected: Set<string>): boolean {
    return [row.id, row.key, ...row.aliases].some((value) => value !== "" && selected.has(norm(value)));
}

export function selectionSet(lineup: Lineup): Set<string> {
    return new Set(lineup.selected.map(norm));
}
