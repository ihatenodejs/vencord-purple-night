# CDP setup for Equibop

Everything an agent needs when `http://127.0.0.1:9222/json/list` is missing, stale or points at the wrong window.

## The two handles Equibop has

| Handle | What it is | Can a script drive it |
|---|---|---|
| `enableReactDevtools` setting | Opens a React DevTools panel inside the app window | No. It is a renderer panel, not a socket |
| `--remote-debugging-port` flag | Chromium's own DevTools protocol server | Yes. `GET /json/list`, then a WebSocket per target |

So a script needs the flag, and the only ways to get the flag into a running Equibop are the two in `scripts/launch-equibop-debug.sh`.

## Path 1: relaunch with the flag

```bash
scripts/launch-equibop-debug.sh --restart
```

It asks Equibop to quit through AppleScript (`tell application id "org.equicord.equibop" to quit`), waits up to 10s for the process to disappear, then launches `/Applications/equibop.app/Contents/MacOS/equibop --remote-debugging-port=9222` in the background and polls `/json/list` for up to 30s. If the app refuses to quit it reports that and relaunches nothing, because a stuck app is a user decision, not a script decision.

## Path 2: persist the flag in launchArguments

```bash
scripts/launch-equibop-debug.sh --enable-persistent
```

Equibop reads `launchArguments` from `~/Library/Application Support/Equibop/settings.json` and appends them to its own Chromium command line on every launch. The script backs the file up to `settings.json.bak-<timestamp>`, parses it, appends `--remote-debugging-port=9222` only if absent, and rewrites the object with 4 space indentation so untouched keys keep their values. It refuses to write over a file that is not a JSON object, and it never runs this unless you pass the flag.

Restart Equibop yourself afterwards; the flag applies to the next launch.

## Verifying the port

```bash
curl -s http://127.0.0.1:9222/json/list
```

The response is a JSON array of targets. The one you want has `type: "page"` and a `url` containing `discord.com`, plus a `webSocketDebuggerUrl`. `scripts/launch-equibop-debug.sh` prints both. Discord loads several iframe targets, so match on `discord.com` and `type: "page"` rather than taking the first entry.

```bash
node scripts/test-theme.mjs --target equibop --screenshot .tmp/equibop.png
```

`--target auto` is the same check with a fallback: 9222 first, harness second.

## Live reload while you iterate

Equicord watches two locations:

| Path | Contents |
|---|---|
| `~/Library/Application Support/Equibop/themes/` | `.theme.css` files, one per theme |
| `~/Library/Application Support/Equibop/settings/quickCss.css` | the QuickCSS scratch sheet |

`node scripts/test-theme.mjs --target equibop --install-equibop` copies the built `PurpleNight.theme.css` into `themes/`, which repaints the open window without a reload. Nothing else is needed while iterating: edit `src/purple-night.css`, run `npm run build`, re-run the audit.

Note that a theme only renders when it is enabled in Equicord's theme settings, so a window that stays unthemed after a copy is usually a settings toggle, not a build problem. Injecting over CDP with `<style id="pn-theme-under-test">` bypasses the toggle entirely, which is why the audit falls back to it.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `curl` refuses to connect | Equibop launched without the flag | `scripts/launch-equibop-debug.sh --restart` |
| Port answers, no `discord.com` page target | App still on the splash or the login screen | Finish loading or log in, then re-run |
| Two Equibop windows, one bound to 9222 | A stale instance survived the quit | Quit both from the tray, then `--restart` |
| `connection refused` only after relaunch | This build ignores `launchArguments` | Launch the binary by hand with the flag, or use the harness |
| Theme injected but nothing changed | A duplicate `<style id="pn-theme-under-test">` from an earlier run | Reload the page, the audit replaces the previous tag |
| Contrast numbers look too good | The theme was not applied, so Discord's own tokens were scored | Check the `css.injected` field in the `--json` report |

## Ports used by this repo

| Port | Owner |
|---|---|
| 9222 | Equibop, only when opened by this script or `launchArguments` |
| 9223 | headless Chrome started by `scripts/test-theme.mjs`, killed on exit |

If 9223 is busy, a previous run leaked a browser: `pgrep -fl "remote-debugging-port=9223"` and kill it. The script removes its temporary `--user-data-dir` after the browser exits.
