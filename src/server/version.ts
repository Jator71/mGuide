/** mGuide release version. Bump this for every release; the admin page shows it and compares it with GitHub. */
export const MGUIDE_VERSION = "0.2.0";

export const repoUrl = "https://github.com/Jator71/mGuide";
const repoPath = "Jator71/mGuide";

/** Compare two dotted versions ("v0.1.3", "0.1.10"). Returns >0 when a is newer than b. */
export function compareVersions(a: string, b: string): number {
    const parts = (v: string) =>
        v
            .trim()
            .replace(/^v/i, "")
            .split(/[.-]/)
            .slice(0, 3)
            .map((n) => Number.parseInt(n, 10) || 0);
    const pa = parts(a);
    const pb = parts(b);
    for (let i = 0; i < 3; i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d !== 0) return d;
    }
    return 0;
}

/** Pull MGUIDE_VERSION out of a copy of this file. */
export function versionFromSource(text: string): string | undefined {
    return /(?:MGUIDE|MXML)_VERSION\s*=\s*["']v?(\d+\.\d+\.\d+)["']/.exec(text)?.[1];
}

export interface UpdateInfo {
    current: string;
    latest?: string;
    available: boolean;
    url: string;
    checkedAt?: string;
    error?: string;
}

const checkEveryMs = 6 * 3600_000;
let info: UpdateInfo = { current: MGUIDE_VERSION, available: false, url: repoUrl };
let lastCheck = 0;
let inFlight: Promise<void> | undefined;

async function fetchText(url: string): Promise<string | undefined> {
    const res = await fetch(url, {
        headers: { "User-Agent": `mGuide/${MGUIDE_VERSION}`, Accept: "application/vnd.github+json, text/plain" },
        signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? res.text() : undefined;
}

/**
 * Look for a newer mGuide on GitHub: the latest release tag, and MGUIDE_VERSION in src/server/version.ts on the
 * default branch (or UPDATE_CHECK_URL). Takes whichever is newest. UPDATE_CHECK=false turns it off.
 */
async function check(): Promise<void> {
    const found: { version: string; url: string }[] = [];
    const errors: string[] = [];
    const custom = process.env["UPDATE_CHECK_URL"];
    const sources = custom
        ? [{ kind: "file", url: custom }]
        : [
              { kind: "release", url: `https://api.github.com/repos/${repoPath}/releases/latest` },
              { kind: "file", url: `https://raw.githubusercontent.com/${repoPath}/main/src/server/version.ts` },
          ];
    await Promise.all(
        sources.map(async ({ kind, url }) => {
            try {
                const text = await fetchText(url);
                if (!text) return;
                if (kind === "release") {
                    const release = JSON.parse(text) as { tag_name?: string; html_url?: string };
                    const version = /(\d+\.\d+\.\d+)/.exec(release.tag_name ?? "")?.[1];
                    if (version) found.push({ version, url: release.html_url ?? repoUrl });
                } else {
                    const version = versionFromSource(text);
                    if (version) found.push({ version, url: repoUrl });
                }
            } catch (error) {
                errors.push(error instanceof Error ? error.message : String(error));
            }
        }),
    );
    const newest = found.sort((a, b) => compareVersions(b.version, a.version))[0];
    info = {
        current: MGUIDE_VERSION,
        latest: newest?.version,
        available: newest ? compareVersions(newest.version, MGUIDE_VERSION) > 0 : false,
        url: newest?.url ?? repoUrl,
        checkedAt: new Date().toISOString(),
        error: newest ? undefined : errors[0],
    };
    if (info.available) console.log(`mGuide v${info.latest} is available on GitHub (running v${MGUIDE_VERSION}).`);
}

/** Current update info; starts a background check when the last one is stale. Never blocks. */
export function updateInfo(now = Date.now()): UpdateInfo {
    const enabled = !/^(false|0|no|off)$/i.test(process.env["UPDATE_CHECK"] ?? "");
    if (enabled && !inFlight && now - lastCheck > checkEveryMs) {
        lastCheck = now;
        inFlight = check()
            .catch(() => undefined)
            .finally(() => (inFlight = undefined));
    }
    return info;
}
