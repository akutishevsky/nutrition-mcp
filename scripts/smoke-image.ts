// Boots the production Docker image and checks that it serves the site.
//
//   bun scripts/smoke-image.ts <image>       run the image, check it, remove it
//   bun scripts/smoke-image.ts --url <base>  check a server that already runs
//                                            (started with the same fake env)
//
// The tests drive the sources, so nothing else notices when the image itself is
// broken: the ahead-of-time compiled binary, the files it embeds, and the ones
// it reads from ./public and ./src at runtime. The database is fake, so only
// routes that do not need one are expected to succeed.

// Everything the server refuses to boot or serve without. Port 9 (discard) on
// the container's own loopback: nothing listens there, so every database call
// fails at once and none can leave the container.
const FAKE_ENV = {
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_SECRET_KEY: "smoke-test-not-a-real-key",
};

const CONTAINER_PORT = 8080;
const BOOT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;
const DOCKER_TIMEOUT_MS = 60_000;

function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

// ---------- HTTP checks ----------

function assert(condition: boolean, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

async function request(
    base: string,
    path: string,
    init: RequestInit = {},
): Promise<{ res: Response; body: string }> {
    const res = await fetch(base + path, {
        // A page that starts redirecting should fail, not be followed.
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...init,
    });
    return { res, body: await res.text() };
}

async function expectOk(base: string, path: string, type: string) {
    const { res, body } = await request(base, path);
    assert(
        res.status === 200,
        `expected 200, got ${res.status}: ${body.slice(0, 200)}`,
    );
    const got = res.headers.get("content-type") ?? "none";
    assert(got.startsWith(type), `expected ${type}, got ${got}`);
    assert(body.length > 0, "empty body");
    return { res, body };
}

async function expectPage(base: string, path: string): Promise<string> {
    const { body } = await expectOk(base, path, "text/html");
    assert(/<html[\s>]/i.test(body), "body is not an HTML document");
    return body;
}

// The pages link `/site.js?v=<hash of its bytes>`. The server answers no-store
// when that hash is not the file it holds, which in the image means the binary
// was compiled before the last step that rewrote public/ (see the Dockerfile).
async function expectVersionedAsset(base: string, name: string, type: string) {
    const page = await expectPage(base, "/");
    const link = page.match(
        new RegExp(`(?:href|src)="(/${name}\\?v=[0-9a-f]+)"`),
    )?.[1];
    assert(link !== undefined, `the landing page does not link /${name}?v=…`);
    const { res } = await expectOk(base, link, type);
    const cache = res.headers.get("cache-control");
    assert(
        cache !== null && !cache.includes("no-store"),
        `${link} is not the version the pages link (cache-control: ${cache})`,
    );
}

async function expectMcpChallenge(base: string) {
    const { res, body } = await request(base, "/mcp", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert(
        res.status === 401,
        `expected 401, got ${res.status}: ${body.slice(0, 200)}`,
    );
    const challenge = res.headers.get("www-authenticate") ?? "none";
    // MCP clients start sign-in from this URL.
    assert(
        /^Bearer resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/mcp"$/.test(
            challenge,
        ),
        `unexpected WWW-Authenticate: ${challenge}`,
    );
}

// With no database this must be a clean 503, not a crash or a hang. It also
// proves the image is not talking to a real one.
async function expectStatsUnavailable(base: string) {
    const { res, body } = await request(base, "/api/stats");
    assert(
        res.status === 503 && body.includes("stats_unavailable"),
        `expected 503 stats_unavailable, got ${res.status}: ${body.slice(0, 200)}`,
    );
}

const CHECKS: [string, (base: string) => Promise<unknown>][] = [
    [
        "GET /health",
        async (base) => {
            const { body } = await expectOk(base, "/health", "text/plain");
            assert(body === "ok", `expected "ok", got ${body.slice(0, 200)}`);
        },
    ],
    ["GET / (landing page)", (base) => expectPage(base, "/")],
    ["GET /tools", (base) => expectPage(base, "/tools")],
    ["GET /de/privacy", (base) => expectPage(base, "/de/privacy")],
    // Embedded in the binary by `bun compile --asset`.
    [
        "GET /styles.css as linked",
        (base) => expectVersionedAsset(base, "styles.css", "text/css"),
    ],
    [
        "GET /site.js as linked",
        (base) => expectVersionedAsset(base, "site.js", "text/javascript"),
    ],
    // Read from ./public in the working directory instead.
    [
        "GET /icon-192.png",
        (base) => expectOk(base, "/icon-192.png", "image/png"),
    ],
    // Assembled at runtime from public/widgets/src and src/.
    [
        "GET /dashboard/widget/nutrition-summary",
        (base) => expectPage(base, "/dashboard/widget/nutrition-summary"),
    ],
    ["POST /mcp without a token", expectMcpChallenge],
    ["GET /api/stats without a database", expectStatsUnavailable],
];

/** Runs every check, so one run reports everything that is broken. */
async function runChecks(base: string): Promise<boolean> {
    let ok = true;
    for (const [name, check] of CHECKS) {
        try {
            await check(base);
            console.log(`ok    ${name}`);
        } catch (err) {
            ok = false;
            console.error(`FAIL  ${name}: ${errorText(err)}`);
        }
    }
    return ok;
}

/** Waits for /health; `assertAlive` throws once waiting is pointless. */
async function waitForHealth(base: string, assertAlive: () => void) {
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    let last = "no answer";
    while (Date.now() < deadline) {
        assertAlive();
        try {
            const res = await fetch(`${base}/health`, {
                signal: AbortSignal.timeout(2_000),
            });
            if (res.ok) return;
            last = `status ${res.status}`;
        } catch (err) {
            last = errorText(err);
        }
        await Bun.sleep(POLL_INTERVAL_MS);
    }
    throw new Error(
        `/health did not answer within ${BOOT_TIMEOUT_MS / 1000}s (${last})`,
    );
}

// ---------- Docker ----------

function docker(...args: string[]) {
    const proc = Bun.spawnSync(["docker", ...args], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: DOCKER_TIMEOUT_MS,
    });
    return {
        ok: proc.exitCode === 0,
        stdout: proc.stdout.toString().trim(),
        stderr: proc.stderr.toString().trim(),
    };
}

