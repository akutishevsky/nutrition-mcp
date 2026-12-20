import { hashSecret } from "./token-hash.js";

// In-process cache of access token -> user id, in front of the oauth_tokens
// read every /mcp request makes. Most of those requests are protocol chatter
// (initialize, tools/list, notifications) arriving in bursts, so a short TTL
// keeps nearly all of the saving.
//
// Only a token the database said is valid is ever stored: an unknown token is
// always looked up, and an outage is never remembered as an answer.
//
// The price is revocation lag: a row removed by anything other than
// deleteAllUserData (by hand in SQL, say) keeps working for up to the TTL.
//
// Single-instance, like rate-limit.ts: forgetUser reaches only this process.
// With several instances a deleted account's token would stay accepted on the
// others for up to the TTL, so revisit this before scaling horizontally.
export const TOKEN_CACHE_TTL_MS = 60_000;
export const TOKEN_CACHE_MAX = 5_000;
const SWEEP_INTERVAL_MS = 5 * 60_000;

interface Entry {
    userId: string;
    cachedAt: number;
    expiresAt: number;
}

export class TokenCache {
    // Keyed by hashSecret(token), so raw credentials are not held in memory.
    private readonly entries = new Map<string, Entry>();
    private currentEpoch = 0;

    constructor(
        private readonly ttlMs = TOKEN_CACHE_TTL_MS,
        private readonly max = TOKEN_CACHE_MAX,
    ) {}

    /** Read before starting a lookup and passed to `remember` with its result,
     * so a lookup that a forgetUser overtook is not stored. */
    get epoch(): number {
        return this.currentEpoch;
    }

    get(token: string, now = Date.now()): string | undefined {
        const key = hashSecret(token);
        const e = this.entries.get(key);
        if (!e) return undefined;
        if (!this.isLive(e, now)) {
            this.entries.delete(key);
            return undefined;
        }
        return e.userId;
    }

    /** `rowExpiresAt` is the oauth_tokens row's own expiry in epoch ms: an
     * entry never outlives it. `now` is when the lookup started. */
    remember(
        token: string,
        userId: string,
        rowExpiresAt: number,
        epoch: number,
        now = Date.now(),
    ): void {
        if (epoch !== this.currentEpoch) return;
        if (!Number.isFinite(rowExpiresAt)) return;
        const key = hashSecret(token);
        this.entries.delete(key);
        while (this.entries.size >= this.max) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            this.entries.delete(oldest);
        }
        this.entries.set(key, {
            userId,
            cachedAt: now,
            expiresAt: Math.min(now + this.ttlMs, rowExpiresAt),
        });
    }

    /** Drops every token of a user whose access was revoked, and voids the
     * lookups in flight: one may have read the row just before it went. */
    forgetUser(userId: string): void {
        this.currentEpoch++;
        for (const [key, e] of this.entries) {
            if (e.userId === userId) this.entries.delete(key);
        }
    }

    sweep(now = Date.now()): void {
        for (const [key, e] of this.entries) {
            if (!this.isLive(e, now)) this.entries.delete(key);
        }
    }

    clear(): void {
        this.currentEpoch++;
        this.entries.clear();
    }

    get size(): number {
        return this.entries.size;
    }

    // A clock set back must not stretch an entry's life, hence cachedAt.
    private isLive(e: Entry, now: number): boolean {
        return now < e.expiresAt && now >= e.cachedAt;
    }
}

export const tokenCache = new TokenCache();

setInterval(() => tokenCache.sweep(), SWEEP_INTERVAL_MS).unref();
