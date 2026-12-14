/**
 * Programme artwork shape preference. "auto" keeps each source's own pick; "portrait" (posters) and
 * "landscape" (banners / 16:9 stills) use that shape when the source has it and fall back otherwise.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { GridApiResponse } from "./tvlistings.js";

export const artworkChoices = ["auto", "portrait", "landscape"] as const;
export type Artwork = (typeof artworkChoices)[number];
export type Shape = "portrait" | "landscape" | "unknown";

export interface ArtCandidate {
    url: string | null | undefined;
    shape: Shape;
}

export function isArtwork(value: unknown): value is Artwork {
    return typeof value === "string" && (artworkChoices as readonly string[]).includes(value);
}

/**
 * Pick an image. Candidates are in the source's own preferred order; "auto" takes the first one there is,
 * otherwise the first of the wanted shape, then the first of any shape.
 */
export function pickArtwork(candidates: ArtCandidate[], preference: Artwork = "auto"): string | null {
    const present = candidates.filter((c): c is { url: string; shape: Shape } => Boolean(c.url));
    if (preference !== "auto") {
        const match = present.find((c) => c.shape === preference);
        if (match) return match.url;
    }
    return present[0]?.url ?? null;
}

// ---- Gracenote ----
// Gracenote asset ids look like p30687311_b_v13_aa: the letter before the size number is the shape
// (v = vertical/portrait, h = horizontal/landscape). Other shapes of the same artwork often exist under
// the same id with the letter (and sometimes the size) changed, so they are checked before use.

const assetPattern = /^(.*_)([vh])(\d+)(_[a-z]{2}.*)$/;

export function gracenoteShape(asset: string): Shape {
    const m = assetPattern.exec(asset);
    return m ? (m[2] === "v" ? "portrait" : "landscape") : "unknown";
}

/** Ids to try for the other shape, best guess first. */
export function gracenoteAlternates(asset: string, preference: Artwork): string[] {
    const m = assetPattern.exec(asset);
    if (!m || preference === "auto" || gracenoteShape(asset) === preference) return [];
    const letter = preference === "portrait" ? "v" : "h";
    const sizes = [m[3]!, ...(preference === "portrait" ? ["13", "8"] : ["13", "9"])];
    return [...new Set(sizes)].map((size) => `${m[1]}${letter}${size}${m[4]}`);
}

export const gracenoteAssetUrl = (asset: string) =>
    asset.startsWith("http") ? asset : `https://ebyl.tmsimg.com/assets/${asset}.jpg`;

interface ArtCache {
    /** asset id + preference -> chosen asset id, or "" when no other shape was found. */
    [key: string]: { pick: string; at: number };
}

const missRetryMs = 7 * 86400_000;

function readCache(file: string | undefined): ArtCache {
    if (!file || !existsSync(file)) return {};
    try {
        return JSON.parse(readFileSync(file, "utf8")) as ArtCache;
    } catch {
        return {};
    }
}

function writeCache(file: string | undefined, cache: ArtCache): void {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + ".tmp", JSON.stringify(cache));
    renameSync(file + ".tmp", file);
}

async function exists(url: string): Promise<boolean> {
    try {
        const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
        return res.ok && (res.headers.get("content-type") ?? "image").startsWith("image");
    } catch {
        return false;
    }
}

/**
 * Swap Gracenote programme art for the wanted shape where Gracenote has it. Checks each artwork once
 * (results kept in cacheFile) and spends at most budgetMs per run; anything left keeps its original image
 * and is tried on the next run.
 */
export async function applyGracenoteArtwork(
    data: GridApiResponse,
    preference: Artwork,
    options: { cacheFile?: string; budgetMs?: number; check?: (url: string) => Promise<boolean> } = {},
): Promise<GridApiResponse> {
    if (preference === "auto") return data;
    const check = options.check ?? exists;
    const deadline = Date.now() + (options.budgetMs ?? 90_000);
    const cache = readCache(options.cacheFile);
    const now = Date.now();
    const key = (asset: string) => `${asset}|${preference}`;

    const todo = new Set<string>();
    for (const c of data.channels)
        for (const e of c.events) {
            const asset = e.thumbnail;
            if (!asset || asset.startsWith("http") || gracenoteShape(asset) === "unknown") continue;
            if (gracenoteShape(asset) === preference) continue;
            const hit = cache[key(asset)];
            if (hit && (hit.pick || now - hit.at < missRetryMs)) continue;
            todo.add(asset);
        }

    let found = 0;
    let checked = 0;
    const queue = [...todo];
    const worker = async () => {
        while (queue.length && Date.now() < deadline) {
            const asset = queue.shift()!;
            let pick = "";
            for (const alt of gracenoteAlternates(asset, preference)) {
                if (await check(gracenoteAssetUrl(alt))) {
                    pick = alt;
                    break;
                }
            }
            cache[key(asset)] = { pick, at: Date.now() };
            checked++;
            if (pick) found++;
        }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    if (checked) writeCache(options.cacheFile, cache);
    if (todo.size)
        console.log(
            `Artwork: checked ${checked} of ${todo.size} Gracenote image(s) for a ${preference} version, found ${found}` +
                (queue.length ? `; the rest are checked on the next run` : ""),
        );

    let swapped = 0;
    for (const c of data.channels)
        for (const e of c.events) {
            const pick = e.thumbnail ? cache[key(e.thumbnail)]?.pick : undefined;
            if (pick) {
                e.thumbnail = pick;
                swapped++;
            }
        }
    if (swapped) console.log(`Artwork: using ${preference} images for ${swapped} programme(s).`);
    return data;
}
