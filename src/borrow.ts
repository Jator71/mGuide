/**
 * Filling in details a shell's programmes lack (pictures first of all) from its other sources.
 *
 * Only empty fields are filled, and only from a programme that is clearly the same one: the same title at
 * (nearly) the same time, with nothing that says it is another episode or film. When in doubt nothing is
 * borrowed, because a wrong picture is worse than none.
 */
import type { Channel, Event } from "./tvlistings.js";

/** Two listings of one programme may start this many minutes apart. */
export const maxStartDifferenceMinutes = 10;
/** They must also overlap for this share of the longer one, so back-to-back episodes don't get mixed up. */
export const minOverlap = 0.75;
/** A picture used for this many different titles is a channel's stand-in, not a picture of the programme. */
export const standInTitles = 3;

const text = (value: string | number | null | undefined) => (value ?? "").toString().trim();

/** Letters and digits only, so case, accents and punctuation don't matter. */
const plain = (value: string) =>
    value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^\p{L}\p{N}]+/gu, "");

/** Marks some guides add to a title: a small raised "New" or "Live", "(New)", "(2019)", "Live: ". */
const titleMarks = [
    /[\s\u02b0-\u02ff\u1d2c-\u1d6a\u1d9b-\u1dbf\u2071\u207f\u2c7d]*[\u02b0-\u02ff\u1d2c-\u1d6a\u1d9b-\u1dbf\u2071\u207f\u2c7d]$/u,
    /\s*[([](?:new|live|repeat|(?:19|20)\d\d)[)\]]$/i,
    /^(?:new|live):\s+/i,
];

/** What two spellings of the same title have in common: "The Daily Show (New)" -> "dailyshow". */
export function titleKey(title: string | null | undefined): string {
    let name = text(title);
    for (let before = ""; before !== name; ) {
        before = name;
        for (const mark of titleMarks) name = name.replace(mark, "").trim() || name;
    }
    return plain(name.replace(/^the\s+(?=\S)/i, ""));
}

/** Gracenote's programme ID, which Schedules Direct uses too, when it names one episode, film or game. */
const exactId = (e: Event) => (/^(EP|MV|SP)\d{12}$/.test(text(e.program.id)) ? e.program.id : "");

const isMovie = (e: Event) =>
    /^MV/.test(text(e.program.id)) || (e.program.genres ?? []).some((g) => /^(movies?|films?)$/i.test(g.trim()));

const yearOf = (e: Event) =>
    Number(/[([]((?:19|20)\d\d)[)\]]/.exec(text(e.program.title))?.[1] ?? (text(e.program.releaseYear) || NaN));

/** True when the two entries name different episodes or films. Anything they agree on settles it as the same. */
export function namesAnother(a: Event, b: Event): boolean {
    const checks: boolean[] = [];
    const idA = exactId(a);
    const idB = exactId(b);
    if (idA && idB) checks.push(idA === idB);

    const [p, q] = [a.program, b.program];
    if (text(p.season) && text(q.season) && text(p.episode) && text(q.episode))
        checks.push(Number(p.season) === Number(q.season) && Number(p.episode) === Number(q.episode));

    const nameA = plain(text(p.episodeTitle));
    const nameB = plain(text(q.episodeTitle));
    if (nameA && nameB) checks.push(nameA === nameB);

    // A series' year can be its first or this episode's, so years only tell films apart.
    if (isMovie(a) || isMovie(b)) {
        const apart = Math.abs(yearOf(a) - yearOf(b));
        if (apart > 1) return true;
    }
    return checks.length > 0 && !checks.includes(true);
}

