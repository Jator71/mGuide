import type { Channel, GridApiResponse } from "./tvlistings.js";

function normalize(value: string | null | undefined): string {
    return (value ?? "").trim().toLowerCase();
}

function channelKeys(channel: Channel): string[] {
    return [channel.callSign, channel.channelNo, channel.channelId, channel.affiliateName, channel.affiliateCallSign]
        .map(normalize)
        .filter((key) => key !== "");
}

export interface ChannelFilterResult {
    data: GridApiResponse;
    /** Requested entries that matched no channel. */
    unmatched: string[];
}

/**
 * Keeps only channels whose call sign, channel number, channel ID or
 * affiliate name equals one of `wanted` (case-insensitive). An empty list
 * keeps everything.
 */
export function filterChannels(data: GridApiResponse, wanted: string[]): ChannelFilterResult {
    if (wanted.length === 0) {
        return { data, unmatched: [] };
    }

    const wantedKeys = new Map(wanted.map((entry) => [normalize(entry), entry]));
    const matched = new Set<string>();

    const channels = data.channels.filter((channel) => {
        let keep = false;
        for (const key of channelKeys(channel)) {
            if (wantedKeys.has(key)) {
                matched.add(key);
                keep = true;
            }
        }
        return keep;
    });

    const unmatched = [...wantedKeys.entries()].filter(([key]) => !matched.has(key)).map(([, entry]) => entry);

    return { data: { channels }, unmatched };
}

export function formatChannelList(data: GridApiResponse): string {
    const rows = [...data.channels]
        .sort((a, b) => (parseFloat(a.channelNo ?? "") || 0) - (parseFloat(b.channelNo ?? "") || 0))
        .map((c) => [c.channelNo ?? "", c.callSign ?? "", c.affiliateName ?? "", c.channelId ?? ""]);
    const header = ["NUMBER", "CALL SIGN", "NAME", "CHANNEL ID"];
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
    const line = (cells: string[]) =>
        cells
            .map((c, i) => c.padEnd(widths[i]!))
            .join("  ")
            .trimEnd();
    return [line(header), ...rows.map(line)].join("\n");
}
