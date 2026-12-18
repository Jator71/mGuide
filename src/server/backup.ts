/**
 * Export and import of the admin's two config files: settings (lineups and options, settings.json) and
 * XML shells (shells.yml). Imports are checked in full before anything is saved; saving keeps the previous
 * file as *.previous.*, so an import can be undone.
 */
import { parseDocument } from "yaml";
import type { Shell } from "../shells.js";
import { parseShells, validShellId } from "./shellstore.js";
import { cleanSettings, type Settings } from "./store.js";

export interface SettingsExport {
    mguide: string;
    kind: "settings";
    exportedAt: string;
    settings: Settings;
}

export function exportSettings(settings: Settings, version: string, now = new Date()): SettingsExport {
    return { mguide: version, kind: "settings", exportedAt: now.toISOString(), settings };
}

export type ImportResult<T> = { ok: true; value: T; summary: string } | { ok: false; error: string };

/** Reads an exported settings file, or a plain settings.json. */
export function importSettings(text: string): ImportResult<Settings> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return { ok: false, error: "That file isn't valid JSON. Pick a settings file exported from mGuide." };
    }
    if (!data || typeof data !== "object") return { ok: false, error: "That file has no settings in it." };
    const record = data as Record<string, unknown>;
    if (record["kind"] && record["kind"] !== "settings")
        return { ok: false, error: `That is a ${String(record["kind"])} export, not a settings export.` };
    const raw = (record["kind"] === "settings" ? record["settings"] : record) as Partial<Settings> | undefined;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.lineups))
        return { ok: false, error: "That file has no lineups list, so it isn't an mGuide settings file." };
    const bad = raw.lineups.findIndex((l) => !l || typeof l !== "object");
    if (bad >= 0) return { ok: false, error: `Lineup ${bad + 1} in that file is empty or broken.` };
    const settings = cleanSettings(raw);
    const ids = settings.lineups.map((l) => l.id);
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) return { ok: false, error: `Two lineups in that file share the ID ${dup}.` };
    const names = settings.lineups.map((l) => l.name.toLowerCase());
    const dupName = settings.lineups.find((l, i) => names.indexOf(l.name.toLowerCase()) !== i);
    if (dupName) return { ok: false, error: `Two lineups in that file are both named "${dupName.name}".` };
    return { ok: true, value: settings, summary: `${settings.lineups.length} lineup(s)` };
}

/** Reads an exported shells.yml. Refuses the whole file if any shell or source would be dropped. */
export function importShells(text: string): ImportResult<Shell[]> {
    const errors = parseDocument(text).errors;
    if (errors.length) return { ok: false, error: `That file isn't valid YAML: ${errors[0]?.message ?? ""}` };
    let loaded;
    try {
        loaded = parseShells(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `That file isn't valid YAML: ${message}` };
    }
    if (loaded.warnings.length) return { ok: false, error: `Not imported: ${loaded.warnings.join("; ")}` };
    if (!loaded.shells.length && !/^\s*shells\s*:/m.test(text))
        return { ok: false, error: "That file has no shells list, so it isn't an mGuide shells file." };
    const ids = new Set<string>();
    for (const shell of loaded.shells) {
        if (!shell.id) continue;
        if (!validShellId(shell.id)) return { ok: false, error: `${shell.name}: "${shell.id}" isn't a valid ID.` };
        if (ids.has(shell.id)) return { ok: false, error: `Two shells in that file share the ID ${shell.id}.` };
        ids.add(shell.id);
    }
    return { ok: true, value: loaded.shells, summary: `${loaded.shells.length} shell(s)` };
}
