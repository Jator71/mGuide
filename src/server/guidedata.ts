/**
 * Server-side reading of generated XMLTV files for the /guide page, so the
 * browser only receives the channels and programmes of the visible window.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { outputDir } from "./store.js";

export interface GuideChannel {
    id: string;
    name: string;
    sub: string;
    number: string;
    icon: string;
}

export interface GuideProgramme {
    start: number;
    stop: number;
    title: string;
    subTitle: string;
    desc: string;
    episode: string;
    categories: string[];
    icon: string;
    rating: string;
    isNew: boolean;
    isLive: boolean;
}

export interface ParsedGuide {
    channels: GuideChannel[];
    programmes: Map<string, GuideProgramme[]>;
    dataStart: number;
    dataEnd: number;
    count: number;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescapeXml(text: string): string {
    if (!text.includes("&")) return text;
    return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
        if (e[0] === "#") {
            const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return entities[e.toLowerCase()] ?? m;
    });
}

/** XMLTV time such as "20261214023000 +0000" to epoch ms. */
export function parseXmltvTime(value: string): number {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(value);
    if (!m) return NaN;
    const utc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0));
    const tz = m[7] ? (m[7][0] === "-" ? -1 : 1) * (+m[7].slice(1, 3) * 60 + +m[7].slice(3)) : 0;
    return utc - tz * 60_000;
}

const regexCache = new Map<string, RegExp>();
const re = (source: string, flags = "") => {
    const key = `${flags}/${source}`;
    let r = regexCache.get(key);
    if (!r) regexCache.set(key, (r = new RegExp(source, flags)));
    r.lastIndex = 0;
    return r;
};
const attr = (tag: string, name: string) => {
    const m = re(`\\b${name}="([^"]*)"`).exec(tag);
    return m ? unescapeXml(m[1]!) : "";
};
const first = (body: string, tag: string) => {
    if (!body.includes(`<${tag}`)) return "";
    const m = re(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(body);
    return m ? unescapeXml(m[1]!.trim()) : "";
};
const all = (body: string, tag: string) =>
    body.includes(`<${tag}`)
        ? [...body.matchAll(re(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => unescapeXml(m[1]!.trim()))
        : [];

export function parseGuide(xml: string): ParsedGuide {
    const channels: GuideChannel[] = [];
    for (const m of xml.matchAll(/<channel\b([^>]*)>([\s\S]*?)<\/channel>/g)) {
        const body = m[2]!;
        const names = all(body, "display-name");
        const number = names.find((n) => /^\d+(\.\d+)?$/.test(n)) ?? "";
        const key = names[0] ?? attr(m[1]!, "id");
        const full = names.find((n) => n !== key && n !== number && !(number && n.startsWith(`${number} `))) ?? "";
        const icon = /<icon\b[^>]*\bsrc="([^"]*)"/.exec(body);
        channels.push({
            id: attr(m[1]!, "id"),
            name: full || key,
            sub: full && full !== key ? key : "",
            number,
            icon: icon ? unescapeXml(icon[1]!) : "",
        });
    }

    const programmes = new Map<string, GuideProgramme[]>(channels.map((c) => [c.id, []]));
    let dataStart = Infinity;
    let dataEnd = -Infinity;
    let count = 0;
    for (const m of xml.matchAll(/<programme\b([^>]*)>([\s\S]*?)<\/programme>/g)) {
        const head = m[1]!;
        const body = m[2]!;
        const list = programmes.get(attr(head, "channel"));
        const start = parseXmltvTime(attr(head, "start"));
        const stop = parseXmltvTime(attr(head, "stop"));
        if (!list || !(stop > start)) continue;
        const episode = /<episode-num\b[^>]*system="onscreen"[^>]*>([\s\S]*?)<\/episode-num>/.exec(body);
        const icon = /<icon\b[^>]*\bsrc="([^"]*)"/.exec(body);
        list.push({
            start,
            stop,
            title: first(body, "title"),
            subTitle: first(body, "sub-title"),
            desc: first(body, "desc"),
            episode: episode ? unescapeXml(episode[1]!.trim()) : "",
            categories: all(body, "category"),
            icon: icon ? unescapeXml(icon[1]!) : "",
            rating: first(body, "value"),
            isNew: /<new\s*\/>/.test(body),
            isLive: /<live\s*\/>/.test(body),
        });
        dataStart = Math.min(dataStart, start);
        dataEnd = Math.max(dataEnd, stop);
        count++;
    }
    for (const list of programmes.values()) list.sort((a, b) => a.start - b.start);
    return { channels, programmes, dataStart, dataEnd, count };
}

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
