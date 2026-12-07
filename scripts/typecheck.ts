// Typecheck gate for CI.
//
// Scoped to src/ on purpose. scripts/gen-map-data.ts carries 19 pre-existing
// strict-null errors that have nothing to do with the server, and blocking every
// PR on them is how a typecheck gate ends up never being added at all. src/ is
// clean today, so this starts green and stays green; widen the scope once the
// scripts/ backlog is cleared.
//
// `bun check` (Bun's built-in type checker, the same diagnostics as tsc)
// exits non-zero for errors anywhere in the project, so its exit code cannot
// be the verdict here — the src/-scoped diagnostic lines are. It exits 1 both
// for type errors and when it cannot check at all (missing or broken
// tsconfig.json), so the output tells those apart: a run that failed for a
// type error prints `file(line,col): error TS…` lines for source files, and
// anything else must fail loudly rather than pass silently.

const proc = Bun.spawn(
    // --all: above 50 errors bun check groups identical ones, which could fold
    // a src/ line into a group headed by a file elsewhere. process.execPath is
    // the Bun running this script, so PATH does not matter.
    [process.execPath, "check", "--no-pretty", "--all", "--no-script"],
    { stdout: "pipe", stderr: "pipe" },
);
const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
]);
const exitCode = await proc.exited;
const output = stdout + stderr;
const lines = output.split("\n").filter((line) => line.trim() !== "");

const DIAGNOSTIC = /^[^\s(]+\(\d+,\d+\): error TS\d+:/;
const ranAndFoundErrors =
    exitCode === 1 &&
    lines.some((line) => DIAGNOSTIC.test(line)) &&
    !lines.some(
        (line) =>
            line.startsWith("error TS") || /tsconfig[^/(]*\.json\(/.test(line),
    );
if (exitCode !== 0 && !ranAndFoundErrors) {
    console.error(`bun check failed to run (exit ${exitCode}):\n${output}`);
    process.exit(1);
}

const srcErrors = lines.filter((line) => line.startsWith("src/"));

if (srcErrors.length > 0) {
    console.error(`Type errors in src/ (${srcErrors.length}):\n`);
    for (const line of srcErrors) console.error(`  ${line}`);
    process.exit(1);
}

console.log("src/ typechecks clean");
