/**
 * Runs guide builds in a process of their own. A build works for many seconds without a break, and in the
 * server's own process no page could load during that time.
 */
import { join } from "node:path";
import type { LineupState, RunStatus } from "./runner.js";
import { saveShellIds } from "./shellstore.js";
import type { Settings } from "./store.js";

export type BuildResult = Omit<RunStatus, "running" | "lastStart">;

/** What the server asks the build process for. */
export interface BuildJob {
    settings: Settings;
    states: Record<string, LineupState>;
    force: boolean;
    cacheOnly: boolean;
    only?: string;
    /** Forget downloads kept in memory: an uploaded guide was replaced. */
    forget: boolean;
}

/** What the build process answers: log lines and new shell IDs on the way, then the result or an error. */
export type BuildMessage =
    | { type: "log"; level: "log" | "warn" | "error"; text: string }
    | { type: "ids"; ids: Array<{ name: string; id: string }> }
    | { type: "done"; result: BuildResult }
    | { type: "failed"; message: string };

interface Waiting {
    resolve: (result: BuildResult) => void;
    reject: (error: Error) => void;
}

// guidebuild.ts from the source, guidebuild.js beside server.js in the image.
const program = join(import.meta.dir, import.meta.path.endsWith(".ts") ? "guidebuild.ts" : "guidebuild.js");

let child: Bun.Subprocess | undefined;
let waiting: Waiting | undefined;

/** Starts the process. It stays for later builds, which then reuse sign-ins and keep to each service's pace. */
function start(): Bun.Subprocess {
    const started = Bun.spawn([process.execPath, program], {
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
        ipc(message: BuildMessage) {
            if (message.type === "log") console[message.level](message.text);
            else if (message.type === "ids") saveShellIds(message.ids);
            else {
                const done = waiting;
                waiting = undefined;
                if (message.type === "done") done?.resolve(message.result);
                else done?.reject(new Error(message.message));
            }
        },
        onExit(_process, code, signal) {
            child = undefined;
            waiting?.reject(
                new Error(
                    `The guide build stopped before it was done (${signal ? `signal ${signal}` : `code ${code}`})`,
                ),
            );
            waiting = undefined;
        },
    });
    return started;
}

/** Builds the guide. The server starts one build at a time. */
export function buildGuide(job: BuildJob): Promise<BuildResult> {
    if (waiting) return Promise.reject(new Error("A guide build is already running"));
    return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        try {
            child ??= start();
            child.send(job);
        } catch (error) {
            waiting = undefined;
            reject(error instanceof Error ? error : new Error(String(error)));
        }
    });
}
