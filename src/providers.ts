/**
 * Lookup of the lineups ("providers") Gracenote offers for a postal code.
 *
 * This is the same call tvlistings.gracenote.com makes when you pick a TV
 * provider. It returns the exact lineupId / headendId / device triple that the
 * grid API expects, which is not always what zap2xml would derive from a
 * lineup ID string (streaming lineups in particular).
 */
import { fetchInTime } from "./timelimit.js";

export interface Provider {
    type: string;
    device: string;
    lineupId: string;
    name: string;
    location: string;
    headendId: string;
    postalCode?: string;
    timezone?: string;
    isDefaultProvider?: string;
}

interface ProviderResponse {
    Providers?: Provider[];
}

export const defaultProvidersBaseUrl =
    "https://tvlistings.gracenote.com/gapzap_webapi/api/Providers/getPostalCodeProviders";

export interface ProviderLookupOptions {
    country: string;
    postalCode: string;
    userAgent?: string;
    baseUrl?: string;
    language?: string;
}

export function buildProvidersUrl(options: ProviderLookupOptions): string {
    const base = (options.baseUrl ?? defaultProvidersBaseUrl).replace(/\/+$/, "");
    const parts = [
        options.country.toUpperCase(),
        options.postalCode.replace(/\s+/g, "").toUpperCase(),
        "gapzap",
        (options.language ?? "en").toLowerCase(),
    ];

    return `${base}/${parts.map(encodeURIComponent).join("/")}`;
}

export async function fetchProviders(options: ProviderLookupOptions): Promise<Provider[]> {
    const url = buildProvidersUrl(options);
    const response = await fetchInTime(url, {
        headers: {
            "User-Agent": options.userAgent || "",
            Accept: "application/json",
            Referer: "https://tvlistings.gracenote.com/grid-affiliates.html?aid=gapzap",
            "X-Requested-With": "XMLHttpRequest",
        },
    });

    if (!response.ok) {
        const body = await response.text();
        throw new Error(
            `Provider lookup failed (${url}): ${response.status} ${response.statusText} - ${body.substring(0, 200)}`,
        );
    }

    const data = (await response.json()) as ProviderResponse | null;
    return (data?.Providers ?? []).map((provider) => ({
        ...provider,
        device: normalizeDevice(provider.device),
    }));
}

/** Gracenote returns "" or " " for providers that use the "-" device. */
export function normalizeDevice(device: string | null | undefined): string {
    const trimmed = (device ?? "").trim();
    return trimmed === "" ? "-" : trimmed;
}

/** `USA-NY67791-DEFAULT`, `USA-NY67791-X` and `USA-NY67791` all reduce to `USA-NY67791`. */
function lineupStem(lineupId: string): string {
    return lineupId.toUpperCase().replace(/-(DEFAULT|X|L|[A-Z])$/, "");
}

/**
 * Finds the provider that a configured lineup refers to. Tries, in order: the
 * exact lineupId, the lineupId ignoring its suffix, then the headendId.
 */
export function matchProvider(providers: Provider[], lineupId: string, headendId: string): Provider | undefined {
    const wantedId = lineupId.toUpperCase();
    const wantedStem = lineupStem(lineupId);
    const wantedHeadend = headendId.toUpperCase();

    return (
        providers.find((p) => p.lineupId?.toUpperCase() === wantedId) ??
        providers.find((p) => p.lineupId && lineupStem(p.lineupId) === wantedStem) ??
        providers.find((p) => p.headendId?.toUpperCase() === wantedHeadend)
    );
}

export function formatProviders(providers: Provider[]): string {
    if (providers.length === 0) {
        return "(no providers returned)";
    }

    const rows = providers.map((p) => [
        p.type ?? "",
        p.name ?? "",
        p.location ?? "",
        p.lineupId ?? "",
        p.headendId ?? "",
        p.device ?? "",
    ]);
    const header = ["TYPE", "NAME", "LOCATION", "LINEUP ID", "HEADEND ID", "DEVICE"];
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
    const line = (cells: string[]) =>
        cells
            .map((c, i) => c.padEnd(widths[i]!))
            .join("  ")
            .trimEnd();

    return [line(header), ...rows.map(line)].join("\n");
}
