import { writeFileSync } from "node:fs";
import { applyGracenoteArtwork } from "./artwork.js";
import { getTVListingsWithLookup, type GridApiResponse } from "./tvlistings.js";
import { filterChannels, formatChannelList } from "./channelfilter.js";
import { fetchPlexChannels, getPlexListings, getPlexToken } from "./plex.js";
import { getPlutoListings, openPlutoSession, selectPlutoChannels } from "./pluto.js";
import { fetchProviders, formatProviders } from "./providers.js";
import { fastSources, fetchFastChannels, getFastListings, isFastSource } from "./fast.js";
import { fetchSdChannels, getSdListings, sdAccountFromEnv } from "./schedulesdirect.js";
import { buildXmltv } from "./xmltv.js";
import { getConfig, type ListingConfig } from "./config.js";
import { mergeListings, type MergeListingInput } from "./merge.js";

function isHelp() {
    if (process.argv.includes("--help")) {
        console.log(`
Usage: node dist/index.js [options]

Options:
--help                  Show this help message
--config=FILE           YAML config file for one or more listings
--lineupId=ID           Lineup ID (default: COUNTRY-lineupId-DEFAULT)
--headendId=ID          Headend ID (default: derived from lineupId)
--device=DEV            Device code, X or - (default: derived from lineupId)
--findLineups           List the lineups Gracenote offers for --country/--postalCode and exit
--channels=LIST         Only keep these channels: call signs, numbers, IDs or names, comma separated
--listChannels          Print the channels of each listing (use it to build --channels) and exit
--source=SRC            gracenote (default), plex, pluto, stirr, lg, tcl, xumo, samsung, localnow, rakuten
                        or xmltv (free streaming channels; xmltv needs --url), or schedulesdirect (paid; needs
                        --lineupId and the SD_USERNAME and SD_PASSWORD environment variables)
--url=URL               XMLTV file to read for --source=xmltv
--plexToken=TOKEN       Plex token for --source=plex (default: anonymous token)
--timespan=NUM          Timespan in hours (up to 360 = 15 days, default: 72)
--artwork=SHAPE         Programme art: auto (default), portrait (posters) or landscape (banners);
                        falls back to whatever the source has
--pref=LIST             Gracenote grid "pref" value (default: 16,128)
--country=CON           Country code (default: USA)
--postalCode=ZIP        Postal code (default: -)
--userAgent=UA          Custom user agent string (default: random from bundled list)
--timezone=TZ           Timezone (default: America/New_York)
--outputFile=FILE       Output file name for single-listing mode (default: xmltv.xml)
--appendAsterisk        Append * to titles with <new /> or <live />
--mediaportal           Prioritize xmltv_ns episode-num tags
--nextpvr               Move "channelNo callsign" display-name to first position
--stationid             Sort channels by station ID (legacy behavior)
--sortname              Sort channels alphabetically by call sign/name

Merge options:
--merge                 Also write all listings combined into one XMLTV file
--mergeOutputFile=FILE  Merged output file name (implies --merge, default: merged.xml)
--mergeDedupe=MODE      Which duplicate to keep: first (default) or last
--noKeepIndividual      Skip writing the per-listing files; only write the merged file

If Gracenote returns no channels for a lineup, zap2xml looks up the providers for
the postal code and retries with the exact IDs Gracenote uses (needs postalCode).

When using --config, keep source, lineupId, headendId, device, channels, country, postalCode,
and outputFile in YAML.
Global flags like timespan, userAgent, and XML output flags still override every listing.
Merging dedupes channels by channel ID and programmes by channel and start time.
`);
        process.exit(0);
    }
}

async function findLineups(listings: ListingConfig[]) {
    for (const listing of listings) {
        if (!listing.postalCode || listing.postalCode === "-") {
            throw new Error("--findLineups needs a postal code (--postalCode=ZIP or POSTAL_CODE)");
        }
        console.log(`Gracenote lineups for ${listing.country} ${listing.postalCode}:`);
        const providers = await fetchProviders({
            country: listing.country,
            postalCode: listing.postalCode,
            userAgent: listing.userAgent,
        });
        console.log(formatProviders(providers));
        console.log("");
    }
}

function requireSdEnv() {
    const account = sdAccountFromEnv();
    if (!account) throw new Error("Set SD_USERNAME and SD_PASSWORD to use Schedules Direct");
    return account;
}

