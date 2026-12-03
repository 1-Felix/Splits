# SPLITS installs as an app on the phone: design

**Date:** 2026-12-03 · **Size:** small change · **Status:** approved by Felix 2026-12-03

## Intent

Felix wants SPLITS on his Android phone like an app: an icon on the home screen that
opens the cockpit without the browser bar. That's all. No offline mode, no
notifications. "Don't make it complicated."

## Current state

The installable shell shipped with make-mobile-native (2026-08). It includes
`manifest.webmanifest` (standalone, relative start URL, theme colour), 192/512
maskable icons, the apple-touch icon, theme-color kept in step by `topbar.js`, and
safe-area padding. All six pages link the manifest.

**The defect:** behind the SSO middleware (traefik-oidc-auth → pocket-id), the
manifest answers **401 on every page load**, even when logged in. Per the HTML
spec, `<link rel="manifest">` is fetched with credentials mode `omit` unless the
link carries `crossorigin="use-credentials"`, so the session cookie never reaches
traefik. Without a manifest, Android Chrome can't install the app. It can only
drop a bookmark that opens in an ordinary tab.

## Goals / non-goals / anti-goals

- **Goal:** on Android Chrome, "App installieren" yields a real installed app that
  launches standalone to the cockpit, on both instances (`splits`, `splits-max`).
- **Non-goal:** a service worker or offline mode. It was declined in 2026-08 because
  of cache invalidation on Docker deploys, and that decision stands.
- **Non-goal:** per-instance manifest names. Both stay "SPLITS". Revisit only if
  Felix installs Max's instance too.
- **Anti-goal:** anything that weakens the SSO gate on the dashboard or its data.

## Approaches

- **A: send the cookie with the manifest fetch (in the repo). ← chosen.** Add
  `crossorigin="use-credentials"` to the manifest link on all six pages. It is
  correct for any credential-gated app and needs no infra change. It ships with
  the normal CI image to both instances.
- **B: exempt `/manifest.webmanifest` and `/vendor/icons/*` from SSO (on the NUC).**
  This means a higher-priority traefik route without the auth middleware. It is
  robust against any browser quirk, but it lives in NUC config rather than the repo,
  and it makes the name and icons publicly fetchable. **Held as the fallback** in
  case the phone test fails. One known unknown is whether Chrome's WebAPK minting
  fetches the icons with the user's session.

Felix picked A: "mach's nicht zu kompliziert".

## Design

1. **Pages:** in `Running Dashboard.dc.html`, `progress.dc.html`, `archive.dc.html`,
   `compare.dc.html`, `course.dc.html` and `run.dc.html`, change
   `<link rel="manifest" href="./manifest.webmanifest">` to
   `<link rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials">`.
   Same-origin, so no CORS headers are needed from `serve.mjs`.
2. **Test:** a new `test_install_shell.mjs` checks the behaviour, not the source.
   A probe on 2026-12-03 showed headless Chromium fetches the manifest through the
   page's `<link>` when asked via CDP `Page.getAppManifest`. Without the attribute
   it sent no cookie (`cookie: null`). With the attribute it sent `sso=1`, and
   Playwright's `request.allHeaders()` sees it. The test sets a cookie, then for
   every `*.dc.html` page plus the nested route `/run/1` it asserts three things.
   The manifest parses with no errors. It is `/manifest.webmanifest`. Its request
   carried the cookie. A seventh page that forgets the attribute then fails the
   suite instead of silently 401ing behind SSO. The manifest/icon assertions in
   `test_offline.mjs` stay as they are.
3. **Ship:** commit to main. CI runs the suite and publishes `:latest`, then both NUC
   instances pull and restart.
4. **Verify (server):** the traefik access log shows `GET /manifest.webmanifest` →
   200, not 401, on a logged-in page load.
5. **Verify (phone, Felix):** Chrome on Android, open SPLITS, then ⋮ → "App
   installieren". **Pass:** it appears in the app drawer, the icon has no Chrome
   badge, and it opens without an address bar. **Fail:** only "Zum Startbildschirm
   hinzufügen" is offered, or the icon carries a small Chrome badge. That means
   approach B.

## Left to the builder

- Wording of the test assertion and its comment.
- Whether to also tick the "phone check" item still open from make-mobile-native once
  Felix confirms.

## Follow-up: fullscreen (approved by Felix 2026-12-03)

The install works. Felix then asked for Android's gesture handle under the app to
go away as well ("wirklich Fullscreen").

The handle is system UI. The only lever the manifest has is `display: "fullscreen"`.
That starts the app in Android's immersive mode, which hides the handle **and the
status bar** (time, battery, notifications). A swipe from the bottom edge shows the
handle for a moment, and a second swipe acts on it. No manifest value hides only the
handle. Felix accepted losing the status bar: "Ja, ist gut. Dann nehmen wir
Fullscreen."

There is an alternative that needs no code: some phones (Samsung) can hide the gesture
hint system-wide. Felix chose fullscreen instead.

- **Change:** `manifest.webmanifest` `"display": "fullscreen"`. It applies to both
  instances, so Max's app goes fullscreen too.
- **Browsers without fullscreen:** iOS falls back to standalone through the spec's
  display fallback chain.
- **Spec of record:** `openspec/specs/mobile-chrome/spec.md` changes from
  "standalone display" to "fullscreen display".
- **Test:** the shell assertion in `test_offline.mjs` expects `"fullscreen"`.
- **Rollout:** an installed WebAPK picks up the change at a launch at least a day
  after its last update check. Reinstalling applies it at once.
