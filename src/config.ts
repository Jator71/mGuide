import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as v from "valibot";
import { parse } from "yaml";
import { UserAgent } from "./useragents.js";
import { artworkChoices, isArtwork, type Artwork } from "./artwork.js";
import type { DedupeMode } from "./merge.js";

export const validCountries = [
    "ABW",
    "AIA",
    "ARG",
    "ATG",
    "BHS",
    "BLZ",
    "BRA",
    "BRB",
    "BMU",
    "CAN",
    "COL",
    "CRI",
    "CUW",
    "CYM",
    "DMA",
    "DOM",
    "ECU",
    "GRD",
    "GTM",
    "GUY",
    "HND",
    "JAM",
    "KNA",
    "LCA",
    "MAF",
    "MEX",
    "PAN",
    "PER",
    "TCA",
    "TTO",
    "URY",
    "USA",
    "VCT",
    "VEN",
    "VGB",
] as const;

const defaultBaseUrl = "https://tvlistings.gracenote.com/api/grid";
const listingSpecificCliOptions = [
    "source",
    "url",
    "lineupId",
    "headendId",
    "device",
    "channels",
    "country",
    "postalCode",
    "outputFile",
] as const;
const listingSpecificEnvVars = [
    "SOURCE",
    "XMLTV_URL",
    "LINEUP_ID",
    "HEADEND_ID",
    "DEVICE",
    "CHANNELS",
    "COUNTRY",
    "POSTAL_CODE",
    "OUTPUT_FILE",
] as const;

export const listingSources = [
    "gracenote",
    "schedulesdirect",
    "plex",
    "pluto",
    "stirr",
    "lg",
    "tcl",
    "xumo",
    "samsung",
    "localnow",
    "rakuten",
    "xmltv",
] as const;
export type ListingSource = (typeof listingSources)[number];

/** Gracenote's own default `pref` value, used when none is configured. */
export const defaultPref = "16,128";

export interface XmltvOptions {
    appendAsterisk: boolean;
    mediaportal: boolean;
    nextpvr: boolean;
    stationid: boolean;
    sortname: boolean;
    /** Channel IDs listed before all others, in this order (mGuide shells). */
    firstChannels?: string[];
}

export interface ListingConfig extends XmltvOptions {
    name?: string;
    /** Where guide data comes from: Gracenote (default), Schedules Direct, Plex, Pluto TV, ... */
    source: ListingSource;
    /**
     * Keep only these channels (call sign, channel number, channel ID or
     * name, case-insensitive). Empty keeps every channel.
     */
    channels: string[];
    /** Plex token for source "plex" (optional; an anonymous token is used otherwise). */
    plexToken?: string;
    /** XMLTV file URL for source "xmltv". */
    url?: string;
    /** Programme artwork shape: auto (source default), portrait (posters) or landscape (banners). */
    artwork: Artwork;
    baseUrl: string;
    lineupId: string;
    headendId: string;
    /** Device code sent to Gracenote ("X" or "-"). */
    device: string;
    timespan: string;
    country: string;
    postalCode: string;
    pref: string;
    timezone: string;
    userAgent: string;
    outputFile: string;
}

export interface MergeConfig {
    enabled: boolean;
    outputFile: string;
    /** Whether each listing's own XML file is written alongside the merged one. */
    keepIndividual: boolean;
    /** Which record wins for duplicate channel/start pairs. */
    dedupe: DedupeMode;
}

export interface RuntimeConfig {
    configFile?: string;
    listings: ListingConfig[];
    merge: MergeConfig;
}

type ListingConfigInput = Partial<Omit<ListingConfig, "headendId" | "device" | "source" | "channels" | "artwork">> & {
    artwork?: string;
    headendId?: string;
    device?: string;
    source?: string;
    channels?: string | string[];
};
/** Raw merge input: `dedupe` is still an arbitrary string until validated. */
type MergeConfigInput = Partial<Omit<MergeConfig, "dedupe">> & { dedupe?: string };

interface ListingsFileConfig {
    defaults?: ListingConfigInput;
    listings: ListingConfigInput[];
    merge?: MergeConfigInput;
}

const StringLikeSchema = v.pipe(
    v.union([v.string(), v.number()]),
    v.transform((value) => value.toString()),
);