function dockerOrThrow(...args: string[]): string {
    const { ok, stdout, stderr } = docker(...args);
    if (!ok) throw new Error(`docker ${args[0]} failed: ${stderr}`);
    return stdout;
}

function assertRunning(container: string) {
    const [status, exitCode] = dockerOrThrow(
        "inspect",
        "--format",
        "{{.State.Status}} {{.State.ExitCode}}",
        container,
    ).split(" ");
    if (status === "exited" || status === "dead") {
        throw new Error(`the container exited with code ${exitCode}`);
    }
}

function startContainer(image: string, name: string): string {
    dockerOrThrow(
        "run",
        "--detach",
        // Test the image that was just built, never one from a registry.
        "--pull=never",
        "--name",
        name,
        // No host port given: Docker picks a free one.
        "--publish",
        `127.0.0.1::${CONTAINER_PORT}`,
        ...Object.entries(FAKE_ENV).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
        image,
    );
    // Before reading the port: an exited container has none.
    assertRunning(name);
    const address = dockerOrThrow("port", name, `${CONTAINER_PORT}/tcp`);
    return `http://${address.split("\n")[0]}`;
}

async function smokeImage(image: string): Promise<boolean> {
    // Our own unique name, so cleanup can only ever hit this container, even
    // when `docker run` created it but failed to start it. Not --rm: that would
    // delete the logs of a container that crashed on boot.
    const name = `nutrition-mcp-smoke-${crypto.randomUUID()}`;
    const remove = () => docker("rm", "--force", "--volumes", name);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, () => {
            remove();
            process.exit(1);
        });
    }
    let ok = false;
    try {
        const base = startContainer(image, name);
        console.log(`${image} is running at ${base}`);
        await waitForHealth(base, () => assertRunning(name));
        ok = await runChecks(base);
    } catch (err) {
        console.error(`FAIL  ${errorText(err)}`);
    } finally {
        if (!ok) {
            const logs = docker("logs", name);
            const text = `${logs.stdout}\n${logs.stderr}`.trim();
            console.error(`\n--- docker logs ---\n${text}`);
        }
        remove();
    }
    return ok;
}

// ---------- Entry point ----------

async function smokeUrl(url: string): Promise<boolean> {
    const base = url.replace(/\/+$/, "");
    try {
        await waitForHealth(base, () => {});
    } catch (err) {
        console.error(`FAIL  ${errorText(err)}`);
        return false;
    }
    return runChecks(base);
}

const [target, url, ...rest] = process.argv.slice(2);
const urlMode = target === "--url";
if (
    !target ||
    rest.length > 0 ||
    (urlMode ? !url : url !== undefined || target.startsWith("-"))
) {
    console.error(
        "Usage: bun scripts/smoke-image.ts <image> | --url <base url>",
    );
    process.exit(2);
}

const passed = urlMode ? await smokeUrl(url!) : await smokeImage(target);
console.log(passed ? "\nSmoke test passed" : "\nSmoke test failed");
process.exit(passed ? 0 : 1);
