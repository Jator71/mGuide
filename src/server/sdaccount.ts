/**
 * The Schedules Direct account, in its own file: settings.json goes to the admin page and into exports, and the
 * account must not.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SdAccount } from "../schedulesdirect.js";
import { dataDir, ensureDirs } from "./store.js";

const accountFile = join(dataDir, "schedulesdirect.json");

export function loadSdAccount(): SdAccount | undefined {
    if (!existsSync(accountFile)) return undefined;
    try {
        const { username, passwordHash } = JSON.parse(readFileSync(accountFile, "utf-8")) as Partial<SdAccount>;
        return username && passwordHash ? { username, passwordHash } : undefined;
    } catch {
        return undefined;
    }
}

export function requireSdAccount(): SdAccount {
    const account = loadSdAccount();
    if (!account)
        throw new Error("Not signed in to Schedules Direct. Under Add a lineup, pick Schedules Direct and sign in.");
    return account;
}

export function saveSdAccount(account: SdAccount): void {
    ensureDirs();
    // Only the server's own user may read it.
    writeFileSync(`${accountFile}.tmp`, JSON.stringify(account, null, 2), { mode: 0o600 });
    renameSync(`${accountFile}.tmp`, accountFile);
}

export function deleteSdAccount(): void {
    rmSync(accountFile, { force: true });
}