const BooleanStringSchema = v.pipe(
    v.string(),
    v.transform((value) => value.trim().toLowerCase()),
    v.check((value) => value === "true" || value === "false", "Invalid boolean value"),
    v.transform((value) => value === "true"),
);

const OptionalStringInputSchema = v.optional(StringLikeSchema);

const OptionalBooleanInputSchema = v.pipe(
    v.optional(v.union([v.boolean(), v.literal(""), BooleanStringSchema])),
    v.transform((value) => (value === "" ? undefined : value)),
);

function stringConfigField(defaultValue: string) {
    return v.pipe(
        v.optional(StringLikeSchema, defaultValue),
        v.transform((value) => (value === "" ? defaultValue : value)),
    );
}

function optionalStringConfigField() {
    return v.pipe(
        v.optional(StringLikeSchema),
        v.transform((value) => (value === "" ? undefined : value)),
    );
}

function booleanConfigField(defaultValue: boolean) {
    return v.pipe(
        v.optional(v.union([v.boolean(), v.literal(""), BooleanStringSchema]), defaultValue),
        v.transform((value) => (value === "" ? defaultValue : value)),
    );
}

/** A comma-separated string, or a YAML list of strings/numbers. */
const ChannelListInputSchema = v.optional(v.union([StringLikeSchema, v.array(StringLikeSchema)]));

export function parseChannelList(value: string | string[] | undefined): string[] {
    const items = value === undefined ? [] : Array.isArray(value) ? value : value.split(",");
    return items.map((item) => item.trim()).filter((item) => item !== "");
}

const ListingInputSchema = v.strictObject({
    name: OptionalStringInputSchema,
    source: OptionalStringInputSchema,
    channels: ChannelListInputSchema,
    plexToken: OptionalStringInputSchema,
    url: OptionalStringInputSchema,
    artwork: OptionalStringInputSchema,
    baseUrl: OptionalStringInputSchema,
    lineupId: OptionalStringInputSchema,
    headendId: OptionalStringInputSchema,
    device: OptionalStringInputSchema,
    timespan: OptionalStringInputSchema,
    country: OptionalStringInputSchema,
    postalCode: OptionalStringInputSchema,
    pref: OptionalStringInputSchema,
    timezone: OptionalStringInputSchema,
    userAgent: OptionalStringInputSchema,
    outputFile: OptionalStringInputSchema,
    appendAsterisk: OptionalBooleanInputSchema,
    mediaportal: OptionalBooleanInputSchema,
    nextpvr: OptionalBooleanInputSchema,
    stationid: OptionalBooleanInputSchema,
    sortname: OptionalBooleanInputSchema,
});

const DedupeModeSchema = v.pipe(
    v.optional(StringLikeSchema, "first"),
    v.transform((value) => (value === "" ? "first" : value.trim().toLowerCase())),
    v.check((value) => value === "first" || value === "last", 'Invalid dedupe mode (expected "first" or "last")'),
    v.transform((value) => value as DedupeMode),
);

const MergeInputSchema = v.strictObject({
    enabled: OptionalBooleanInputSchema,
    outputFile: OptionalStringInputSchema,
    keepIndividual: OptionalBooleanInputSchema,
    dedupe: OptionalStringInputSchema,
});

const MergeConfigSchema = v.strictObject({
    enabled: booleanConfigField(false),
    outputFile: stringConfigField("merged.xml"),
    keepIndividual: booleanConfigField(true),
    dedupe: DedupeModeSchema,
});

