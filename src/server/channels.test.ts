import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

process.env["DATA_DIR"] = mkdtempSync(join(tmpdir(), "mguide-channels-"));

const { getChannels, readChannelCache } = await import("./channels.js");
const { cleanLineup, ensureDirs } = await import("./store.js");
ensureDirs();

describe("a source that doesn't answer", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("is waited for only so long, is asked once, and its list is saved when it does answer", async () => {
        let answer: (response: Response) => void = () => {};
        const ask = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
        vi.stubGlobal("fetch", ask);
        const lineup = cleanLineup({ id: "slow", name: "Slow", source: "xmltv", url: "https://slow.example/a.xml" });
        await expect(getChannels(lineup, false, 20)).rejects.toThrow("Slow hasn't answered");
        await expect(getChannels(lineup, false, 20)).rejects.toThrow("Slow hasn't answered");
        expect(ask).toHaveBeenCalledTimes(1);

        const again = getChannels(lineup);
        answer(new Response('<tv><channel id="c1"><display-name>One</display-name></channel></tv>'));
        expect((await again).channels.map((c) => c.id)).toEqual(["c1"]);
        expect(readChannelCache(lineup)?.channels).toHaveLength(1);
    });

    it("can be asked again after a failure", async () => {
        const lineup = cleanLineup({ id: "down", name: "Down", source: "xmltv", url: "https://down.example/a.xml" });
        vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
        await expect(getChannels(lineup)).rejects.toThrow("500");
        vi.stubGlobal("fetch", async () => new Response('<tv><channel id="c2"></channel></tv>'));
        expect((await getChannels(lineup)).channels).toHaveLength(1);
    });
});