/** Copy of `event` with its empty fields filled from `from`, or undefined when there was nothing to add. */
function fillDetails(event: Event, from: Event, picture: string | null): Event | undefined {
    const p = event.program;
    const q = from.program;
    const add: Partial<Event> = {};
    const details: Partial<Event["program"]> = {};
    if (!text(event.thumbnail) && picture) add.thumbnail = picture;
    if (!text(event.rating) && text(from.rating)) add.rating = from.rating;
    if (!text(p.shortDesc) && text(q.shortDesc)) details.shortDesc = q.shortDesc;
    if (!text(p.episodeTitle) && text(q.episodeTitle)) details.episodeTitle = q.episodeTitle;
    // Season and episode belong together: never one guide's season with another's episode.
    const same = (x: string | null, y: string | null) => !text(x) || (text(y) !== "" && Number(x) === Number(y));
    if (same(p.season, q.season) && same(p.episode, q.episode)) {
        if (!text(p.season) && text(q.season)) details.season = q.season;
        if (!text(p.episode) && text(q.episode)) details.episode = q.episode;
    }
    if (!p.genres?.length && q.genres?.length) details.genres = q.genres;
    if (!text(p.releaseYear) && text(q.releaseYear)) details.releaseYear = q.releaseYear;
    if (!text(p.originalAirDate) && !text(p.episodeAirDate)) {
        if (text(q.originalAirDate)) details.originalAirDate = q.originalAirDate;
        if (text(q.episodeAirDate)) details.episodeAirDate = q.episodeAirDate;
    }
    const more = Object.keys(details).length > 0;
    if (!more && Object.keys(add).length === 0) return undefined;
    // Sources share their programme objects between airings and shells, so they are never changed in place.
    return { ...event, ...add, ...(more ? { program: { ...p, ...details } } : {}) };
}

const slotMs = maxStartDifferenceMinutes * 60_000;

/** Finds the programme in one source that is the same as a given one. */
function finder(events: Event[]): (event: Event) => Event | undefined {
    const slots = new Map<number, Array<{ event: Event; start: number; end: number; key: string }>>();
    for (const event of events) {
        const start = Date.parse(event.startTime);
        const end = Date.parse(event.endTime);
        const key = titleKey(event.program?.title);
        if (!(end > start) || !key) continue;
        const slot = Math.floor(start / slotMs);
        slots.set(slot, [...(slots.get(slot) ?? []), { event, start, end, key }]);
    }
    return (event) => {
        const start = Date.parse(event.startTime);
        const end = Date.parse(event.endTime);
        const key = titleKey(event.program?.title);
        if (!(end > start) || !key) return undefined;
        const slot = Math.floor(start / slotMs);
        const id = exactId(event);
        const hit = [slot - 1, slot, slot + 1]
            .flatMap((s) => slots.get(s) ?? [])
            .filter((o) => {
                if (Math.abs(o.start - start) > slotMs) return false;
                const overlap = Math.min(o.end, end) - Math.max(o.start, start);
                if (overlap < minOverlap * Math.max(o.end - o.start, end - start)) return false;
                return o.key === key || (id !== "" && id === exactId(o.event));
            })
            .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start))[0];
        return hit && !namesAnother(event, hit.event) ? hit.event : undefined;
    };
}

/** The pictures in a source that really show a programme: not its logo, nor one used for many titles. */
function realPictures(channel: Channel): (event: Event) => string | null {
    const titles = new Map<string, Set<string>>();
    for (const e of channel.events) {
        const picture = text(e.thumbnail);
        if (picture) titles.set(picture, (titles.get(picture) ?? new Set()).add(titleKey(e.program?.title)));
    }
    return (event) => {
        const picture = text(event.thumbnail);
        if (!picture || picture === text(channel.thumbnail)) return null;
        return titles.get(picture)!.size < standInTitles ? picture : null;
    };
}

export interface Borrowed {
    /** Programmes that got at least one detail from this source. */
    programmes: number;
    /** How many of those got a picture. */
    pictures: number;
}

/**
 * Fills empty details in `events` from `lenders`, best source first. Times, titles and everything already
 * there stay as they are. Returns new events, and what each lender added (in the same order).
 */
export function borrowDetails(events: Event[], lenders: Channel[]): { events: Event[]; borrowed: Borrowed[] } {
    const borrowed: Borrowed[] = [];
    let out = events;
    for (const lender of lenders) {
        const find = finder(lender.events);
        const pictureOf = realPictures(lender);
        const count: Borrowed = { programmes: 0, pictures: 0 };
        out = out.map((event) => {
            const match = find(event);
            const filled = match && fillDetails(event, match, pictureOf(match));
            if (!filled) return event;
            count.programmes++;
            if (filled.thumbnail !== event.thumbnail) count.pictures++;
            return filled;
        });
        borrowed.push(count);
    }
    return { events: out, borrowed };
}
