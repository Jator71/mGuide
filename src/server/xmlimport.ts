/**
 * Creating XML shells from an outside XMLTV guide: every channel in the file becomes a shell (or is added as a
 * source to the shell that already covers it), with name, number, logo and ID filled in from the file.
 */
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Shell, ShellSource } from "../shells.js";
import { parseGuide } from "../xmltvparse.js";
import { dataDir, writeAtomic } from "./store.js";
import { validShellId } from "./shellstore.js";
import { nameKey } from "./suggest.js";

export const xmltvDir = () => join(dataDir, "xmltv");

export interface XmltvShellOptions {
    /** New shells go in the guide (true) or are saved switched off (false). */
    active: boolean;
    /** Leave out channels that have no programmes in the file. */
    skipEmpty: boolean;
}

export interface XmltvShellResult {
    shells: Shell[];
    channels: number;
    created: string[];
    linked: string[];
    skipped: string[];
}

/** "My EPG (1).xml.gz" -> "my_epg_1.xml", a safe file name inside /data/xmltv. */
export function safeXmlName(name: string): string {
    const stem =
        basename(name || "guide")
            .replace(/\.gz$/i, "")
            .replace(/\.xml$/i, "")
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, "_")
            .replace(/^[._-]+|[._-]+$/g, "")
            .slice(0, 60) || "guide";
    return `${stem}.xml`;
}

/** Saves an uploaded XMLTV file to /data/xmltv and returns its path (re-uploading the same name updates it). */
export function saveXmltvFile(name: string, xml: string): string {
    mkdirSync(xmltvDir(), { recursive: true });
    const path = join(xmltvDir(), safeXmlName(name));
    writeAtomic(path, xml);
    return path;
}

const sameSource = (a: ShellSource, b: ShellSource) =>
    (a.url ?? "") === (b.url ?? "") &&
    (a.file ?? "") === (b.file ?? "") &&
    (a.lineup ?? "").trim().toLowerCase() === (b.lineup ?? "").trim().toLowerCase() &&
    a.channel.toLowerCase() === b.channel.toLowerCase();

/**
 * Adds the XMLTV file's channels to `existing`. `where` is what each new source points at: the file or URL itself,
 * or (when the guide was added as a lineup) that lineup's channel. A channel joins the shell with the same ID, else the same name
 * (ignoring HD/SD and punctuation), as one more source; locked shells are left alone. Every other channel gets
 * a new shell named, numbered and with the logo from the file. Its ID is the file's channel ID when that is a
 * valid, unused shell ID, so players that already map that ID keep working; otherwise it is set on the next build.
 */
export function shellsFromXmltv(
    xml: string,
    where: { file: string } | { url: string } | { lineup: string },
    existing: Shell[],
    options: XmltvShellOptions,
): XmltvShellResult {
    const guide = parseGuide(xml);
    const shells = existing.map((s) => ({ ...s, sources: [...s.sources] }));
    const byId = new Map(shells.filter((s) => s.id).map((s) => [s.id.toLowerCase(), s]));
    const byName = new Map<string, Shell>();
    for (const s of shells) if (!byName.has(nameKey(s.name))) byName.set(nameKey(s.name), s);
    const taken = new Set(shells.map((s) => s.id.toLowerCase()).filter(Boolean));
    const result: XmltvShellResult = { shells, channels: guide.channels.length, created: [], linked: [], skipped: [] };

    for (const channel of guide.channels) {
        const name = channel.name.trim() || channel.sub.trim() || channel.id;
        if (!channel.id || !name) continue;
        if (options.skipEmpty && !(guide.programmes.get(channel.id)?.length ?? 0)) {
            result.skipped.push(`${name} (no programmes)`);
            continue;
        }
        const source: ShellSource = { ...where, channel: channel.id };
        const match = byId.get(channel.id.toLowerCase()) ?? (nameKey(name) ? byName.get(nameKey(name)) : undefined);
        if (match) {
            if (match.sources.some((s) => sameSource(s, source))) {
                result.skipped.push(`${name} (already a source of ${match.name})`);
            } else if (match.locked) {
                result.skipped.push(`${name} (${match.name} is locked)`);
            } else {
                match.sources.push(source);
                if (!match.number && channel.number) match.number = channel.number;
                if (!match.icon && channel.icon) match.icon = channel.icon;
                result.linked.push(match.name);
            }
            continue;
        }
        const id = validShellId(channel.id) && !taken.has(channel.id.toLowerCase()) ? channel.id : "";
        const shell: Shell = {
            id,
            name,
            mode: "whole",
            locked: false,
            ...(options.active ? {} : { active: false }),
            ...(channel.number ? { number: channel.number } : {}),
            ...(channel.icon ? { icon: channel.icon } : {}),
            sources: [source],
        };
        if (id) {
            taken.add(id.toLowerCase());
            byId.set(id.toLowerCase(), shell);
        }
        if (nameKey(name) && !byName.has(nameKey(name))) byName.set(nameKey(name), shell);
        shells.push(shell);
        result.created.push(name);
    }
    return result;
}

/** Takes one shell out of the list: by ID, or by name for a shell that has no ID yet. */
export function deleteShell(
    shells: Shell[],
    target: { id?: string; name?: string },
): { shells: Shell[]; removed?: Shell; error?: string } {
    const id = (target.id ?? "").trim();
    const name = (target.name ?? "").trim().toLowerCase();
    const index = id
        ? shells.findIndex((s) => s.id === id)
        : shells.findIndex((s) => !s.id && s.name.trim().toLowerCase() === name);
    if (index < 0) return { shells, error: "That shell isn't saved (it may already be deleted)." };
    const removed = shells[index]!;
    if (removed.locked) return { shells, error: `${removed.name} is locked. Unlock it first.` };
    return { shells: shells.filter((_, i) => i !== index), removed };
}
