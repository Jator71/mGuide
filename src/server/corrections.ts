/**
 * Corrections of channel details, going both ways: what mHub sends for the XML shells, and what mGuide sends to mTuner
 * when there is no mHub. Both use the same form: { corrections: { "<id>": { name, channelNumber, ... } } }, answered
 * with what was set and what was refused. A correction only sets values, it never empties one.
 */
import type { Shell } from "../shells.js";

/** Details by the names mTuner, mGuide and mHub all use between them. */
export interface Correction {
    name?: unknown;
    channelNumber?: unknown;
    logoUrl?: unknown;
    /** Gracenote station ID: digits only. */
    stationId?: unknown;
    /** The channel's ID in the guide (tvg-id). For mTuner only: a shell's own ID never changes. */
    guideId?: unknown;
}

export interface CorrectionResult {
    /** Which channel: a shell ID here, a channel key in mTuner. */
    key: string;
    field: string;
    error?: string;
}

export interface CorrectionAnswer {
    applied: CorrectionResult[];
    refused: CorrectionResult[];
}

const isWebAddress = (text: string) => /^https?:$/.test(URL.parse(text)?.protocol ?? "");

/** Which shell setting each detail is, and what it may hold. */
const shellFields = {
    name: { setting: "name", ok: (v: string) => v.length <= 200, rule: "A name can have 200 characters at most." },
    channelNumber: {
        setting: "number",
        ok: (v: string) => /^\d{1,5}([.-]\d{1,4})?$/.test(v),
        rule: "That isn't a channel number.",
    },
    logoUrl: { setting: "icon", ok: isWebAddress, rule: "A logo must be a complete web address." },
    stationId: {
        setting: "gracenote",
        ok: (v: string) => /^\d{3,}$/.test(v),
        rule: "A Gracenote station ID is digits only.",
    },
} as const;

/** Sets the details of shells, by shell ID. Locked shells are left alone. */
export function correctShells(existing: Shell[], corrections: unknown): CorrectionAnswer & { shells: Shell[] } {
    const shells = existing.map((s) => ({ ...s }));
    const byId = new Map(shells.filter((s) => s.id).map((s) => [s.id, s]));
    const applied: CorrectionResult[] = [];
    const refused: CorrectionResult[] = [];
    const isMap = corrections !== null && typeof corrections === "object" && !Array.isArray(corrections);
    if (!isMap) throw new Error("Send { corrections: { <shell ID>: { ... } } }");
    for (const [key, details] of Object.entries(corrections as Record<string, Record<string, unknown> | null>)) {
        const shell = byId.get(key);
        if (!shell || shell.locked) {
            refused.push({ key, field: "key", error: shell ? "This shell is locked." : "mGuide has no such shell." });
            continue;
        }
        for (const [field, { setting, ok, rule }] of Object.entries(shellFields)) {
            const raw = details?.[field];
            if (raw === undefined || raw === null) continue;
            const value = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
            // eslint-disable-next-line no-control-regex
            const bad = !value || /[\u0000-\u001f]/.test(value) || !ok(value);
            if (bad) {
                refused.push({ key, field, error: value ? rule : "A correction needs a value." });
                continue;
            }
            shell[setting] = value;
            applied.push({ key, field });
        }
    }
    return { shells, applied, refused };
}

/** Sends corrections to mTuner. Throws with a readable message when mTuner can't be reached or is too old. */
export async function correctTuner(
    address: string,
    corrections: Record<string, Correction>,
): Promise<CorrectionAnswer> {
    const url = new URL("/config/channels/corrections", address);
    let res: Response;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ corrections }),
            signal: AbortSignal.timeout(30_000),
        });
    } catch (error) {
        throw new Error(`Could not reach mTuner: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.status === 404) throw new Error("This mTuner can't be corrected yet. Update it to 0.3.16 or later.");
    const answer = (await res.json().catch(() => ({}))) as Partial<CorrectionAnswer> & { error?: string };
    if (!res.ok || !answer.applied) throw new Error(answer.error || `mTuner answered ${res.status}`);
    return { applied: answer.applied, refused: answer.refused ?? [] };
}
