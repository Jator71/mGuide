/** The real server with its build process, under Bun as in the image (the other tests run under Node). */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "mguide-build-"));
const guide = (title: string) => {
    const at = (hours: number) =>
        new Date(Date.now() + hours * 3600_000).toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
    return `<tv><channel id="c1"><display-name>One</display-name></channel><programme start="${at(-1)}" stop="${at(5)}" channel="c1"><title>${title}</title></programme></tv>`;
};
let server: ChildProcess;
let base = "";

interface State {
    status: { running: boolean; lastOk?: boolean; lastMessage?: string; shells?: unknown };
    log: string[];
}
const state = async () => (await (await fetch(`${base}/api/state`)).json()) as State;
async function build(): Promise<State> {
    await fetch(`${base}/api/run`, { method: "POST" });
    for (;;) {
        const now = await state();
        if (!now.status.running) return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

beforeAll(async () => {
    const port = await new Promise<number>((resolve) => {
        const probe = createServer().listen(0, () => {
            const { port } = probe.address() as { port: number };
            probe.close(() => resolve(port));
        });
    });
    base = `http://127.0.0.1:${port}`;
    writeFileSync(join(dir, "up.xml"), guide("First"));
    writeFileSync(
        join(dir, "shells.yml"),
        "shells:\n  - name: My Shell\n    sources:\n      - { lineup: Up, channel: c1 }\n",
    );
    const lineup = { id: "up", name: "Up", source: "xmltv", url: join(dir, "up.xml"), enabled: true, selected: ["c1"] };
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ lineups: [lineup] }));
    writeFileSync(join(dir, "status.json"), JSON.stringify({ results: [] }));
    server = spawn("bun", [join(import.meta.dirname, "main.ts")], {
        env: { ...process.env, DATA_DIR: dir, PORT: String(port), UPDATE_CHECK: "false" },
        stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
        if (
            await fetch(`${base}/healthz`).then(
                () => true,
                () => false,
            )
        )
            return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("the server didn't start");
}, 15_000);
afterAll(() => void server?.kill());

describe("the build process", () => {
    it("writes the guide, hands over its log and result, and saves new shell IDs", async () => {
        const done = await build();
        expect(done.status.lastMessage).toContain("1 of 1 shell(s) built");
        expect(done.status.lastOk).toBe(true);
        expect(done.log.join("\n")).toContain("Merged guide: 1 channel(s)");
        expect(readFileSync(join(dir, "output", "guide.xml"), "utf-8")).toContain("<title>First</title>");
        expect(readFileSync(join(dir, "shells.yml"), "utf-8")).toContain("id: my_shell");
        // The scores come with the shells, not with the state the page asks for every 5 seconds.
        expect(done.status.shells).toBeUndefined();
        const shells = (await (await fetch(`${base}/api/shells`)).json()) as { results: Array<{ id: string }> };
        expect(shells.results.map((r) => r.id)).toEqual(["my_shell"]);
    }, 15_000);

    it("says so when it is stopped halfway, and a new one takes over", async () => {
        // A lineup that never answers keeps the build going until its process is stopped.
        const hole = createServer().listen(0);
        const { port } = hole.address() as { port: number };
        const body = JSON.stringify({
            source: "xmltv",
            name: "Hole",
            url: `http://127.0.0.1:${port}/`,
            selected: ["x"],
        });
        const added = await fetch(`${base}/api/lineups`, { method: "POST", body });
        const { lineup } = (await added.json()) as { lineup: { id: string } };
        const building = build();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect((await fetch(`${base}/healthz`)).status).toBe(200);
        const builders = readFileSync(`/proc/${server.pid}/task/${server.pid}/children`, "utf-8").trim().split(" ");
        for (const pid of builders) process.kill(Number(pid), "SIGKILL");
        const stopped = await building;
        expect(stopped.status.lastOk).toBe(false);
        expect(stopped.status.lastMessage).toContain("stopped before it was done");
        hole.close();
        await fetch(`${base}/api/lineups/${lineup.id}`, { method: "DELETE" });
        expect((await build()).status.lastOk).toBe(true);
    }, 15_000);
});
