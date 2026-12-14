/**
 * Server-side reading of generated XMLTV files for the /guide page, so the
 * browser only receives the channels and programmes of the visible window.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { outputDir } from "./store.js";
import { parseGuide, type GuideProgramme, type ParsedGuide } from "../xmltvparse.js";

export { parseGuide };

const cache = new Map<string, { mtime: number; guide: ParsedGuide }>();

/** Parses an output file once per change. */
export function loadGuide(name: string): ParsedGuide | undefined {
    if (!/^[\w.-]+\.xml$/.test(name)) return undefined;
    const path = join(outputDir, name);
    if (!existsSync(path)) return undefined;
    const mtime = statSync(path).mtimeMs;
    const hit = cache.get(name);
    if (hit && hit.mtime === mtime) return hit.guide;
    const guide = parseGuide(readFileSync(path, "utf-8"));
    cache.set(name, { mtime, guide });
    return guide;
}

/** The channels and the programmes that overlap [from, to). */
export function guideWindow(guide: ParsedGuide, from: number, to: number) {
    const programmes: Record<string, GuideProgramme[]> = {};
    for (const [id, list] of guide.programmes) {
        // Lists are sorted by start; programmes are short, so a linear scan from a binary-searched point is enough.
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (list[mid]!.start < from - 24 * 3600_000) lo = mid + 1;
            else hi = mid;
        }
        const hits: GuideProgramme[] = [];
        for (let i = lo; i < list.length && list[i]!.start < to; i++) {
            if (list[i]!.stop > from) hits.push(list[i]!);
        }
        programmes[id] = hits;
    }
    return {
        channels: guide.channels,
        programmes,
        dataStart: Number.isFinite(guide.dataStart) ? guide.dataStart : null,
        dataEnd: Number.isFinite(guide.dataEnd) ? guide.dataEnd : null,
        count: guide.count,
    };
}
