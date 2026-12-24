import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    changeSdLineup,
    fetchSdChannels,
    findSdLineups,
    getSdListings,
    hashSdPassword,
    listSdLineups,
    resetSdTokens,
} from "./schedulesdirect.js";
import { buildXmltv } from "./xmltv.js";

const now = Date.parse("2026-12-24T01:00:00Z");
const account = { username: "jay", passwordHash: hashSdPassword("secret") };
const config = { name: "Cable", lineupId: "USA-NY1-X", channels: ["32645", "11331"], timespan: "24" };

/** Answers like Schedules Direct, and keeps what it was asked. */
function fakeService() {
    const state = {
        calls: [] as string[],
        asked: [] as { path: string; body: unknown }[],
        agents: new Set<string>(),
        md5: "m1",
        title: "The Game",
        signIns: 0,
        valid: "",
        lineups: [{ lineup: "USA-NY1-X", name: "Cable", transport: "Cable", location: "New York" }],
        queued: false,
    };
    const respond = (method: string, path: string, body: unknown, token: string | undefined): [unknown, number?] => {
        if (path === "token") {
            const { username, password } = body as { username: string; password: string };
            if (username !== "jay" || password !== account.passwordHash)
                return [{ code: 4003, message: "Invalid user." }, 400];
            return [{ code: 0, token: (state.valid = `t${++state.signIns}`), tokenExpires: Date.now() / 1000 + 86400 }];
        }
        if (token !== state.valid) return [{ code: 4006, message: "Token has expired." }, 403];
        if (path === "lineups")
            return state.lineups.length
                ? [{ code: 0, lineups: state.lineups }]
                : [{ code: 4102, message: "No lineups." }, 400];
        if (path.startsWith("lineups/") && method === "GET")
            return [
                {
                    map: [
                        { stationID: "32645", channel: "0206" },
                        { stationID: "32645", channel: "1206" },
                        { stationID: "11331", atscMajor: 5, atscMinor: 1 },
                        { stationID: "99999", channel: "7" },
                    ],
                    stations: [
                        {
                            stationID: "32645",
                            name: "ESPN HD",
                            callsign: "ESPNHD",
                            stationLogo: [{ URL: "https://l/e.png" }],
                        },
                        { stationID: "11331", callsign: "WABC" },
                        { stationID: "99999", name: "Unused" },
                    ],
                },
            ];
        if (path.startsWith("lineups/")) return [{ code: 0, message: "OK" }];
        if (path.startsWith("headends?"))
            return [[{ transport: "Cable", location: "New York", lineups: [{ name: "Cable", lineup: "USA-NY1-X" }] }]];
        state.asked.push({ path, body });
        const stations = body as { stationID: string }[];
        const day = "2026-12-24";
        if (path === "schedules/md5")
            return [Object.fromEntries(stations.map((s) => [s.stationID, { [day]: { code: 0, md5: state.md5 } }]))];
        if (path === "schedules")
            return [
                stations.map((s) =>
                    s.stationID === "11331" && state.queued
                        ? { stationID: s.stationID, code: 7100, response: "SCHEDULE_QUEUED" }
                        : {
                              stationID: s.stationID,
                              metadata: { startDate: day, md5: state.md5 },
                              programs: [
                                  // Over already, on now, a movie later.
                                  {
                                      programID: "SH000000070000",
                                      airDateTime: "2026-12-24T00:00:00Z",
                                      duration: 1800,
                                      md5: "a",
                                  },
                                  { programID: "EP000000060003", airDateTime: "2026-12-24T00:30:00Z", duration: 3600, md5: state.md5, new: true, liveTapeDelay: "Live", audioProperties: ["cc", "stereo"] }, // prettier-ignore
                                  { programID: "MV000000010000", airDateTime: "2026-12-24T01:30:00Z", duration: 7200, md5: "x" }, // prettier-ignore
                              ],
                          },
                ),
            ];
        if (path === "programs")
            return [
                (body as string[]).map((id) => ({
                    programID: id,
                    md5: id.startsWith("EP") ? state.md5 : id.startsWith("MV") ? "x" : "a",
                    titles: [{ title120: id.startsWith("EP") ? state.title : "Other" }],
                    ...(id.startsWith("EP") && {
                        episodeTitle150: "Finals",
                        genres: ["Basketball"],
                        entityType: "Episode",
                        metadata: [{ Gracenote: { season: 2, episode: 3 } }],
                        originalAirDate: "2026-12-23",
                        contentRating: [
                            { body: "Elsewhere", code: "12" },
                            { body: "USA Parental Rating", code: "TVPG" },
                        ],
                        descriptions: {
                            description1000: [
                                { descriptionLanguage: "fr", description: "Deux" },
                                { descriptionLanguage: "en", description: "Two teams <play>." },
                            ],
                        },
                    }),
                    ...(id.startsWith("MV") && { movie: { year: "1999" } }),
                })),
            ];
        return [{ code: 4000, message: "INVALID" }, 404];
    };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const path = url.replace("https://json.schedulesdirect.org/20141201/", "");
        const headers = init.headers as Record<string, string>;
        state.calls.push(`${init.method} ${path}`);
        state.agents.add(headers["User-Agent"]!);
        const [data, status] = respond(
            init.method!,
            path,
            init.body && JSON.parse(init.body as string),
            headers["token"],
        );
        return new Response(JSON.stringify(data), { status: status ?? 200 });
    });
    return state;
}

const asked = (state: ReturnType<typeof fakeService>, path: string) =>
    state.asked.filter((a) => a.path === path).flatMap((a) => a.body as unknown[]);

