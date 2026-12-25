import { describe, expect, it } from "vitest";
import { borrowDetails, titleKey } from "./borrow.js";
import { buildShell, type Shell } from "./shells.js";
import type { Channel, Event, Program } from "./tvlistings.js";

const now = Date.UTC(2026, 11, 15, 12);
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
/** A programme from minute `from` to minute `to`. */
const ev = (from: number, to: number, title: string, program: Partial<Program> = {}, thumbnail?: string): Event =>
    ({
        startTime: at(from),
        endTime: at(to),
        thumbnail: thumbnail ?? null,
        rating: null,
        program: { title, id: "", shortDesc: null, episodeTitle: null, episode: null, season: null, ...program },
    }) as Event;
const ch = (events: Event[], extra: Partial<Channel> = {}): Channel =>
    ({
        channelId: "c",
        id: "c",
        callSign: "Chan",
        affiliateName: null,
        channelNo: null,
        thumbnail: null,
        events,
        ...extra,
    }) as Channel;
/** The picture `base` ends up with when `other` is the only lender. */
const picture = (base: Event, ...other: Event[]) => borrowDetails([base], [ch(other)]).events[0]!.thumbnail;

describe("titleKey", () => {
    it.each([
        ["The Daily Show", "Daily Show"],
        ["Law & Order", "LAW AND ORDER"],
        ["Pokémon", "Pokemon"],
        ["9-1-1", "911"],
        ["Jeopardy! ᴺᴱᵂ", "Jeopardy!"],
        ["NFL Football ᴸᶦᵛᵉ", "NFL Football"],
        ["Fargo (2014) (New)", "Fargo"],
        ["Live: Bundesliga", "Bundesliga"],
    ])("%s = %s", (a, b) => expect(titleKey(a)).toBe(titleKey(b)));
    it.each([
        ["Star Trek", "Star Trek: Voyager"],
        ["UFC 300", "UFC 301"],
        ["Rocky", "Rocky II"],
        ["東京", "大阪"],
    ])("%s is not %s", (a, b) => expect(titleKey(a)).not.toBe(titleKey(b)));
    it("keeps a title that is nothing but a mark, and has no key without letters", () => {
        expect(titleKey("(New)")).toBe("new");
        expect(titleKey("???")).toBe("");
    });
});

describe("matching", () => {
    it("allows a few minutes' difference and slightly different titles", () => {
        expect(picture(ev(0, 60, "The Daily Show"), ev(4, 60, "Daily Show (New)", {}, "a.jpg"))).toBe("a.jpg");
    });
    it("takes nothing from another title, another time or a much longer block", () => {
        expect(picture(ev(0, 60, "News"), ev(0, 60, "Weather", {}, "a.jpg"))).toBeNull();
        expect(picture(ev(0, 60, "News"), ev(60, 120, "News", {}, "a.jpg"))).toBeNull();
        expect(picture(ev(0, 60, "News"), ev(11, 71, "News", {}, "a.jpg"))).toBeNull();
        expect(picture(ev(0, 30, "News"), ev(0, 60, "News", {}, "a.jpg"))).toBeNull();
        expect(picture(ev(0, 30, "???"), ev(0, 30, "!!!", {}, "a.jpg"))).toBeNull();
    });
    it("keeps short back-to-back episodes apart", () => {
        const base = [ev(0, 15, "Bluey"), ev(15, 30, "Bluey"), ev(30, 45, "Bluey")];
        const other = [ev(2, 17, "Bluey", {}, "1"), ev(17, 32, "Bluey", {}, "2"), ev(32, 47, "Bluey", {}, "3")];
        expect(borrowDetails(base, [ch(other)]).events.map((e) => e.thumbnail)).toEqual(["1", "2", "3"]);
        // Half an episode off: it can't tell which is which.
        const off = [ev(8, 23, "Bluey", {}, "1"), ev(23, 38, "Bluey", {}, "2")];
        expect(borrowDetails(base, [ch(off)]).events.map((e) => e.thumbnail)).toEqual([null, null, null]);
    });
    it("takes nothing from a different episode", () => {
        const s1e1 = ev(0, 30, "Show", { season: "1", episode: "1" });
        expect(picture(s1e1, ev(0, 30, "Show", { season: "1", episode: "2" }, "a.jpg"))).toBeNull();
        expect(picture(s1e1, ev(0, 30, "Show", { season: "01", episode: "01" }, "a.jpg"))).toBe("a.jpg");
        const pilot = ev(0, 30, "Show", { episodeTitle: "Pilot" });
        expect(picture(pilot, ev(0, 30, "Show", { episodeTitle: "Finale" }, "a.jpg"))).toBeNull();
        const id = (n: number) => ({ id: `EP01234567000${n}` });
        expect(picture(ev(0, 30, "Show", id(1)), ev(0, 30, "Show", id(2), "a.jpg"))).toBeNull();
    });
    it("one thing in common settles it when services number episodes differently", () => {
        const base = ev(0, 30, "Show", { episodeTitle: "The Heist", season: "2", episode: "1" });
        const other = ev(0, 30, "Show", { episodeTitle: "The heist!", season: "1", episode: "14" }, "a.jpg");
        const [got] = borrowDetails([base], [ch([other])]).events;
        expect(got).toMatchObject({ thumbnail: "a.jpg", program: { season: "2", episode: "1" } });
    });
    it("matches a shared Gracenote ID even when the titles differ", () => {
        const id = "EP012345670001";
        expect(picture(ev(0, 30, "SVU", { id }), ev(0, 30, "Law & Order: SVU", { id }, "a.jpg"))).toBe("a.jpg");
    });
    it("tells a film from its remake by the year", () => {
        const film = ev(0, 120, "Dune", { releaseYear: "2021", genres: ["movie"] });
        expect(picture(film, ev(0, 120, "Dune (1984)", {}, "a.jpg"))).toBeNull();
        expect(picture(film, ev(0, 120, "Dune (2021)", {}, "a.jpg"))).toBe("a.jpg");
    });
});

