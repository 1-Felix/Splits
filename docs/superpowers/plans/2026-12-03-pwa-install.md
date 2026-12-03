# PWA install fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make SPLITS installable on Android behind SSO. The manifest fetch must carry the session cookie.

**Architecture:** Add one attribute, `crossorigin="use-credentials"`, to the manifest `<link>` on every page. A new behavioural Playwright test proves the browser sends the cookie with the manifest fetch on every page. Then ship through CI, deploy to both NUC instances, and Felix installs the app on his phone.

**Tech Stack:** Static `.dc.html` pages served by `serve.mjs` (Node 24), Playwright Chromium (devDependency), pnpm.

**Spec:** `docs/superpowers/specs/2026-12-03-pwa-install-design.md`

## Global Constraints

- No service worker, no offline mode, no manifest changes. The attribute is the only product change.
- Both instances keep the name "SPLITS".
- Commits carry no Co-Authored-By line and no Claude attribution.
- Use pnpm, never npm.

## Review Focus

1. **Nested route `/run/:id`** carries `<base href="/">`. The manifest must still resolve to `/manifest.webmanifest` there. Pinned: the test loads `/run/1`.
2. **A future seventh page** that copies an old `<link rel="manifest">`. Pinned: the test enumerates `*.dc.html` from the repo root instead of a hardcoded list.
3. **A server without SSO** (plain `docker compose up`, localhost:8000). A credentialed same-origin manifest fetch must still load, with no CORS headers needed. Pinned: the test asserts `errors: []` and a parsed manifest against the plain `serve.mjs`.
4. **An expired session:** the manifest still 401s with the attribute, exactly as today. No change, so no test.
5. **The existing shell assertions** in `test_offline.mjs` (manifest 200, media type, icons 200 + maskable) must stay green. Pinned: run the full suite.

---

### Task 1: The manifest fetch carries the session cookie

**Files:**
- Create: `test_install_shell.mjs`
- Modify: `Running Dashboard.dc.html:21`, `progress.dc.html:21`, `archive.dc.html:21`, `compare.dc.html:21`, `course.dc.html:17`, `run.dc.html:25`

**Interfaces:**
- Consumes: `serve.mjs` serves each `*.dc.html` at `/<url-encoded filename>` and `run.dc.html` at `/run/<digits>`. `PORT`, `SPLITS_DATA_DIR`, `SYNC_ON_BOOT=off` and `SYNC_AT=off` env work as in `test_offline.mjs:88-100`. `GET /api/status` → 200 when ready.
- Produces: nothing other tasks import.

- [ ] **Step 1: Write the failing test `test_install_shell.mjs`**

Boot `serve.mjs` the way `test_offline.mjs:88-108` does (`startServer` / `waitReady`). Use port `8166 + (Number(process.env.SPLITS_TEST_PORT_OFFSET) || 0)` and an empty `mkdtemp` data dir, removed in `finally`.

Setup:
- `browser = await chromium.launch()`, then `ctx = await browser.newContext()`.
- `await ctx.addCookies([{ name: "splits-sso-probe", value: "1", url: ORIGIN }])`.
- `paths` = every root file matching `/\.dc\.html$/`, as `"/" + encodeURIComponent(f)`, plus `"/run/1"`.

For each path:
- Open a new page and register `page.on("requestfinished", …)`. For URLs whose pathname ends with `manifest.webmanifest`, push the promise `q.allHeaders().then(h => h.cookie || null)`.
- `await page.goto(ORIGIN + path, { waitUntil: "domcontentloaded" })`.
- `r = await (await ctx.newCDPSession(page)).send("Page.getAppManifest")`.
- `await page.waitForTimeout(200)`, then `cookies = await Promise.all(pending)`.
- Close the page.

Assertions per path:
```js
assert.deepStrictEqual(r.errors, [], `${path}: manifest parses cleanly`);
assert.ok(r.data, `${path}: a manifest is linked and was fetched`);
assert.strictEqual(new URL(r.url).pathname, "/manifest.webmanifest", `${path}: resolves to the root manifest`);
assert.ok(cookies.length >= 1, `${path}: the browser requested the manifest`);
assert.ok(cookies.every((c) => c && c.includes("splits-sso-probe=1")),
  `${path}: the manifest request carried the session cookie (needs crossorigin="use-credentials"); got ${JSON.stringify(cookies)}`);
```

Also assert `paths.length >= 7`: six pages plus `/run/1`. Print `ALL PASS`, exit 1 on failure. This follows the `try/catch/finally` shape of `test_offline.mjs:240-318`.

Header comment: two or three lines. The point is that SSO 401s a manifest fetched without cookies. Cite the spec path.

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm test install_shell`
Expected: FAIL on the cookie assertion with `got [null]`. The parse, URL and requested assertions already pass.

- [ ] **Step 3: Add `crossorigin="use-credentials"` to the manifest link on all six pages**

Make each line read exactly:
`<link rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials">`

Also extend the comment above the link in each page by one clause: the attribute sends the SSO cookie, and without it the proxy 401s the manifest.

- [ ] **Step 4: Run it to verify it passes**

Run: `pnpm test install_shell`
Expected: `[ 1/1] test_install_shell.mjs … ok`

- [ ] **Step 5: Run the full suite**

Run: `pnpm test`
Expected: every file `ok`, including `test_offline.mjs` with its existing manifest/icon assertions.

- [ ] **Step 6: Commit**

```bash
git add test_install_shell.mjs "Running Dashboard.dc.html" progress.dc.html archive.dc.html compare.dc.html course.dc.html run.dc.html docs/superpowers/specs/2026-12-03-pwa-install-design.md docs/superpowers/plans/2026-12-03-pwa-install.md
git commit -m "fix(pwa): send the SSO cookie with the manifest so Android can install the app"
```

### Task 2: Ship to both NUC instances and verify

**Files:** none in the repo.

**Interfaces:**
- Consumes: Task 1's commit on `main`.
- Produces: `ghcr.io/1-felix/splits:latest` with the fix, running on `splits` (host port 5732) and `splits-max` (5733).

- [ ] **Step 1: Push and wait for CI**

Run: `git push origin main`, then `gh run watch` on the `docker-publish.yml` run for this commit.
Expected: the test job and the `build-and-push` job are both green.

- [ ] **Step 2: Deploy on the NUC**

Run `ssh felix@192.168.0.37`. The compose for `splits` is in `~/dev/docker-compose-files/splits`. Locate the `splits-max` compose the same way. In each, run `docker compose pull && docker compose up -d`. The login shell is zsh. Don't pipe scripts into `docker compose exec`.
Expected: both containers show the new image digest (`docker inspect --format '{{.Image}}'`).

- [ ] **Step 3: Verify what is served**

Run: `curl -s http://localhost:5732/ | grep 'rel="manifest"'` on the NUC, and the same on 5733.
Expected: both lines contain `crossorigin="use-credentials"`.

- [ ] **Step 4: Verify the 401 is gone**

After Felix loads the page logged in, grep `/var/lib/docker/volumes/traefik-logs/_data/access.log` for `manifest.webmanifest` (status is field 9).
Expected: the newest entries are `200`, not `401`.

- [ ] **Step 5: Felix's phone check (Android Chrome)**

Open SPLITS, then ⋮ → "App installieren".
- **Pass:** it appears in the app drawer, the icon has no Chrome badge, and it opens without an address bar.
- **Fail:** only "Zum Startbildschirm hinzufügen" is offered, or the icon has a badge. That means fallback B from the spec: a traefik route exempting `/manifest.webmanifest` and `/vendor/icons/*` from SSO. B comes back to Felix as its own decision, not part of this plan.
