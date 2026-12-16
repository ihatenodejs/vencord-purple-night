---
name: discord-theme-testing
description: Verify a Discord CSS theme (Vencord / Equicord / Equibop) against the live client over CDP or the bundled offline harness, including token resolution, wallpaper application and WCAG AA contrast. Use when building, injecting, hot-reloading, screenshotting or contrast-checking a Discord theme.
---

# Discord theme testing

A theme is only proven when you have measured the rendered app: tokens that resolved, a wallpaper that painted, and text that clears WCAG AA over the dimmed background. This repo carries two ways to get that measurement plus one script per way.

Both paths end in the same place: a page with the theme applied that you audit over the Chrome DevTools Protocol.

## Pick a path

```
Is this a Mac with /Applications/equibop.app and a logged-in Discord session?
├── yes -> Path A: Equibop over CDP. Real client, real Equicord hot reload, no navigation.
└── no
    ├── Need determinism or no login (CI, fresh machine, new component) -> Path B: bundled harness.
    └── Need the real discord.com web client in a browser -> Path C: T3 preview tools.
```

## Path A: Equibop over CDP (preferred when available)

Equibop is an Electron app, so the only external handle into it is a DevTools protocol port. Its `enableReactDevtools` setting opens an **in-window** React DevTools panel: that is a renderer feature, not a listening socket, so no script can attach through it. What does open a socket is Chromium's own `--remote-debugging-port`, which Equibop forwards when the flag sits in the `launchArguments` array of `~/Library/Application Support/Equibop/settings.json`.

That combination is why this path wins: you drive the real, logged-in, already-scrolled client with zero navigation, and Equicord watches `~/Library/Application Support/Equibop/themes/`, so saving the built CSS repaints the live window without a reload.

```bash
# 1. Is the port already open?
scripts/launch-equibop-debug.sh

# 2. Open it. --restart is the only form that quits your running app, so pass it deliberately.
scripts/launch-equibop-debug.sh --restart

# 3. Or make every future launch expose the port, then restart Equibop yourself.
scripts/launch-equibop-debug.sh --enable-persistent
```

Then audit the real client:

```bash
node scripts/test-theme.mjs --target equibop --screenshot .tmp/equibop.png
node scripts/test-theme.mjs --target equibop --install-equibop   # copy into themes/ for hot reload
```

`--install-equibop` copies the built CSS into Equibop's `themes/` folder when the target is a real Equibop window, and falls back to a CDP `<style id="pn-theme-under-test">` injection otherwise.

Details, failure modes and manual recovery: [references/cdp-equibop-setup.md](references/cdp-equibop-setup.md).

## Path B: bundled harness (offline and deterministic)

`tests/discord-harness.html` mirrors Discord's Visual Refresh layout using Discord's own class fragments (`appMount_`, `guilds_`, `sidebar_`, `chat_`, `headerBar` plus `title_`, `members_`, `panels_`, `channelTextArea`, `markup`, `embedWrapper` plus `embedFull`, `lookFilled` plus `colorBrand`, `numberBadge`, `modal_` plus `root_`) and Discord's CSS variables, so theme selectors match it the way they match the client. It renders the server rail, channel sidebar, chat with embeds, code blocks, mentions, reactions and spoilers, the member list, the user panel, a settings dialog and a profile popout, and every control is wired: switches toggle, tabs switch, Escape closes overlays, `:focus-visible` paints.

```bash
node scripts/test-theme.mjs --target harness --screenshot .tmp/harness.png
node scripts/test-theme.mjs --target harness --json > .tmp/report.json
```

No login, no network, no npm dependencies. Use it for CI and for components the real client hides behind a scroll position.

## Path C: real web client in a browser

When the user is logged into `https://discord.com/app` in the browser you share with them, use the T3 `preview_*` tools: `preview_status`, then `preview_open`, then inject the theme CSS into the page and take a snapshot or screenshot. Prefer Path A on a Mac with Equibop; prefer Path B when you need numbers rather than eyes.

## Options for `scripts/test-theme.mjs`

| Option | Meaning |
|---|---|
| `--target auto\|equibop\|web\|harness` | `auto` (default) probes `127.0.0.1:9222` for a Discord page, else falls back to the harness |
| `--css <path>` | theme file to inject, default `PurpleNight.theme.css` |
| `--screenshot <path>` | write a PNG of the audited page |
| `--install-equibop` | copy the theme into Equibop's `themes/` folder or inject over CDP |
| `--url <url>` | page to open for `--target web` |
| `--json` | machine-readable report on stdout |

Headless Chrome is launched on `127.0.0.1:9223` with a temporary `--user-data-dir` and killed on exit.

## What the audit measures

1. Injects `<style id="pn-theme-under-test">` unless the page already carries the theme, then waits two animation frames.
2. Resolves `--brand-500`, `--background-base-lowest`, `--chat-background-default`, `--text-strong`, `--text-default`, `--text-muted`, `--text-link` and `--pn-wallpaper`.
3. Confirms a wallpaper image painted and that it is dimmed by a gradient scrim or a `brightness()` filter.
4. Walks every visible text node, composites semi-transparent ancestor backgrounds over the worst-case dimmed wallpaper scrim `#5f2a54`, and scores the true contrast ratio: `4.5:1` normal, `3.0:1` at 18px or more, or 14px bold or more.
5. Scores interactive borders and the Tab focus ring at `3.0:1`, and checks `scrollWidth <= innerWidth`.

Exit code is non-zero on any contrast, token or background failure, so it gags a release pipeline without extra glue.

## Rules for reporting results

- A screenshot plus a passing exit code is evidence. Neither alone is.
- Quote the failing pair (`selector`, foreground, background, ratio) when something fails; that is what makes a fix obvious.
- Transparent text is reported as concealed, not as a pass. Spoilers are supposed to hide.
- Never edit `~/Library/Application Support/Equibop/settings.json` or quit the app as a side effect of a test. `--enable-persistent` and `--restart` exist so the user opts in.
