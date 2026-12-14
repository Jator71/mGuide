import { describe, expect, it } from "vitest";
import { buildProvidersUrl, formatProviders, matchProvider, normalizeDevice, type Provider } from "./providers.js";

const providers: Provider[] = [
    {
        type: "OTA",
        device: "-",
        lineupId: "USA-lineupId-DEFAULT",
        name: "Antenna",
        location: "",
        headendId: "lineupId",
    },
    {
        type: "CABLE",
        device: "X",
        lineupId: "USA-NY67791-DEFAULT",
        name: "Cable Co",
        location: "Town",
        headendId: "NY67791",
    },
    {
        type: "STREAMING",
        device: "-",
        lineupId: "USA-YTBE501-DEFAULT",
        name: "YouTube TV",
        location: "",
        headendId: "YTBE501",
    },
];

describe("providers", () => {
    it("builds the lookup URL", () => {
        expect(buildProvidersUrl({ country: "usa", postalCode: "10001" })).toBe(
            "https://tvlistings.gracenote.com/gapzap_webapi/api/Providers/getPostalCodeProviders/USA/10001/gapzap/en",
        );
        expect(buildProvidersUrl({ country: "CAN", postalCode: "a1a 1a1" })).toContain("/CAN/A1A1A1/");
    });

    it("normalizes blank devices to -", () => {
        expect(normalizeDevice(" ")).toBe("-");
        expect(normalizeDevice(undefined)).toBe("-");
        expect(normalizeDevice("X")).toBe("X");
    });

    it("matches by exact lineupId, suffix-less lineupId, then headendId", () => {
        expect(matchProvider(providers, "USA-NY67791-DEFAULT", "x")?.name).toBe("Cable Co");
        expect(matchProvider(providers, "USA-NY67791-X", "NY67791")?.name).toBe("Cable Co");
        expect(matchProvider(providers, "USA-YTBE501-X", "YTBE501")?.name).toBe("YouTube TV");
        expect(matchProvider(providers, "USA-SOMETHING-X", "ytbe501")?.name).toBe("YouTube TV");
        expect(matchProvider(providers, "USA-PHILO-X", "PHILO")).toBeUndefined();
    });

    it("formats a table", () => {
        const table = formatProviders(providers);
        expect(table.split("\n")).toHaveLength(4);
        expect(table).toContain("USA-YTBE501-DEFAULT");
        expect(formatProviders([])).toBe("(no providers returned)");
    });
});