const ListingConfigSchema = v.pipe(
    v.strictObject({
        name: optionalStringConfigField(),
        source: v.pipe(
            stringConfigField("gracenote"),
            v.transform((value) => value.trim().toLowerCase()),
            v.check(
                (value) => listingSources.includes(value as ListingSource),
                `Invalid source (expected ${listingSources.join(" or ")})`,
            ),
            v.transform((value) => value as ListingSource),
        ),
        channels: v.pipe(
            ChannelListInputSchema,
            v.transform((value): string[] => parseChannelList(value)),
        ),
        plexToken: optionalStringConfigField(),
        url: optionalStringConfigField(),
        artwork: v.pipe(
            stringConfigField("auto"),
            v.transform((value) => value.toLowerCase()),
            v.check((value: string) => isArtwork(value), `artwork must be one of: ${artworkChoices.join(", ")}`),
            v.transform((value) => value as Artwork),
        ),
        baseUrl: stringConfigField(defaultBaseUrl),
        lineupId: v.optional(StringLikeSchema),
        headendId: optionalStringConfigField(),
        device: optionalStringConfigField(),
        timespan: stringConfigField("72"),
        country: v.pipe(
            stringConfigField("USA"),
            v.check(
                (country) => validCountries.includes(country as (typeof validCountries)[number]),
                "Invalid country code",
            ),
        ),
        postalCode: stringConfigField("-"),
        pref: stringConfigField(""),
        timezone: stringConfigField("America/New_York"),
        userAgent: stringConfigField(UserAgent),
        outputFile: stringConfigField("xmltv.xml"),
        appendAsterisk: booleanConfigField(false),
        mediaportal: booleanConfigField(false),
        nextpvr: booleanConfigField(false),
        stationid: booleanConfigField(false),
        sortname: booleanConfigField(false),
    }),
    v.transform((input): ListingConfig => {
        const givenId = input.lineupId || `${input.country}-lineupId-DEFAULT`;
        // Schedules Direct's antenna lineups (USA-OTA-90210) are real IDs there, so they stay as they are.
        const lineupId = input.source === "schedulesdirect" ? givenId : normalizeLineupId(givenId, input.country);

        return {
            ...input,
            lineupId,
            headendId: input.headendId ?? getHeadendId(lineupId),
            device: input.device ?? getDevice(lineupId),
            channels: input.channels ?? [],
        };
    }),
);

const ConfigFileSchema = v.strictObject({
    defaults: v.optional(ListingInputSchema),
    listings: v.pipe(
        v.array(ListingInputSchema),
        v.check((listings) => listings.length > 0, "Expected at least one listing"),
    ),
    merge: v.optional(MergeInputSchema),
});

function getArgIndex(name: string): number {
    const prefix = `--${name}=`;
    return process.argv.findIndex((arg) => arg === `--${name}` || arg.startsWith(prefix));
}

function hasArg(name: string): boolean {
    return getArgIndex(name) !== -1;
}

function getArgValue(name: string): string | undefined {
    const index = getArgIndex(name);

    if (index === -1) {
        return undefined;
    }

    const arg = process.argv[index]!;
    if (arg === `--${name}`) {
        const nextArg = process.argv[index + 1];
        return nextArg && !nextArg.startsWith("--") ? nextArg : undefined;
    }

    return arg.substring(`--${name}=`.length);
}

function getEnvValue(name: string): string | undefined {
    const value = process.env[name];
    return value === undefined || value === "" ? undefined : value;
}

