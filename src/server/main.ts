/**
 * mGuide web admin (built on zap2xml): lineups, channel picking, schedule, and the XMLTV files
 * Dispatcharr (or any XMLTV client) downloads.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { artworkChoices } from "../artwork.js";
import { fetchProviders } from "../providers.js";
import { UserAgent } from "../useragents.js";
import { getChannels, isSelected, readChannelCache, selectionSet } from "./channels.js";
import {
    activeLineups,
    lineupHealth,
    lineupHours,
    lineupNextAt,
    listOutputFiles,
    loadStatus,
    mergedName,
    saveStatus,
    type RunStatus,
} from "./runner.js";
import {
    cleanLineup,
    cleanSettings,
    dayChoices,
    ensureDirs,
    loadSettings,
    outputDir,
    refreshChoices,
    saveSettings,
    sourceLabels,
    type Lineup,
    type Settings,
} from "./store.js";
import { adminPage, faviconSvg, guidePage } from "./ui.js";
import { compress } from "./compress.js";
import { buildGuide } from "./buildprocess.js";
import { guideWindow, loadGuide } from "./guidedata.js";
import { MGUIDE_VERSION, updateInfo } from "./version.js";
import { buildSuggestions, fillShellsFromM3u, loadM3uChannels, parseM3u, saveM3uChannels } from "./suggest.js";
import { exportSettings, importSettings, importShells } from "./backup.js";
import { deleteShell, saveXmltvFile, shellsFromXmltv } from "./xmlimport.js";
import { correctShells, correctTuner, type CorrectionAnswer } from "./corrections.js";
import {
    applyTuner,
    auditTuner,
    fetchTuner,
    loadTunerSnapshot,
    saveTunerSnapshot,
    type LineupRows,
    type LogoFinder,
    tunerCorrections,
    type TunerApply,
} from "./tuner.js";
import {
    findLogos,
    loadLogoIndex,
    logoCountries,
    logoNamePattern,
    logosDir,
    maxLogoBytes,
    saveLogo,
    suggestLogo,
} from "./logos.js";
import {
    changeSdLineup,
    findSdLineups,
    hashSdPassword,
    listSdLineups,
    SchedulesDirectError,
} from "../schedulesdirect.js";
import { deleteSdAccount, loadSdAccount, requireSdAccount, saveSdAccount } from "./sdaccount.js";
import { clearFastCache, decodeBody, fetchBytes } from "../fast.js";
import { fetchInTime } from "../timelimit.js";
import {
    loadShells,
    mergeShellEdits,
    renameLineupInShellsFile,
    saveShells,
    serializeShells,
    shellsFile,
} from "./shellstore.js";

const port = Number(process.env["PORT"] || 3322);
const adminUser = process.env["ADMIN_USER"] || "admin";
const adminPassword = process.env["ADMIN_PASSWORD"] || "";

// ---- log capture for the admin page ----
const logLines: string[] = [];
for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
        original(...args);
        const text = args
            .map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : String(a)))
            .join(" ");
        const stamp = new Date().toLocaleTimeString("en-US", { hour12: false });
        // Never echo tokens to the browser.
        logLines.push(
            `${stamp} ${level === "log" ? "" : level.toUpperCase() + " "}${text}`.replace(
                /(X-Plex-Token=)[^&\s]+/g,
                "$1***",
            ),
        );
        if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
    };
}

ensureDirs();
let settings: Settings = loadSettings();
let status: RunStatus = loadStatus();
/** An uploaded guide was replaced since the last build, which may still have the old copy in memory. */
let uploadReplaced = false;

/** The earliest time any active lineup is due (its own cadence or the global one). */
function nextRunAt(): Date {
    const active = activeLineups(settings);
    if (active.length === 0) {
        const last = status.lastStart ? Date.parse(status.lastStart) : 0;
        return new Date(last + settings.refreshHours * 3600_000);
    }
    return new Date(Math.min(...active.map((l) => lineupNextAt(l, settings, status.lineups?.[l.id]))));
}

