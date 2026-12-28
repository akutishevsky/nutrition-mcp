import { test, expect } from "bun:test";
import { join } from "node:path";

// The release version is written in three files and the Bun version in two.
// Nothing else ties the copies together, so a missed one would only show up
// after a release, or as CI testing a different Bun than production compiles
// with.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => Bun.file(join(ROOT, path)).text();

/** One place a version is written: a label for the failure message, and its value. */
type Pin = [where: string, version: string];

/** Every `version` in server.json: its own, and one per package if any are listed. */
function serverJsonPins(text: string): Pin[] {
    const server = JSON.parse(text) as {
        version?: string;
        packages?: { version?: string }[];
    };
    return [
        ["server.json version", server.version ?? "missing"],
        ...(server.packages ?? []).map((pkg, i): Pin => [
            `server.json packages[${i}].version`,
            pkg.version ?? "missing",
        ]),
    ];
}

/** Every match of `pattern`'s first group, or one "missing" pin so it cannot pass empty. */
function textPins(where: string, text: string, pattern: RegExp): Pin[] {
    const found = [...text.matchAll(pattern)].map((m): Pin => [where, m[1]!]);
    return found.length > 0 ? found : [[where, "missing"]];
}

const mcpPins = (text: string) =>
    textPins(
        "src/mcp.ts McpServer version",
        text,
        /name: "nutrition-mcp",\s*version: "([^"]+)"/g,
    );

const dockerfilePins = (text: string) =>
    textPins(
        "Dockerfile oven/bun tag",
        text,
        /^FROM\s+(?:--\S+\s+)*oven\/bun:(\S+)/gm,
    );

/** The pins that differ from the expected one, as readable lines. */
function mismatches([where, expected]: Pin, others: Pin[]): string[] {
    return others
        .filter(([, version]) => version !== expected)
        .map(([other, v]) => `${other} is ${v}, but ${where} is ${expected}`);
}

test("package.json, server.json and src/mcp.ts carry the same version", async () => {
    const pkg = JSON.parse(await read("package.json")) as { version: string };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(
        mismatches(
            ["package.json version", pkg.version],
            [
                ...serverJsonPins(await read("server.json")),
                ...mcpPins(await read("src/mcp.ts")),
            ],
        ),
    ).toEqual([]);
});

test(".bun-version matches the Bun image in the Dockerfile", async () => {
    const bun = (await read(".bun-version")).trim();
    expect(bun).toMatch(/^\d+\.\d+\.\d+$/);
    expect(
        mismatches(
            [".bun-version", bun],
            dockerfilePins(await read("Dockerfile")),
        ),
    ).toEqual([]);
});

test("a version that differs or is missing is reported", () => {
    const release: Pin = ["package.json version", "1.2.3"];
    expect(
        mismatches(
            release,
            serverJsonPins(
                '{"version":"1.2.2","packages":[{"version":"1.2.3"},{"version":"1.2.1"}]}',
            ),
        ),
    ).toEqual([
        "server.json version is 1.2.2, but package.json version is 1.2.3",
        "server.json packages[1].version is 1.2.1, but package.json version is 1.2.3",
    ]);
    expect(
        mismatches(
            release,
            mcpPins('name: "nutrition-mcp",\n    version: "1.2.4",'),
        ),
    ).toEqual([
        "src/mcp.ts McpServer version is 1.2.4, but package.json version is 1.2.3",
    ]);
    expect(mismatches(release, mcpPins("version: PKG_VERSION"))).toEqual([
        "src/mcp.ts McpServer version is missing, but package.json version is 1.2.3",
    ]);
    expect(
        mismatches(
            [".bun-version", "1.5.0"],
            dockerfilePins(
                "FROM oven/bun:1.5.0 AS base\nFROM --platform=linux/amd64 oven/bun:1.5.1-slim\n",
            ),
        ),
    ).toEqual([
        "Dockerfile oven/bun tag is 1.5.1-slim, but .bun-version is 1.5.0",
    ]);
});
