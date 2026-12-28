import { describe, expect, test } from "bun:test";
import {
    NUTRIENT_COVERAGE,
    SERVER_INSTRUCTIONS,
    buildServerInstructions,
} from "../constants.js";
import { ERAS, appFor, db, rpc, withHttpClient } from "../test-harness.js";
import {
    CORE_TOOLS,
    TOOL_GROUPS,
    TOOL_GROUP_NAMES,
    parseToolGroups,
    registrationForGroups,
    type ToolGroup,
} from "../tool-groups.js";

const URL_BASE = "http://test.local/mcp";

const toolsOf = (groups: readonly ToolGroup[]) =>
    [...CORE_TOOLS, ...groups.flatMap((g) => TOOL_GROUPS[g].tools)].sort();

// Every one- and two-group selection: enough to catch an instruction line shown
// to a connection without the tools it names.
const SELECTIONS: ToolGroup[][] = TOOL_GROUP_NAMES.flatMap((a, i) => [
    [a],
    ...TOOL_GROUP_NAMES.slice(i + 1).map((b) => [a, b]),
]);

export function registerToolGroupSuites(): void {
    describe("tool groups (/mcp?tools=…)", () => {
        test("every registered tool is in exactly one group", async () => {
            await withHttpClient("u1", "legacy", async (client) => {
                const { tools } = await client.listTools();
                const grouped = toolsOf(TOOL_GROUP_NAMES);
                expect(new Set(grouped).size).toBe(grouped.length);
                expect(grouped).toEqual(tools.map((t) => t.name).sort());
            });
        });

        test("every group resource is registered, and every resource is in a group", async () => {
            await withHttpClient("u1", "legacy", async (client) => {
                const { resources } = await client.listResources();
                const grouped = new Set(
                    TOOL_GROUP_NAMES.flatMap((g) => TOOL_GROUPS[g].resources),
                );
                expect([...grouped].sort()).toEqual(
                    resources.map((r) => r.name).sort(),
                );
            });
        });

        test.each(TOOL_GROUP_NAMES.map((g) => [g] as const))(
            "%s lists its own tools and the core ones, with every widget they link",
            async (group) => {
                await withHttpClient(
                    "u1",
                    "legacy",
                    async (client) => {
                        const { tools } = await client.listTools();
                        expect(tools.map((t) => t.name).sort()).toEqual(
                            toolsOf([group]),
                        );
                        const linked = tools.flatMap((t) => {
                            const ui = t._meta?.ui as
                                { resourceUri?: string } | undefined;
                            return ui?.resourceUri ? [ui.resourceUri] : [];
                        });
                        if (linked.length === 0) return;
                        const { resources } = await client.listResources();
                        const uris = resources.map((r) => r.uri);
                        for (const uri of linked) expect(uris).toContain(uri);
                    },
                    {},
                    `?tools=${group}`,
                );
            },
        );

        test.each(ERAS)(
            "a subset serves the same tool definitions, and calls work (%p)",
            async (mode) => {
                const full = await withHttpClient("u1", mode, (c) =>
                    c.listTools(),
                );
                await withHttpClient(
                    "u1",
                    mode,
                    async (client) => {
                        const { tools } = await client.listTools();
                        expect(tools.map((t) => t.name).sort()).toEqual(
                            toolsOf(["meals", "water"]),
                        );
                        for (const t of tools) {
                            expect(t).toEqual(
                                full.tools.find((f) => f.name === t.name)!,
                            );
                        }
                        expect(client.getInstructions()).toBe(
                            buildServerInstructions(["meals", "water"]),
                        );
                        const r = await client.callTool({
                            name: "get_current_time",
                            arguments: {},
                        });
                        expect(r.isError).toBeFalsy();
                    },
                    {},
                    "?tools=water,meals",
                );
            },
        );

        test("a tool outside the chosen groups cannot be called", async () => {
            await withHttpClient(
                "u1",
                "legacy",
                async (client) => {
                    await expect(
                        client.callTool({ name: "get_profile", arguments: {} }),
                    ).resolves.toBeDefined();
                    await expect(
                        client.callTool({
                            name: "delete_account",
                            arguments: { confirm: true },
                        }),
                    ).rejects.toThrow(/delete_account/);
                },
                {},
                "?tools=water",
            );
        });

        test.each(["?tools=meals,watr", "?tools=", "?tools=,"])(
            "%s is refused with the valid names, before a server is built",
            async (query) => {
                const before = db.profileReads.length;
                const r = await rpc(
                    appFor("u1"),
                    { id: 1, method: "tools/list", params: {} },
                    {},
                    query,
                );
                expect(r.status).toBe(400);
                const body = (await r.json()) as {
                    error: { code: number; message: string };
                };
                expect(body.error.code).toBe(-32602);
                for (const g of TOOL_GROUP_NAMES)
                    expect(body.error.message).toContain(g);
                expect(db.profileReads.length).toBe(before);
            },
        );

        test("parseToolGroups", () => {
            const groups = (q: string) => {
                const r = parseToolGroups(URL_BASE + q);
                return r.ok ? r.groups : r.message;
            };
            expect(groups("")).toBeNull();
            expect(groups("?other=1")).toBeNull();
            expect(groups("?tools=water,meals")).toEqual(["meals", "water"]);
            expect(groups("?tools=Meals%2C%20WATER,")).toEqual([
                "meals",
                "water",
            ]);
            expect(groups("?tools=meals+water")).toEqual(["meals", "water"]);
            expect(groups("?tools=meals&tools=meals,water")).toEqual([
                "meals",
                "water",
            ]);
            expect(groups("?tools=constructor")).toContain('"constructor"');
            // What the caller sent is echoed, but only a little of it.
            expect(
                groups(
                    `?tools=${Array.from({ length: 50 }, (_, i) => `x${i}${"y".repeat(500)}`).join(",")}`,
                )!.length,
            ).toBeLessThan(600);
        });
    });

    describe("tool-group instructions", () => {
        const subsetNote = (groups: readonly ToolGroup[]) =>
            `This connection serves a subset of the server's tools, chosen in its URL: ${groups.join(", ")}.`;

        test("every group together reads like the full text", () => {
            const rest = buildServerInstructions(TOOL_GROUP_NAMES)
                .split("\n\n")
                .filter((p) => !p.startsWith(subsetNote(TOOL_GROUP_NAMES)));
            expect(rest.join("\n\n")).toBe(SERVER_INSTRUCTIONS);
            expect(SERVER_INSTRUCTIONS).not.toContain("serves a subset");
        });

        test("a subset says so right after the opening line", () => {
            for (const groups of SELECTIONS) {
                const second =
                    buildServerInstructions(groups).split("\n\n")[1]!;
                expect(second.startsWith(subsetNote(groups))).toBe(true);
                // Neither is rewritten per subset, so the note covers both.
                expect(second).toContain("descriptions and results may name");
            }
        });

        test("every group that records meals carries the nutrient rules", () => {
            for (const g of ["meals", "import", "saved", "plans"] as const)
                expect(buildServerInstructions([g])).toContain(
                    NUTRIENT_COVERAGE,
                );
            expect(buildServerInstructions(["water"])).not.toContain(
                NUTRIENT_COVERAGE,
            );
        });

        test("a barcode lookup is a write path only where log_meal is", () => {
            const path = "a barcode lookup that is then logged";
            expect(buildServerInstructions(["meals", "foods"])).toContain(path);
            expect(buildServerInstructions(["plans", "foods"])).not.toContain(
                path,
            );
        });

        test("the instructions name only registered tools", () => {
            const every = toolsOf(TOOL_GROUP_NAMES);
            for (const groups of SELECTIONS) {
                const { tools, instructions } = registrationForGroups(groups);
                const words = new Set(instructions!.match(/[a-z]+(_[a-z]+)+/g));
                const absent = every.filter(
                    (t) => words.has(t) && !tools.has(t),
                );
                expect({ groups, absent }).toEqual({ groups, absent: [] });
            }
        });
    });

    test("the group table in docs/tool-groups.md matches the groups", async () => {
        const doc = await Bun.file("./docs/tool-groups.md").text();
        for (const g of TOOL_GROUP_NAMES) {
            const row = doc
                .split("\n")
                .find((l) => new RegExp(`^\\| \`${g}\`\\s+\\|`).test(l));
            expect(row, g).toBeDefined();
            const names = [...row!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
            expect(names.slice(1)).toEqual([...TOOL_GROUPS[g].tools]);
        }
        const llms = await Bun.file("./public/llms.txt").text();
        expect(llms).toContain(
            `${TOOL_GROUP_NAMES.slice(0, -1).join(", ")} and ${TOOL_GROUP_NAMES.at(-1)}`,
        );
    });
}
