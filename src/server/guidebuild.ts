/** The process that builds guides; see buildprocess.ts. */
import { clearFastCache } from "../fast.js";
import type { BuildJob, BuildMessage } from "./buildprocess.js";
import { runGuide } from "./runner.js";

const tell = (message: BuildMessage) => process.send?.(message);

// The server prints the lines, so they are in the container's log and on the admin page, in order.
for (const level of ["log", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => {
        const text = args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ");
        tell({ type: "log", level, text });
    };
}

process.on("message", (job: BuildJob) => {
    void (async () => {
        try {
            if (job.forget) clearFastCache();
            const result = await runGuide(
                job.settings,
                job.states,
                job.force,
                Date.now(),
                job.cacheOnly,
                job.only,
                (ids) => tell({ type: "ids", ids }),
            );
            tell({ type: "done", result });
        } catch (error) {
            tell({ type: "failed", message: error instanceof Error ? error.message : String(error) });
        }
    })();
});
// Without the server there is nobody to build for.
process.on("disconnect", () => process.exit(0));