async function startRun(force = false, cacheOnly = false, only?: string): Promise<boolean> {
    if (status.running) return false;
    status = { ...status, running: true, lastStart: new Date().toISOString() };
    console.log(only ? `Guide run started (refreshing ${findLineup(only)?.name ?? only} only)` : `Guide run started`);
    void (async () => {
        try {
            const job = { settings, states: status.lineups ?? {}, force, cacheOnly, only, forget: uploadReplaced };
            uploadReplaced = false;
            const result = await buildGuide(job);
            status = { ...status, ...result, running: false };
        } catch (error) {
            status = {
                ...status,
                running: false,
                lastEnd: new Date().toISOString(),
                lastOk: false,
                lastMessage: error instanceof Error ? error.message : String(error),
            };
        }
        console.log(`Guide run finished: ${status.lastMessage}`);
        saveStatus(status);
    })();
    return true;
}

// Scheduler: check every 30 seconds whether a run is due.
setInterval(() => {
    if (!status.running && Date.now() >= nextRunAt().getTime()) void startRun();
}, 30_000);
// First start (or stale guide): build shortly after boot.
setTimeout(() => {
    if (!status.running && Date.now() >= nextRunAt().getTime()) void startRun();
}, 5_000);

// ---- HTTP ----
const json = (data: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(data), { ...init, headers: { "Content-Type": "application/json", ...init.headers } });
const fail = (message: string, code = 400) => json({ error: message }, { status: code });

function authorized(req: Request): boolean {
    if (!adminPassword) return true;
    const header = req.headers.get("authorization") ?? "";
    if (!header.startsWith("Basic ")) return false;
    return atob(header.slice(6)) === `${adminUser}:${adminPassword}`;
}

function reachOf(id: string) {
    const result = status.results.find((r) => r.id === id);
    return {
        through: result?.through ?? null,
        typical: result?.typical ?? null,
        shortest: result?.shortest ?? null,
        padded: result?.padded ?? null,
        placeholders: result?.placeholders ?? 0,
    };
}

function publicState() {
    // With the channels shells use, as the builds download them.
    const active = new Map(activeLineups(settings).map((l) => [l.id, l]));
    return {
        version: MGUIDE_VERSION,
        update: updateInfo(),
        settings,
        choices: { refreshHours: refreshChoices, days: dayChoices, artwork: artworkChoices },
        sources: sourceLabels,
        // Without the shells' scores: they are large, this is asked for every 5 seconds, and /api/shells has them.
        status: { ...status, shells: undefined, nextRun: nextRunAt().toISOString() },
        files: listOutputFiles(),
        mergedName,
        lineups: settings.lineups.map((lineup) => {
            const cache = readChannelCache(lineup);
            const set = selectionSet(lineup);
            const state = status.lineups?.[lineup.id];
            return {
                id: lineup.id,
                refreshHours: lineupHours(lineup, settings),
                lastDownload: state?.fetchedAt ?? null,
                ...reachOf(lineup.id),
                lastError: state?.ok === false ? (state.error ?? "failed") : null,
                health: lineupHealth(state) ?? null,
                misses: state?.misses ?? 0,
                nextDownload: active.has(lineup.id)
                    ? new Date(lineupNextAt(active.get(lineup.id)!, settings, state)).toISOString()
                    : null,
                missing: status.results.find((r) => r.id === lineup.id)?.missing ?? [],
                channelsFetchedAt: cache?.fetchedAt ?? null,
                total: cache?.channels.length ?? null,
                ticked: cache ? cache.channels.filter((row) => isSelected(row, set)).length : lineup.selected.length,
            };
        }),
        log: logLines.slice(-200),
    };
}

function findLineup(id: string): Lineup | undefined {
    return settings.lineups.find((l) => l.id === id);
}

function persist(next: Settings) {
    settings = cleanSettings(next);
    saveSettings(settings);
}

