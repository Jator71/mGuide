import { describe, expect, it } from "vitest";
import { compareVersions, MGUIDE_VERSION, versionFromSource } from "./version.js";

describe("mGuide version", () => {
    it("is v0.2.4", () => expect(MGUIDE_VERSION).toBe("0.2.4"));
    it("compares dotted versions numerically", () => {
        expect(compareVersions("0.1.10", "0.1.3")).toBeGreaterThan(0);
        expect(compareVersions("v0.2.0", "0.1.9")).toBeGreaterThan(0);
        expect(compareVersions("0.1.3", "v0.1.3")).toBe(0);
        expect(compareVersions("0.1.2", "0.1.3")).toBeLessThan(0);
    });
    it("reads the version out of version.ts", () => {
        expect(versionFromSource('export const MGUIDE_VERSION = "0.1.4";')).toBe("0.1.4");
        expect(versionFromSource('export const MXML_VERSION = "0.1.26";')).toBe("0.1.26");
        expect(versionFromSource("nothing here")).toBeUndefined();
    });
});