describe("what is borrowed", () => {
    it("fills only what is missing and leaves the sources as they were", () => {
        const base = ev(0, 30, "Show", { shortDesc: "Mine", genres: [] });
        const other = ev(
            3,
            33,
            "SHOW",
            { shortDesc: "Theirs", season: "1", episode: "2", episodeTitle: "Two", genres: ["drama"] },
            "a.jpg",
        );
        const before = structuredClone([base, other]);
        const { events, borrowed } = borrowDetails([base], [ch([other])]);
        expect(events[0]).toMatchObject({
            startTime: at(0),
            endTime: at(30),
            thumbnail: "a.jpg",
            program: {
                title: "Show",
                shortDesc: "Mine",
                season: "1",
                episode: "2",
                episodeTitle: "Two",
                genres: ["drama"],
            },
        });
        expect(borrowed).toEqual([{ programmes: 1, pictures: 1 }]);
        expect([base, other]).toEqual(before);
    });
    it("never pairs one guide's season with another's episode", () => {
        const [got] = borrowDetails(
            [ev(0, 30, "Show", { episode: "205" })],
            [ch([ev(0, 30, "Show", { season: "2", episode: "5" })])],
        ).events;
        expect(got!.program).toMatchObject({ season: null, episode: "205" });
    });
    it("keeps an existing picture, and the better source lends first", () => {
        expect(picture(ev(0, 30, "Show", {}, "mine"), ev(0, 30, "Show", {}, "a.jpg"))).toBe("mine");
        const lenders = [ch([ev(0, 30, "Show", {}, "first")]), ch([ev(0, 30, "Show", {}, "second")])];
        const { events, borrowed } = borrowDetails([ev(0, 30, "Show")], lenders);
        expect(events[0]!.thumbnail).toBe("first");
        expect(borrowed.map((b) => b.programmes)).toEqual([1, 0]);
    });
    it("doesn't take a channel logo or a stand-in picture for a picture of the show", () => {
        const logo = ch([ev(0, 30, "A", {}, "logo")], { thumbnail: "logo" });
        expect(borrowDetails([ev(0, 30, "A")], [logo]).events[0]!.thumbnail).toBeNull();
        const same = ["A", "B", "C"].map((t, i) => ev(i * 30, i * 30 + 30, t, {}, "generic"));
        expect(picture(ev(0, 30, "A"), ...same)).toBeNull();
    });
});

describe("buildShell", () => {
    const day = 24 * 60;
    const shell: Shell = { id: "x", name: "X", mode: "whole", locked: false, sources: [] };
    // Jay's case: 14 days without pictures, and 7 days with them starting 2 minutes later.
    const long = ch(
        Array.from({ length: 14 * 24 }, (_, i) => ev(i * 60, i * 60 + 60, `Show ${i}`, { shortDesc: "d" })),
    );
    const pictures = ch(
        Array.from({ length: 7 * 24 }, (_, i) => ev(i * 60 + 2, i * 60 + 62, `Show ${i}`, {}, `${i}.jpg`)),
    );
    const sources = [
        { label: "Pictures", channel: pictures },
        { label: "Long", channel: long },
    ];
    it.each(["whole", "blended"] as const)("%s: 14 days from one source, pictures for 7 from the other", (mode) => {
        const { channel, result } = buildShell({ ...shell, mode }, sources, now);
        expect(result.best).toBe("Long");
        expect(channel!.events).toHaveLength(14 * 24);
        expect(channel!.events.filter((e) => e.thumbnail)).toHaveLength(7 * 24);
        expect(channel!.events[5]).toMatchObject({ startTime: at(300), thumbnail: "5.jpg" });
        expect(Date.parse(channel!.events.at(-1)!.endTime)).toBe(now + 14 * day * 60_000);
        expect(result.sources[0]).toMatchObject({ used: false, borrowed: 168, borrowedPictures: 168 });
        expect(result.sources[1]!.borrowed).toBeUndefined();
    });
    it("borrow: false leaves the guide as it was", () => {
        const { channel, result } = buildShell({ ...shell, borrow: false }, sources, now);
        expect(channel!.events.some((e) => e.thumbnail)).toBe(false);
        expect(result.sources[0]!.borrowed).toBeUndefined();
    });
});