function compactDefinedValues<T extends Record<string, unknown>>(input: T): Partial<T> {
    return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function toSchemaError(source: string, error: unknown): Error {
    if (error instanceof v.ValiError) {
        return new Error(`Invalid ${source}: ${error.issues[0]?.message ?? "schema validation failed"}`);
    }

    return error instanceof Error ? error : new Error(String(error));
}

function parseListingInput(input: unknown, source: string): ListingConfigInput {
    try {
        return v.parse(ListingInputSchema, input, { abortEarly: true });
    } catch (error) {
        throw toSchemaError(source, error);
    }
}

function buildListingConfig(input: ListingConfigInput): ListingConfig {
    try {
        return v.parse(ListingConfigSchema, input, { abortEarly: true });
    } catch (error) {
        throw toSchemaError("listing config", error);
    }
}

/**
 * Builds a full listing config from plain values (YAML-style keys), applying
 * the same defaults and validation as a config file entry. Used by the web admin.
 */
export function resolveListing(input: unknown): ListingConfig {
    return buildListingConfig(parseListingInput(input, "listing"));
}

function parseMergeInput(input: unknown, source: string): MergeConfigInput {
    try {
        return v.parse(MergeInputSchema, input, { abortEarly: true }) as MergeConfigInput;
    } catch (error) {
        throw toSchemaError(source, error);
    }
}

function buildMergeConfig(input: MergeConfigInput): MergeConfig {
    try {
        return v.parse(MergeConfigSchema, input, { abortEarly: true });
    } catch (error) {
        throw toSchemaError("merge config", error);
    }
}

function getMergeEnvOverrides(): MergeConfigInput {
    return parseMergeInput(
        compactDefinedValues({
            enabled: getEnvValue("MERGE"),
            outputFile: getEnvValue("MERGE_OUTPUT_FILE"),
            keepIndividual: getEnvValue("MERGE_KEEP_INDIVIDUAL"),
            dedupe: getEnvValue("MERGE_DEDUPE"),
        }),
        "merge environment overrides",
    );
}

function getMergeCliOverrides(): MergeConfigInput {
    // --mergeOutputFile implies --merge, so the common case is a single flag.
    const outputFile = getArgValue("mergeOutputFile");
    const enabled = hasArg("merge") || hasArg("mergeOutputFile") ? true : undefined;

    return parseMergeInput(
        compactDefinedValues({
            enabled,
            outputFile,
            keepIndividual: hasArg("noKeepIndividual") ? false : undefined,
            dedupe: getArgValue("mergeDedupe"),
        }),
        "merge CLI overrides",
    );
}

function loadConfigFile(configFilePath: string): { path: string; config: ListingsFileConfig } {
    const resolvedPath = resolve(configFilePath);
    const fileContents = readFileSync(resolvedPath, { encoding: "utf-8" });
    const parsed = parse(fileContents);

    try {
        const config = v.parse(ConfigFileSchema, parsed, { abortEarly: true });
        return {
            path: resolvedPath,
            config,
        };
    } catch (error) {
        throw toSchemaError(`config file ${resolvedPath}`, error);
    }
}

function normalizeLineupId(lineupId: string, country: string): string {
    if (lineupId.includes("OTA")) {
        return `${country}-lineupId-DEFAULT`;
    }

    return lineupId;
}

function getGlobalEnvOverrides(): ListingConfigInput {
    return parseListingInput(
        compactDefinedValues({
            timespan: getEnvValue("TIMESPAN"),
            artwork: getEnvValue("ARTWORK"),
            pref: getEnvValue("PREF"),
            timezone: getEnvValue("TZ"),
            userAgent: getEnvValue("USER_AGENT"),
            plexToken: getEnvValue("PLEX_TOKEN"),
            appendAsterisk: getEnvValue("APPEND_ASTERISK"),
            mediaportal: getEnvValue("MEDIA_PORTAL"),
            nextpvr: getEnvValue("NEXTPVR"),
            stationid: getEnvValue("STATIONID"),
            sortname: getEnvValue("SORTNAME"),
        }),
        "environment overrides",
    );
}

function getGlobalCliOverrides(): ListingConfigInput {
    return parseListingInput(
        compactDefinedValues({
            timespan: getArgValue("timespan"),
            artwork: getArgValue("artwork"),
            pref: getArgValue("pref"),
            timezone: getArgValue("timezone"),
            userAgent: getArgValue("userAgent"),
            plexToken: getArgValue("plexToken"),
            appendAsterisk: hasArg("appendAsterisk") ? true : undefined,
            mediaportal: hasArg("mediaportal") ? true : undefined,
            nextpvr: hasArg("nextpvr") ? true : undefined,
            stationid: hasArg("stationid") ? true : undefined,
            sortname: hasArg("sortname") ? true : undefined,
        }),
        "CLI overrides",
    );
}

function getSingleListingEnvOverrides(): ListingConfigInput {
    return parseListingInput(
        compactDefinedValues({
            source: getEnvValue("SOURCE"),
            url: getEnvValue("XMLTV_URL"),
            channels: getEnvValue("CHANNELS"),
            lineupId: getEnvValue("LINEUP_ID"),
            headendId: getEnvValue("HEADEND_ID"),
            device: getEnvValue("DEVICE"),
            country: getEnvValue("COUNTRY"),
            postalCode: getEnvValue("POSTAL_CODE"),
            outputFile: getEnvValue("OUTPUT_FILE"),
        }),
        "single listing environment overrides",
    );
}

function getSingleListingCliOverrides(): ListingConfigInput {
    return parseListingInput(
        compactDefinedValues({
            source: getArgValue("source"),
            url: getArgValue("url"),
            channels: getArgValue("channels"),
            lineupId: getArgValue("lineupId"),
            headendId: getArgValue("headendId"),
            device: getArgValue("device"),
            country: getArgValue("country"),
            postalCode: getArgValue("postalCode"),
            outputFile: getArgValue("outputFile"),
        }),
        "single listing CLI overrides",
    );
}

function assertNoListingSpecificOverrides(): void {
    const conflicts: string[] = [];

    for (const option of listingSpecificCliOptions) {
        if (hasArg(option)) {
            conflicts.push(`--${option}`);
        }
    }

    for (const envVar of listingSpecificEnvVars) {
        if (getEnvValue(envVar) !== undefined) {
            conflicts.push(envVar);
        }
    }

    if (conflicts.length > 0) {
        throw new Error(
            `Cannot combine --config with listing-specific overrides (${conflicts.join(", ")}). Move those values into the YAML listings.`,
        );
    }
}

function assertDistinctOutputFiles(listings: ListingConfig[]): void {
    if (listings.length < 2) {
        return;
    }

    const seen = new Map<string, string>();

    for (const listing of listings) {
        const label = listing.name || listing.lineupId;
        const previous = seen.get(listing.outputFile);

        if (previous) {
            throw new Error(
                `Multiple listings resolve to the same outputFile "${listing.outputFile}" (${previous}, ${label}). Set unique outputFile values for each listing.`,
            );
        }

        seen.set(listing.outputFile, label);
    }
}

/**
 * The merged file must not clobber a listing's own output. This only matters
 * when the individual files are being kept; otherwise they are never written.
 */
function assertMergeOutputDistinct(listings: ListingConfig[], merge: MergeConfig): void {
    if (!merge.enabled || !merge.keepIndividual) {
        return;
    }

    const clash = listings.find((listing) => resolve(listing.outputFile) === resolve(merge.outputFile));

    if (clash) {
        throw new Error(
            `Merge outputFile "${merge.outputFile}" collides with listing "${clash.name || clash.lineupId}". Choose a different merge outputFile or disable keepIndividual.`,
        );
    }
}

export function processLineupId(): string {
    return buildListingConfig(
        compactDefinedValues({
            country: getArgValue("country") ?? getEnvValue("COUNTRY"),
            lineupId: getArgValue("lineupId") ?? getEnvValue("LINEUP_ID"),
        }),
    ).lineupId;
}

export function getHeadendId(lineupId: string): string {
    if (lineupId.includes("OTA")) {
        return "lineupId";
    }

    const match = lineupId.match(/^(?:[A-Z]{3})-(.*?)(?:-[A-Z]+)?$/);

    return match?.[1] || "lineup";
}

/**
 * Legacy device derivation: lineups such as `USA-DITV501-X` use device "X",
 * everything else "-". Kept as-is so existing working setups are unchanged.
 */
export function getDevice(lineupId: string): string {
    return lineupId.includes("X") ? "X" : "-";
}

export function getConfig(): RuntimeConfig {
    const configFile = getArgValue("config") ?? getEnvValue("CONFIG_FILE");

    if (configFile) {
        assertNoListingSpecificOverrides();

        const { path, config } = loadConfigFile(configFile);
        const globalEnvOverrides = getGlobalEnvOverrides();
        const globalCliOverrides = getGlobalCliOverrides();

        const listings = config.listings.map((listingInput) =>
            buildListingConfig({
                ...(config.defaults ?? {}),
                ...listingInput,
                ...globalEnvOverrides,
                ...globalCliOverrides,
            }),
        );

        assertDistinctOutputFiles(listings);

        const merge = buildMergeConfig({
            ...(config.merge ?? {}),
            ...getMergeEnvOverrides(),
            ...getMergeCliOverrides(),
        });

        assertMergeOutputDistinct(listings, merge);

        return {
            configFile: path,
            listings,
            merge,
        };
    }

    const listing = buildListingConfig({
        ...getGlobalEnvOverrides(),
        ...getSingleListingEnvOverrides(),
        ...getGlobalCliOverrides(),
        ...getSingleListingCliOverrides(),
    });

    const merge = buildMergeConfig({
        ...getMergeEnvOverrides(),
        ...getMergeCliOverrides(),
    });

    assertMergeOutputDistinct([listing], merge);

    return { listings: [listing], merge };
}