/** Shells plus what the admin's shell editor needs: last run's scores and each lineup's ticked channels. */
function shellsState(extraWarnings: string[] = []) {
    const loaded = loadShells();
    return {
        file: shellsFile,
        shells: loaded.shells,
        warnings: [...loaded.warnings, ...extraWarnings],
        results: status.shells ?? [],
        lineups: settings.lineups.map((lineup) => {
            const set = selectionSet(lineup);
            const rows = readChannelCache(lineup)?.channels ?? [];
            return {
                id: lineup.id,
                name: lineup.name,
                source: lineup.source,
                enabled: lineup.enabled,
                // Ticked channels first; the others can be used too (they're downloaded just for the shell).
                channels: rows
                    .map((row) => ({
                        id: row.id,
                        name: row.name,
                        number: row.number,
                        gracenoteId: row.gracenoteId,
                        key: row.key,
                        ticked: isSelected(row, set),
                    }))
                    .sort((a, b) => Number(b.ticked) - Number(a.ticked)),
            };
        }),
    };
}

/** Enabled lineups' channel lists, for finding sources of shells the mTuner audit creates. */
function auditLineups(): LineupRows[] {
    return settings.lineups
        .filter((l) => l.enabled)
        .map((l) => ({ name: l.name, channels: readChannelCache(l)?.channels ?? [] }));
}

/** The user's countries, from their lineups, for ranking logos. */
function homeCountries(): string[] {
    const found = logoCountries(settings.lineups.map((l) => l.country));
    return found.length ? found : ["US"];
}

/** The audit's logo lookup. A failed download only leaves the lookup out; the audit itself still works. */
async function auditLogoFinder(wanted: boolean): Promise<{ find?: LogoFinder; error?: string }> {
    if (!wanted) return {};
    try {
        const index = await loadLogoIndex();
        const countries = homeCountries();
        return { find: (name) => suggestLogo(index, name, countries) };
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
    }
}

function tunerState(
    snapshot: NonNullable<ReturnType<typeof loadTunerSnapshot>>,
    logos: Awaited<ReturnType<typeof auditLogoFinder>>,
) {
    const rows = auditTuner(snapshot.channels, loadShells().shells, auditLineups(), logos.find);
    return {
        url: snapshot.url,
        fetchedAt: snapshot.fetchedAt,
        rows,
        logos: Boolean(logos.find),
        logoError: logos.error,
    };
}

async function body<T>(req: Request): Promise<T> {
    try {
        return (await req.json()) as T;
    } catch {
        return {} as T;
    }
}

/** Schedules Direct: signing in, and the lineups in the account. The page only ever gets the user name back. */
async function handleSchedulesDirect(req: Request, url: URL, what: string | undefined): Promise<Response> {
    const method = req.method;
    const accountState = async () => {
        const account = loadSdAccount();
        return json({
            username: account?.username ?? null,
            lineups: account ? await listSdLineups(account) : [],
        });
    };
    if (!what && method === "GET") return accountState();
    if (!what && method === "PUT") {
        const input = await body<{ username?: string; password?: string }>(req);
        const username = (input.username ?? "").trim();
        if (!username || !input.password) return fail("Enter your Schedules Direct user name and password.");
        const account = { username, passwordHash: hashSdPassword(input.password) };
        const lineups = await listSdLineups(account); // refuses a wrong password, so only a working one is saved
        saveSdAccount(account);
        console.log("Signed in to Schedules Direct");
        return json({ username, lineups });
    }
    if (!what && method === "DELETE") {
        deleteSdAccount();
        console.log("Signed out of Schedules Direct");
        return accountState();
    }
    if (what === "find" && method === "GET") {
        const q = url.searchParams;
        return json(await findSdLineups(requireSdAccount(), q.get("country") ?? "", q.get("postalCode") ?? ""));
    }
    if (what === "lineups" && (method === "PUT" || method === "DELETE")) {
        const { lineupId } = await body<{ lineupId?: string }>(req);
        if (!lineupId) return fail("Pick a lineup.");
        await changeSdLineup(requireSdAccount(), lineupId, method === "PUT" ? "add" : "remove");
        return accountState();
    }
    return fail("Not found", 404);
}

