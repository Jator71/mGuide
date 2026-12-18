import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

process.env["DATA_DIR"] = mkdtempSync(join(tmpdir(), "mguide-xmlimport-"));
const { deleteShell, safeXmlName, saveXmltvFile, shellsFromXmltv } = await import("./xmlimport.js");
const { parseShells, serializeShells } = await import("./shellstore.js");
type Shell = import("../shells.js").Shell;

const xml = `<?xml version="1.0"?><tv>
<channel id="BBCNews.uk"><display-name>BBC News HD</display-name><display-name>501</display-name><icon src="https://x/bbc.png"/></channel>
<channel id="cnn"><display-name>CNN</display-name><display-name>202</display-name></channel>
<channel id="empty.1"><display-name>Nothing On</display-name></channel>
<channel id="bad id!"><display-name>Weird &amp; Co</display-name></channel>
<programme start="20261218120000 +0000" stop="20261218130000 +0000" channel="BBCNews.uk"><title>News</title></programme>
<programme start="20261218120000 +0000" stop="20261218130000 +0000" channel="cnn"><title>CNN</title></programme>
<programme start="20261218120000 +0000" stop="20261218130000 +0000" channel="bad id!"><title>W</title></programme>
</tv>`;

const existing: Shell[] = [
    { id: "cnn_main", name: "CNN", mode: "whole", locked: false, sources: [{ lineup: "Cable", channel: "CNN" }] },
];

describe("shellsFromXmltv", () => {
    it("points new shells at a lineup when the guide was added as one", () => {
        const r = shellsFromXmltv(xml, { lineup: "My EPG" }, existing, { active: true, skipEmpty: true });
        expect(r.shells.find((s) => s.name === "BBC News HD")!.sources).toEqual([
            { lineup: "My EPG", channel: "BBCNews.uk" },
        ]);
        // A lineup source with the same channel ID but a different lineup is still a new source.
        expect(r.linked).toEqual(["CNN"]);
        const again = shellsFromXmltv(xml, { lineup: "my epg" }, r.shells, { active: true, skipEmpty: true });
        expect(again.created).toHaveLength(0);
        expect(again.linked).toHaveLength(0);
    });

    it("reads an uploaded guide back from its saved file path", async () => {
        const { readXmltvBytes, fetchXmltvChannels } = await import("../fast.js");
        const path = saveXmltvFile("Upload.xml", xml);
        expect(new TextDecoder().decode(await readXmltvBytes(path))).toContain("BBCNews.uk");
        expect((await fetchXmltvChannels(path)).map((c) => c.id)).toContain("cnn");
        await expect(readXmltvBytes("relative/path.xml")).rejects.toThrow(/not found/);
    });

    it("creates pre-filled shells and links channels that match an existing shell", () => {
        const r = shellsFromXmltv(xml, { file: "/data/xmltv/epg.xml" }, existing, { active: true, skipEmpty: true });
        expect(r.channels).toBe(4);
        expect(r.created).toEqual(["BBC News HD", "Weird & Co"]);
        expect(r.linked).toEqual(["CNN"]);
        expect(r.skipped).toEqual(["Nothing On (no programmes)"]);
        const bbc = r.shells.find((s) => s.name === "BBC News HD")!;
        expect(bbc).toMatchObject({
            id: "BBCNews.uk",
            number: "501",
            icon: "https://x/bbc.png",
            mode: "whole",
            sources: [{ file: "/data/xmltv/epg.xml", channel: "BBCNews.uk" }],
        });
        expect(bbc.active).toBeUndefined();
        // Not a valid shell ID, so it's set on the next build.
        expect(r.shells.find((s) => s.name === "Weird & Co")!.id).toBe("");
        const cnn = r.shells.find((s) => s.id === "cnn_main")!;
        expect(cnn.sources).toHaveLength(2);
        expect(cnn.number).toBe("202");
        // The caller's list isn't changed.
        expect(existing[0]!.sources).toHaveLength(1);
        // The result saves and loads back.
        expect(parseShells(serializeShells(r.shells)).shells).toHaveLength(3);
    });

    it("can make shells inactive, keep empty channels, and doesn't add the same source twice", () => {
        const first = shellsFromXmltv(xml, { url: "https://x/epg.xml.gz" }, [], { active: false, skipEmpty: false });
        expect(first.created).toHaveLength(4);
        expect(first.shells.every((s) => s.active === false)).toBe(true);
        const again = shellsFromXmltv(xml, { url: "https://x/epg.xml.gz" }, first.shells, {
            active: false,
            skipEmpty: false,
        });
        expect(again.created).toHaveLength(0);
        expect(again.linked).toHaveLength(0);
        expect(again.shells).toHaveLength(4);
    });

    it("leaves locked shells alone", () => {
        const locked = [{ ...existing[0]!, locked: true }];
        const r = shellsFromXmltv(xml, { file: "/f.xml" }, locked, { active: true, skipEmpty: true });
        expect(r.skipped).toContain("CNN (CNN is locked)");
        expect(r.shells[0]!.sources).toHaveLength(1);
    });
});

describe("uploaded XMLTV files", () => {
    it("get a safe name in the data folder", () => {
        expect(safeXmlName("My EPG (1).xml.gz")).toBe("my_epg_1.xml");
        expect(safeXmlName("../../etc/passwd")).toBe("passwd.xml");
        const path = saveXmltvFile("guide.xml", xml);
        expect(path).toBe(join(process.env["DATA_DIR"]!, "xmltv", "guide.xml"));
        expect(existsSync(path) && readFileSync(path, "utf-8")).toBe(xml);
    });
});

describe("deleteShell", () => {
    const list: Shell[] = [
        ...existing,
        { id: "", name: "New One", mode: "whole", locked: false, sources: [] },
        { id: "keep", name: "Keep", mode: "whole", locked: true, sources: [] },
    ];
    it("removes by ID, or by name when there's no ID yet", () => {
        expect(deleteShell(list, { id: "cnn_main" }).shells.map((s) => s.name)).toEqual(["New One", "Keep"]);
        expect(deleteShell(list, { name: "new one" }).shells.map((s) => s.name)).toEqual(["CNN", "Keep"]);
    });
    it("refuses locked or unknown shells", () => {
        expect(deleteShell(list, { id: "keep" }).error).toMatch(/locked/);
        expect(deleteShell(list, { id: "nope" }).error).toBeTruthy();
    });
});