beforeEach(() => {
    resetSdTokens();
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("Schedules Direct account", () => {
    it("reuses its sign-in, and signs in again when the token ran out", async () => {
        const sd = fakeService();
        await listSdLineups(account);
        await listSdLineups(account);
        expect(sd.signIns).toBe(1);
        sd.valid = "replaced";
        expect(await listSdLineups(account)).toHaveLength(1);
        expect(sd.signIns).toBe(2);
        expect([...sd.agents]).toEqual([expect.stringMatching(/^mGuide\/\d/)]);
    });
    it("explains a wrong password", async () => {
        const sd = fakeService();
        await expect(listSdLineups({ ...account, passwordHash: "no" })).rejects.toThrow("refused the user name");
        expect(sd.calls).toEqual(["POST token"]);
    });
    it("treats an account without lineups as an empty list", async () => {
        fakeService().lineups = [];
        expect(await listSdLineups(account)).toEqual([]);
    });
    it("finds, adds and removes lineups", async () => {
        const sd = fakeService();
        expect(await findSdLineups(account, "usa", " 10001 ")).toEqual([
            { lineupId: "USA-NY1-X", name: "Cable", location: "New York", transport: "Cable" },
        ]);
        await changeSdLineup(account, "USA-NY1-X", "add");
        await changeSdLineup(account, "USA-NY1-X", "remove");
        expect(sd.calls.slice(1)).toEqual([
            "GET headends?country=USA&postalcode=10001",
            "PUT lineups/USA-NY1-X",
            "DELETE lineups/USA-NY1-X",
        ]);
        await expect(findSdLineups(account, "US", "10001")).rejects.toThrow("three letters");
    });
});

describe("Schedules Direct listings", () => {
    const storeFile = () => join(mkdtempSync(join(tmpdir(), "sd-")), "cache", "sd.json");

    it("lists channels with their numbers, logos and station IDs", async () => {
        fakeService();
        const channels = await fetchSdChannels(account, "USA-NY1-X");
        expect(channels.map((c) => [c.channel.channelId, c.channel.callSign, c.numbers])).toEqual([
            ["32645", "ESPNHD", ["206", "1206"]],
            ["11331", "WABC", ["5.1"]],
            ["99999", "Unused", ["7"]],
        ]);
        expect(channels[0]!.channel.thumbnail).toBe("https://l/e.png");
    });

    it("turns the wanted channels into guide data", async () => {
        const sd = fakeService();
        const data = await getSdListings(config, account, undefined, now);
        expect(asked(sd, "schedules").map((s) => (s as { stationID: string }).stationID)).toEqual(["32645", "11331"]);
        const espn = data.channels[0]!;
        expect(espn.events.map((e) => e.program.id)).toEqual(["EP000000060003", "MV000000010000"]);
        expect(espn.events[0]).toMatchObject({
            startTime: "2026-12-24T00:30:00.000Z",
            endTime: "2026-12-24T01:30:00.000Z",
            duration: "60",
            rating: "TV-PG",
            flag: ["New", "Live"],
            tags: ["Stereo", "CC"],
            program: { title: "The Game", season: "2", episode: "3", shortDesc: "Two teams <play>." },
        });
        const xml = buildXmltv(data);
        expect(xml).toContain('<episode-num system="dd_progid">EP00000006.0003</episode-num>');
        expect(xml).toContain("<date>1999</date>");
        expect(xml).toContain('<category lang="en">Movie</category>');
        expect(data.incomplete).toBeUndefined();
    });

    it("asks for yesterday through the wanted days, and never more than the service has", async () => {
        const sd = fakeService();
        const dates = () => (asked(sd, "schedules/md5").at(-1) as { date: string[] }).date;
        await getSdListings(config, account, undefined, now);
        expect(dates()).toEqual(["2026-12-23", "2026-12-24", "2026-12-25"]);
        await getSdListings({ ...config, timespan: "336" }, account, undefined, now);
        expect(dates()).toHaveLength(15);
        expect(dates().at(-1)).toBe("2027-01-06");
    });

    it("downloads only what changed the next time", async () => {
        const sd = fakeService();
        const file = storeFile();
        await getSdListings(config, account, file, now);
        sd.asked = [];
        const same = await getSdListings(config, account, file, now);
        expect(sd.asked.map((a) => a.path)).toEqual(["schedules/md5"]);
        expect(same.channels[0]!.events).toHaveLength(2);

        Object.assign(sd, { asked: [], md5: "m2", title: "The Rematch" });
        const changed = await getSdListings(config, account, file, now);
        expect(asked(sd, "programs")).toEqual(["EP000000060003"]);
        expect(changed.channels[0]!.events[0]!.program.title).toBe("The Rematch");
    });

    it("keeps other lineups' downloads, and forgets days that are over", async () => {
        const sd = fakeService();
        const file = storeFile();
        await getSdListings({ ...config, channels: ["32645"] }, account, file, now);
        await getSdListings({ ...config, channels: ["11331"] }, account, file, now);
        const read = () => JSON.parse(readFileSync(file, "utf-8")) as { days: object; programs: object };
        expect(Object.keys(read().days)).toEqual(["11331", "32645"]);
        expect(asked(sd, "programs")).toHaveLength(3); // the second lineup's shows were there already
        await getSdListings({ ...config, channels: ["99999"] }, account, file, now + 9 * 86400_000);
        expect(Object.keys(read().days)).not.toContain("32645");
        expect(existsSync(`${file}.tmp`)).toBe(false);
    });

    it("says so when the service is still preparing listings", async () => {
        const sd = fakeService();
        sd.queued = true;
        const data = await getSdListings(config, account, undefined, now);
        expect(data.incomplete).toBe(true);
        expect(data.channels.map((c) => c.events.length)).toEqual([2, 0]);
    });

    it("needs an account", async () => {
        await expect(getSdListings(config, undefined)).rejects.toThrow("Not signed in");
    });
});