async function fetchListing(listing: ListingConfig): Promise<GridApiResponse> {
    if (listing.source === "plex") {
        return getPlexListings(listing);
    }
    if (listing.source === "pluto") {
        return getPlutoListings(listing);
    }
    if (isFastSource(listing.source)) {
        return getFastListings(listing);
    }
    if (listing.source === "schedulesdirect") {
        return getSdListings(listing, requireSdEnv());
    }

    const data = await getTVListingsWithLookup(listing);
    const { data: filtered, unmatched } = filterChannels(data, listing.channels);
    await applyGracenoteArtwork(filtered, listing.artwork);
    if (unmatched.length > 0) {
        console.warn(`Channels not found in this lineup (check --listChannels): ${unmatched.join(", ")}`);
    }
    if (listing.channels.length > 0) {
        console.log(`Channel filter kept ${filtered.channels.length} of ${data.channels.length} channels`);
    }
    return filtered;
}

async function listChannels(listings: ListingConfig[]) {
    for (const listing of listings) {
        const label = listing.name || (listing.source === "gracenote" ? listing.lineupId : listing.source);
        if (isFastSource(listing.source)) {
            const channels = await fetchFastChannels(listing.source, listing.url);
            console.log(`${fastSources[listing.source].label} channels (${channels.length}):`);
            for (const channel of channels) {
                console.log(`${channel.number.padStart(5)}  ${channel.name}  [${channel.id}]`);
            }
        } else if (listing.source === "pluto") {
            const { selected } = selectPlutoChannels((await openPlutoSession()).channels, []);
            console.log(`Pluto TV channels (${selected.length}):`);
            for (const channel of selected) {
                console.log(`${String(channel.number ?? "").padStart(5)}  ${channel.name}`);
            }
        } else if (listing.source === "plex") {
            const channels = await fetchPlexChannels(await getPlexToken(listing));
            console.log(`Plex free channels (${channels.length}):`);
            for (const channel of [...channels].sort((a, b) => a.title.localeCompare(b.title))) {
                console.log(channel.title);
            }
        } else if (listing.source === "schedulesdirect") {
            const channels = (await fetchSdChannels(requireSdEnv(), listing.lineupId)).map((c) => c.channel);
            console.log(`Channels in ${label} (${channels.length}):`);
            console.log(formatChannelList({ channels }));
        } else {
            const data = await getTVListingsWithLookup({ ...listing, timespan: "6" });
            console.log(`Channels in ${label} (${data.channels.length}):`);
            console.log(formatChannelList(data));
        }
        console.log("");
    }
}

async function main() {
    try {
        isHelp();
        const runtimeConfig = getConfig();

        if (process.argv.includes("--findLineups") || process.env["FIND_LINEUPS"] === "true") {
            await findLineups(runtimeConfig.listings);
            return;
        }

        if (process.argv.includes("--listChannels") || process.env["LIST_CHANNELS"] === "true") {
            await listChannels(runtimeConfig.listings);
            return;
        }
        const { merge } = runtimeConfig;

        if (runtimeConfig.configFile) {
            console.log(`Loaded config file: ${runtimeConfig.configFile}`);
        }

        console.log(`Building XMLTV for ${runtimeConfig.listings.length} listing(s)`);

        const merged: MergeListingInput[] = [];

        for (const listing of runtimeConfig.listings) {
            const label = listing.name || listing.lineupId;
            console.log(`Processing listing: ${label}`);
            console.log(
                `Config: Country=${listing.country}, PostalCode=${listing.postalCode}, OutputFile=${listing.outputFile}`,
            );

            console.log("Fetching TV listings...");
            const data = await fetchListing(listing);
            console.log(`Successfully fetched ${data.channels.length} channels`);

            if (merge.enabled) {
                merged.push({ label, data });
            }

            if (!merge.enabled || merge.keepIndividual) {
                console.log("Building XMLTV content...");
                const xml = buildXmltv(data, listing);

                console.log(`Writing XMLTV to ${listing.outputFile}...`);
                writeFileSync(listing.outputFile, xml, { encoding: "utf-8" });
                console.log(`XMLTV file created successfully for ${label}!`);
            }
        }

        if (merge.enabled) {
            console.log(`Merging ${merged.length} listing(s) (dedupe: ${merge.dedupe})...`);
            const { data, stats } = mergeListings(merged, merge.dedupe);
            console.log(
                `Merged into ${stats.channels} channel(s) and ${stats.programmes} programme(s) ` +
                    `(${stats.mergedChannels} overlapping channel record(s), ` +
                    `${stats.duplicateProgrammes} duplicate programme(s) dropped)`,
            );

            // XML output flags are global, so the first listing's options apply
            // to the combined document.
            const xml = buildXmltv(data, runtimeConfig.listings[0]);

            console.log(`Writing merged XMLTV to ${merge.outputFile}...`);
            writeFileSync(merge.outputFile, xml, { encoding: "utf-8" });
            console.log(`Merged XMLTV file created successfully at ${merge.outputFile}!`);
        }
    } catch (err) {
        console.error("Error fetching or building XMLTV:", err);
        process.exit(1);
    }
}

void main();
