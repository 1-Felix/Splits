// test_install_shell.mjs — the manifest fetch carries the session cookie.
//
// Behind the SSO proxy a manifest fetched without cookies answers 401, and Android
// Chrome then cannot install the app (docs/superpowers/specs/2026-12-03-pwa-install-design.md).
// `<link rel="manifest">` omits credentials unless it says crossorigin="use-credentials",
// so every page — found by glob, so a new page cannot forget it — must send the cookie.

import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = 8166 + (Number(process.env.SPLITS_TEST_PORT_OFFSET) || 0);  // offset: parallel worktrees
const ORIGIN = "http://localhost:" + PORT;
const COOKIE = "splits-sso-probe";

function startServer(dataDir) {
  const child = spawn(process.execPath, ["serve.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SYNC_ON_BOOT: "off", SYNC_AT: "off",
           SPLITS_DATA_DIR: dataDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  child.errRef = () => err;
  return child;
}

async function waitReady(errRef) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(ORIGIN + "/api/status"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server not ready\n" + (errRef ? errRef() : ""));
}

const dataDir = await mkdtemp(join(tmpdir(), "splits-install-"));
const server = startServer(dataDir);
let browser;
let failed = false;
try {
  await waitReady(server.errRef);

  const pages = (await readdir(ROOT)).filter((f) => /\.dc\.html$/.test(f)).sort();
  // /run/:id and /activity/:id are the nested routes; their <base href="/"> must keep the manifest at the root
  const paths = [...pages.map((f) => "/" + encodeURIComponent(f)), "/run/1", "/activity/1"];
  assert.ok(paths.length >= 7, "six pages plus /run/1; found " + JSON.stringify(paths));

  browser = await chromium.launch();
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: "1", url: ORIGIN }]);

  for (const path of paths) {
    const page = await ctx.newPage();
    const pending = [];
    page.on("requestfinished", (q) => {
      if (new URL(q.url()).pathname.endsWith("manifest.webmanifest")) {
        pending.push(q.allHeaders().then((h) => h.cookie || null));
      }
    });
    await page.goto(ORIGIN + path, { waitUntil: "domcontentloaded" });
    // headless Chromium never fetches the manifest on its own; this makes it
    // fetch through the page's <link>, honouring its crossorigin attribute
    const r = await (await ctx.newCDPSession(page)).send("Page.getAppManifest");
    await page.waitForTimeout(200);
    const cookies = await Promise.all(pending);
    await page.close();

    assert.deepStrictEqual(r.errors, [], `${path}: manifest parses cleanly`);
    assert.ok(r.data, `${path}: a manifest is linked and was fetched`);
    assert.strictEqual(new URL(r.url).pathname, "/manifest.webmanifest", `${path}: resolves to the root manifest`);
    assert.ok(cookies.length >= 1, `${path}: the browser requested the manifest`);
    assert.ok(cookies.every((c) => c && c.includes(COOKIE + "=1")),
      `${path}: the manifest request carried the session cookie (needs crossorigin="use-credentials"); got ${JSON.stringify(cookies)}`);
  }

  console.log("ALL PASS");
} catch (e) {
  failed = true;
  console.error("FAIL:", e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
