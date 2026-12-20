import { test, expect } from "bun:test";
import { TokenCache } from "./token-cache.js";

const FAR = 10_000_000;

test("an entry lasts the TTL and no longer", () => {
    const cache = new TokenCache(1_000);
    cache.remember("t", "u", FAR, cache.epoch, 0);
    expect(cache.get("t", 999)).toBe("u");
    expect(cache.get("t", 1_000)).toBeUndefined();
    expect(cache.size).toBe(0);
});

test("reads do not extend an entry", () => {
    const cache = new TokenCache(1_000);
    cache.remember("t", "u", FAR, cache.epoch, 0);
    for (let now = 0; now < 1_000; now += 100) cache.get("t", now);
    expect(cache.get("t", 1_000)).toBeUndefined();
});

test("an entry never outlives the token's own expiry", () => {
    const cache = new TokenCache(1_000);
    cache.remember("t", "u", 300, cache.epoch, 0);
    expect(cache.get("t", 299)).toBe("u");
    expect(cache.get("t", 300)).toBeUndefined();
});

test("an unreadable expiry is not cached", () => {
    const cache = new TokenCache();
    cache.remember("t", "u", NaN, cache.epoch);
    expect(cache.size).toBe(0);
});

test("a clock set back does not stretch an entry", () => {
    const cache = new TokenCache(1_000);
    cache.remember("t", "u", FAR, cache.epoch, 5_000);
    expect(cache.get("t", 4_000)).toBeUndefined();
});

test("forgetUser drops all of that user's tokens and only theirs", () => {
    const cache = new TokenCache();
    cache.remember("a2", "a", Date.now() + FAR, cache.epoch);
    cache.remember("a3", "a", Date.now() + FAR, cache.epoch);
    cache.remember("b1", "b", Date.now() + FAR, cache.epoch);
    cache.forgetUser("a");
    expect(cache.get("a2")).toBeUndefined();
    expect(cache.get("a3")).toBeUndefined();
    expect(cache.get("b1")).toBe("b");
});

test("a lookup started before forgetUser is not stored", () => {
    const cache = new TokenCache();
    const epoch = cache.epoch;
    cache.forgetUser("u");
    cache.remember("t", "u", Date.now() + FAR, epoch);
    expect(cache.size).toBe(0);
});

test("the size is bounded, oldest out first", () => {
    const cache = new TokenCache(1_000, 2);
    for (const t of ["1", "2", "3"])
        cache.remember(t, "u", FAR, cache.epoch, 0);
    expect(cache.size).toBe(2);
    expect(cache.get("1", 1)).toBeUndefined();
    expect(cache.get("3", 1)).toBe("u");
});

test("sweep drops only dead entries", () => {
    const cache = new TokenCache(1_000);
    cache.remember("old", "u", FAR, cache.epoch, 0);
    cache.remember("new", "u", FAR, cache.epoch, 900);
    cache.sweep(1_000);
    expect(cache.size).toBe(1);
    expect(cache.get("new", 1_000)).toBe("u");
});