async function handleApi(req: Request, url: URL): Promise<Response> {
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // drop "api"
    const method = req.method;

    if (parts[0] === "state" && method === "GET") return json(publicState());

    if (parts[0] === "settings" && method === "PUT") {
        const input = await body<Partial<Settings>>(req);
        persist({
            ...settings,
            refreshHours: input.refreshHours ?? settings.refreshHours,
            days: input.days ?? settings.days,
            artwork: input.artwork ?? settings.artwork,
            tunerUrl: input.tunerUrl ?? settings.tunerUrl,
            mhub: input.mhub ?? settings.mhub,
        });
        return json(publicState());
    }

    // Corrections of shells from mHub, which goes before mGuide. They reach the guide with its next build.
    if (parts[0] === "corrections" && method === "POST") {
        const input = await body<{ from?: string; corrections?: unknown }>(req);
        let result;
        try {
            result = correctShells(loadShells().shells, input.corrections);
        } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
        }
        if (result.applied.length) {
            saveShells(result.shells);
            console.log(`Corrected ${new Set(result.applied.map((a) => a.key)).size} shell(s) from mHub`);
        }
        if (input.from === "mHub" && !settings.mhub) persist({ ...settings, mhub: true });
        return json({ applied: result.applied, refused: result.refused });
    }

    // mTuner audit: compare mTuner's channels with the shells, then copy fields / create shells the user ticked.
    if (parts[0] === "tuner" && parts[1] === "audit" && method === "GET") {
        let snapshot = loadTunerSnapshot();
        if (url.searchParams.get("refresh") === "1" || !snapshot) {
            try {
                snapshot = await fetchTuner(settings.tunerUrl ?? "");
            } catch (error) {
                return fail(error instanceof Error ? error.message : String(error), 502);
            }
            saveTunerSnapshot(snapshot);
        }
        return json(tunerState(snapshot, await auditLogoFinder(url.searchParams.get("logos") === "1")));
    }
    if (parts[0] === "tuner" && parts[1] === "apply" && method === "POST") {
        let snapshot = loadTunerSnapshot();
        if (!snapshot) return fail("Run the mTuner audit first.");
        const input = await body<TunerApply>(req);
        const logos = await auditLogoFinder(input.logos === true);
        const result = applyTuner(loadShells().shells, snapshot.channels, input, auditLineups(), logos.find);
        if (result.updated.length || result.created.length) saveShells(result.shells);
        console.log(
            `mTuner audit: updated ${result.updated.length} shell(s), created ${result.created.length}` +
                (result.skipped.length ? `, skipped ${result.skipped.join("; ")}` : ""),
        );
        const corrections = settings.mhub
            ? {}
            : tunerCorrections(snapshot.channels, result.shells, input.correct ?? []);
        let corrected: CorrectionAnswer = { applied: [], refused: [] };
        let tunerError: string | undefined;
        if (Object.keys(corrections).length) {
            try {
                corrected = await correctTuner(snapshot.url, corrections);
                snapshot = await fetchTuner(settings.tunerUrl || snapshot.url);
                saveTunerSnapshot(snapshot);
            } catch (error) {
                tunerError = error instanceof Error ? error.message : String(error);
            }
            console.log(`mTuner audit: corrected ${corrected.applied.length} detail(s) in mTuner`);
        }
        return json({
            applied: result,
            corrected,
            tunerError,
            ...tunerState(snapshot, logos),
            shellsData: shellsState(),
        });
    }

    // Logos for shells: search iptv-org's list by channel name, or save an uploaded picture in /data/logos.
    if (parts[0] === "logos" && method === "GET") {
        const name = (url.searchParams.get("name") ?? "").trim();
        if (!name) return fail("Enter a channel name to look for.");
        try {
            const index = await loadLogoIndex();
            return json({ logos: findLogos(index, name, homeCountries()), fetchedAt: index.fetchedAt });
        } catch (error) {
            return fail(error instanceof Error ? error.message : String(error), 502);
        }
    }
    if (parts[0] === "logos" && method === "POST") {
        if (Number(req.headers.get("content-length")) > maxLogoBytes)
            return fail("That logo is over 5 MB. Use a smaller picture.", 413);
        try {
            return json({ path: saveLogo(new Uint8Array(await req.arrayBuffer())) });
        } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
        }
    }

    // Export / import of settings (lineups and options) and XML shells. Imports are checked in full first;
    // the file they replace is kept as settings.previous.json / shells.previous.yml.
    if (parts[0] === "export" && method === "GET") {
        const day = new Date().toISOString().slice(0, 10);
        const download = (text: string, name: string, type: string) =>
            new Response(text, {
                headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${name}"` },
            });
        if (parts[1] === "settings")
            return download(
                JSON.stringify(exportSettings(settings, MGUIDE_VERSION), null, 2),
                `mguide-settings-${day}.json`,
                "application/json; charset=utf-8",
            );
        if (parts[1] === "shells")
            return download(
                existsSync(shellsFile) ? readFileSync(shellsFile, "utf-8") : serializeShells([]),
                `mguide-shells-${day}.yml`,
                "text/yaml; charset=utf-8",
            );
    }
    if (parts[0] === "import" && method === "POST") {
        const text = await req.text();
        if (!text.trim()) return fail("That file is empty.");
        if (parts[1] === "settings") {
            const result = importSettings(text);
            if (!result.ok) return fail(result.error);
            persist({ ...result.value });
            console.log(`Imported settings: ${result.summary}`);
            return json({ imported: result.summary, ...publicState() });
        }
        if (parts[1] === "shells") {
            const result = importShells(text);
            if (!result.ok) return fail(result.error);
            saveShells(result.value);
            console.log(`Imported shells: ${result.summary}`);
            return json({ imported: result.summary, ...shellsState() });
        }
    }

    if (parts[0] === "guide" && method === "GET") {
        const guide = loadGuide(url.searchParams.get("file") || `${mergedName}.xml`);
        if (!guide) return fail("That guide file does not exist yet. Build the guide first.", 404);
        const from = Number(url.searchParams.get("from")) || Date.now();
        const hours = Math.min(24, Math.max(1, Number(url.searchParams.get("hours")) || 6));
        return json(guideWindow(guide, from, from + hours * 3600_000));
    }

    if (parts[0] === "shells" && parts[1] === "suggest" && method === "GET") {
        const lineups = settings.lineups
            .filter((l) => l.enabled)
            .map((l) => ({ id: l.id, name: l.name, source: l.source, channels: readChannelCache(l)?.channels ?? [] }));
        const m3u = loadM3uChannels();
        return json({
            suggestions: buildSuggestions(lineups, m3u, loadShells().shells),
            m3uChannels: m3u.length,
            unloaded: lineups.filter((l) => l.channels.length === 0).map((l) => l.name),
        });
    }
    if (parts[0] === "shells" && parts[1] === "m3u" && method === "POST") {
        const input = await body<{ text?: string; url?: string }>(req);
        let text = input.text ?? "";
        if (!text && input.url) {
            try {
                const res = await fetchInTime(input.url);
                if (!res.ok) return fail(`Could not download the M3U: ${res.status} ${res.statusText}`, 502);
                text = await res.text();
            } catch (error) {
                return fail(
                    `Could not download the M3U: ${error instanceof Error ? error.message : String(error)}`,
                    502,
                );
            }
        }
        const m3u = parseM3u(text);
        if (!m3u.length) return fail("No channels with a Gracenote ID (tvc-guide-stationid) found in that M3U");
        saveM3uChannels(m3u);
        const shells = loadShells().shells;
        const filled = fillShellsFromM3u(shells, m3u);
        if (filled) saveShells(shells);
        console.log(
            `Imported ${m3u.length} M3U channel(s) with Gracenote IDs; filled number/logo on ${filled} shell(s)`,
        );
        return json({ imported: m3u.length, filled, ...shellsState() });
    }
    // Add an XMLTV guide as a lineup: an uploaded file (saved in /data/xmltv) or a URL. With shells=1 every
    // channel in it also becomes a shell (or a source of the shell that already covers it), fed by the new lineup.
    if (parts[0] === "lineups" && parts[1] === "xmltv" && method === "POST") {
        const q = url.searchParams;
        const makeShells = q.get("shells") === "1";
        const options = { active: q.get("active") !== "0", skipEmpty: q.get("skipEmpty") !== "0" };
        let xml: string;
        let where: string;
        let fileName = "";
        if ((req.headers.get("content-type") ?? "").includes("application/json")) {
            const input = await body<{ url?: string }>(req);
            const link = (input.url ?? "").trim();
            if (!/^https?:\/\//i.test(link)) return fail("Enter the XMLTV file's http(s) URL.");
            try {
                xml = decodeBody(await fetchBytes(link));
            } catch (error) {
                return fail(
                    `Could not download that XMLTV: ${error instanceof Error ? error.message : String(error)}`,
                    502,
                );
            }
            where = link;
        } else {
            xml = decodeBody(new Uint8Array(await req.arrayBuffer()));
            fileName = q.get("file") || "guide.xml";
            where = "";
        }
        if (!/<channel\b/.test(xml)) return fail("No <channel> entries found. Is that an XMLTV guide file?");
        if (!where) {
            where = saveXmltvFile(fileName, xml);
            clearFastCache(); // a re-upload under the same name must not serve the old copy
            uploadReplaced = true;
        }
        const fallbackName = fileName ? fileName.replace(/\.gz$/i, "").replace(/\.xml$/i, "") : "";
        const base = cleanLineup({ source: "xmltv", name: q.get("name") || fallbackName, url: where });
        // Shells point at lineups by name, so the new one gets a name no other lineup has.
        const taken = new Set(settings.lineups.map((l) => l.name.trim().toLowerCase()));
        let lineupName = base.name;
        for (let n = 2; taken.has(lineupName.trim().toLowerCase()); n++) lineupName = `${base.name} (${n})`;
        const lineup = { ...base, name: lineupName };
        persist({ ...settings, lineups: [...settings.lineups, lineup] });
        // Load its channel list now, so shell source pickers can list its channels straight away.
        await getChannels(lineup).catch((error: unknown) =>
            console.warn(`Channel list for ${lineup.name} failed: ${String(error)}`),
        );
        let shells: { created: number; linked: number; skipped: string[] } | undefined;
        if (makeShells) {
            const result = shellsFromXmltv(xml, { lineup: lineup.name }, loadShells().shells, options);
            if (result.created.length || result.linked.length) saveShells(result.shells);
            shells = { created: result.created.length, linked: result.linked.length, skipped: result.skipped };
        }
        console.log(
            `Added XMLTV lineup "${lineup.name}" from ${where}` +
                (shells
                    ? `: ${shells.created} new shell(s), ${shells.linked} added to existing shells, ` +
                      `${shells.skipped.length} skipped`
                    : ""),
        );
        return json({ lineup, shellsResult: shells, shellsData: shells ? shellsState() : undefined, ...publicState() });
    }
    if (parts[0] === "shells" && method === "DELETE") {
        const input = await body<{ id?: string; name?: string }>(req);
        const result = deleteShell(loadShells().shells, input);
        if (result.error) return fail(result.error);
        saveShells(result.shells);
        console.log(`Deleted shell ${result.removed!.name} (${result.removed!.id || "no ID yet"})`);
        return json(shellsState());
    }
    if (parts[0] === "shells" && method === "GET") return json(shellsState());
    if (parts[0] === "shells" && method === "PUT") {
        const input = await body<{ shells?: unknown[] }>(req);
        if (!Array.isArray(input.shells)) return fail("Send { shells: [...] }");
        const { shells, warnings, problems } = mergeShellEdits(loadShells().shells, input.shells);
        // Never save a partial list: a source the page sent that can't be read would silently disappear.
        if (problems.length) return fail(`Not saved: ${problems.join("; ")}`);
        saveShells(shells);
        console.log(`Saved ${shells.length} shell(s) to ${shellsFile}`);
        return json(shellsState(warnings));
    }

    if (parts[0] === "run" && method === "POST") {
        // ?cache=1 rebuilds from saved downloads without fetching anything.
        const cacheOnly = url.searchParams.get("cache") === "1";
        // ?lineup=<id> downloads just that lineup now and rebuilds the guide with the others' saved downloads.
        const only = url.searchParams.get("lineup") || undefined;
        if (only) {
            const lineup = findLineup(only);
            if (!lineup) return fail("No such lineup", 404);
            if (!activeLineups(settings).some((l) => l.id === only))
                return fail(`${lineup.name} isn't in the guide (switched off, or nothing ticked or used by a shell)`);
        }
        const started = await startRun(!cacheOnly, cacheOnly, only);
        return json({ started, ...publicState() });
    }

    if (parts[0] === "providers" && method === "GET") {
        const postalCode = (url.searchParams.get("postalCode") ?? "").trim();
        const country = (url.searchParams.get("country") ?? "USA").trim().toUpperCase();
        if (!postalCode) return fail("Enter a ZIP / postal code");
        try {
            return json(
                await fetchProviders({ country, postalCode, userAgent: process.env["USER_AGENT"] || UserAgent }),
            );
        } catch (error) {
            return fail(error instanceof Error ? error.message : String(error), 502);
        }
    }

    if (parts[0] === "schedulesdirect") {
        try {
            return await handleSchedulesDirect(req, url, parts[1]);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return fail(message, error instanceof SchedulesDirectError ? 502 : 400);
        }
    }

    // Every lineup's channels in one list (the "All channels" view).
    if (parts[0] === "channels" && method === "GET") {
        const refresh = url.searchParams.get("refresh") === "1";
        const rows: unknown[] = [];
        const errors: { lineup: string; error: string }[] = [];
        // All at once, so one slow source doesn't hold up the others.
        const lists = await Promise.allSettled(settings.lineups.map((lineup) => getChannels(lineup, refresh)));
        for (const [i, lineup] of settings.lineups.entries()) {
            const list = lists[i]!;
            if (list.status === "rejected") {
                const error: unknown = list.reason;
                errors.push({ lineup: lineup.name, error: error instanceof Error ? error.message : String(error) });
            }
            // A list that couldn't be reloaded is still there as it was saved.
            const cache = list.status === "fulfilled" ? list.value : readChannelCache(lineup);
            if (cache) {
                const set = selectionSet(lineup);
                for (const row of cache.channels) {
                    const { aliases, ...rest } = row;
                    rows.push({
                        ...rest,
                        lineupId: lineup.id,
                        lineupName: lineup.name,
                        source: sourceLabels[lineup.source],
                        enabled: lineup.enabled,
                        selected: isSelected(row, set),
                    });
                    void aliases;
                }
            }
        }
        return json({ channels: rows, errors });
    }

    // Save ticks for several lineups at once: { selections: { [lineupId]: [channel ids] } }.
    if (parts[0] === "selections" && method === "PUT") {
        const input = await body<{ selections?: Record<string, string[]> }>(req);
        const selections = input.selections ?? {};
        persist({
            ...settings,
            lineups: settings.lineups.map((l) =>
                Array.isArray(selections[l.id]) ? cleanLineup({ ...l, selected: selections[l.id] }) : l,
            ),
        });
        return json(publicState());
    }

    if (parts[0] === "lineups") {
        const id = parts[1];
        if (!id && method === "POST") {
            const lineup = cleanLineup({ ...(await body<Partial<Lineup>>(req)), id: undefined });
            if (lineup.source === "schedulesdirect" && !lineup.lineupId) return fail("Pick a Schedules Direct lineup.");
            persist({ ...settings, lineups: [...settings.lineups, lineup] });
            return json({ lineup, ...publicState() });
        }
        const lineup = id ? findLineup(id) : undefined;
        if (!lineup) return fail("Lineup not found", 404);

        if (!parts[2] && method === "PUT") {
            const input = await body<Partial<Lineup>>(req);
            const changed = cleanLineup({
                ...lineup,
                ...input,
                id: lineup.id,
                selected: input.selected ?? lineup.selected,
            });
            persist({ ...settings, lineups: settings.lineups.map((l) => (l.id === lineup.id ? changed : l)) });
            if (changed.name !== lineup.name) {
                const moved = renameLineupInShellsFile(lineup.name, changed.name);
                if (moved)
                    console.log(`Renamed lineup "${lineup.name}" to "${changed.name}" in ${moved} shell source(s)`);
            }
            return json(publicState());
        }
        if (!parts[2] && method === "DELETE") {
            persist({ ...settings, lineups: settings.lineups.filter((l) => l.id !== lineup.id) });
            return json(publicState());
        }
        if (parts[2] === "channels" && method === "GET") {
            try {
                const cache = await getChannels(lineup, url.searchParams.get("refresh") === "1");
                const set = selectionSet(lineup);
                return json({
                    fetchedAt: cache.fetchedAt,
                    channels: cache.channels.map(({ aliases: _aliases, ...row }) => ({
                        ...row,
                        selected: isSelected({ ...row, aliases: _aliases }, set),
                    })),
                });
            } catch (error) {
                console.error(`Channel list for ${lineup.name} failed:`, error);
                return fail(error instanceof Error ? error.message : String(error), 502);
            }
        }
    }

    return fail("Not found", 404);
}

