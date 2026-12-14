import { describe, expect, it } from "vitest";
import { filterChannels, formatChannelList } from "./channelfilter.js";
import type { Channel, GridApiResponse } from "./tvlistings.js";

function channel(callSign: string, channelNo: string, channelId: string, affiliateName: string | null): Channel {
    return {
        callSign,
        channelNo,
        channelId,
        affiliateName,
        affiliateCallSign: null,
        events: [],
        id: channelId,
        stationGenres: [],
        stationFilters: [],
        thumbnail: null,
    };
}

const data: GridApiResponse = {
    channels: [
        channel("AMC", "254", "59337", "AMC"),
        channel("HGTV", "229", "49788", "HOME AND GARDEN TELEVISION"),
        channel("WGALDT", "8.1", "19631", "NBC"),
    ],
};

describe("filterChannels", () => {
    it("keeps everything with an empty list", () => {
        expect(filterChannels(data, []).data.channels).toHaveLength(3);
    });

    it("matches call sign, number, ID and name case-insensitively", () => {
        const { data: out, unmatched } = filterChannels(data, ["amc", "8.1", "Home and Garden Television", "NOPE"]);
        expect(out.channels.map((c) => c.callSign)).toEqual(["AMC", "HGTV", "WGALDT"]);
        expect(unmatched).toEqual(["NOPE"]);
    });

    it("matches channel IDs", () => {
        expect(filterChannels(data, ["49788"]).data.channels.map((c) => c.callSign)).toEqual(["HGTV"]);
    });

    it("formats a table sorted by channel number", () => {
        const lines = formatChannelList(data).split("\n");
        expect(lines[0]).toMatch(/^NUMBER/);
        expect(lines[1]).toMatch(/^8\.1/);
        expect(lines[3]).toMatch(/^254/);
    });
});