const server = Bun.serve({
    port,
    idleTimeout: 255,
    async fetch(req) {
        const url = new URL(req.url);

        // Guide files are always open so Dispatcharr can fetch them without a password.
        if (url.pathname.startsWith("/xmltv/") || /^\/[\w.-]+\.xml(\.gz)?$/.test(url.pathname)) {
            const name = url.pathname.split("/").pop() ?? "";
            const path = join(outputDir, name);
            if (!/^[\w.-]+\.xml(\.gz)?$/.test(name) || !existsSync(path)) {
                return new Response("Not found (has a guide run finished yet?)", { status: 404 });
            }
            return new Response(Bun.file(path), {
                headers: {
                    "Content-Type": name.endsWith(".gz") ? "application/gzip" : "application/xml; charset=utf-8",
                    "Cache-Control": "no-cache",
                },
            });
        }

        // Uploaded logos are open too: guide.xml points TV apps at them.
        if (url.pathname.startsWith("/logos/")) {
            const name = url.pathname.slice("/logos/".length);
            const path = join(logosDir, name);
            if (!logoNamePattern.test(name) || !existsSync(path)) return new Response("Not found", { status: 404 });
            return new Response(Bun.file(path), {
                headers: { "Cache-Control": "max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
            });
        }

        if (url.pathname === "/healthz") return new Response("ok");
        if (url.pathname === "/favicon.svg") {
            return new Response(faviconSvg, {
                headers: { "Content-Type": "image/svg+xml", "Cache-Control": "max-age=86400" },
            });
        }

        if (!authorized(req)) {
            return new Response("Login required", {
                status: 401,
                headers: { "WWW-Authenticate": 'Basic realm="mGuide admin"' },
            });
        }

        if (url.pathname.startsWith("/api/")) {
            try {
                return await compress(req, await handleApi(req, url));
            } catch (error) {
                console.error("API error:", error);
                return fail(error instanceof Error ? error.message : String(error), 500);
            }
        }

        if (url.pathname === "/" || url.pathname === "/index.html") {
            return compress(req, new Response(adminPage, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
        }
        if (url.pathname === "/guide" || url.pathname === "/guide/") {
            return compress(req, new Response(guidePage, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
        }
        return new Response("Not found", { status: 404 });
    },
});

console.log(
    `mGuide v${MGUIDE_VERSION} admin listening on http://0.0.0.0:${server.port} (data in ${outputDir.replace(/\/output$/, "")})`,
);
console.log(`Guide URL: http://<server-ip>:${server.port}/xmltv/${mergedName}.xml.gz`);
