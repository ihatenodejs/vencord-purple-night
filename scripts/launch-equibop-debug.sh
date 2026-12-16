#!/usr/bin/env bash
# Gives a running Equibop install a CDP port so a theme can be injected and measured without leaving the app.
set -euo pipefail

readonly CDP_PORT=9222
readonly CDP_LIST="http://127.0.0.1:${CDP_PORT}/json/list"
readonly DEBUG_FLAG="--remote-debugging-port=${CDP_PORT}"
readonly APP_BUNDLE="/Applications/equibop.app"
readonly APP_BIN="${APP_BUNDLE}/Contents/MacOS/equibop"
readonly BUNDLE_ID="org.equicord.equibop"
readonly PROCESS_PATTERN="Contents/MacOS/equibop"
readonly RESTART_WAIT_TICKS=60

# Some builds write a lowercase support folder, so the first one that exists wins.
resolve_support_dir() {
  local candidate
  for candidate in \
    "${HOME}/Library/Application Support/Equibop" \
    "${HOME}/Library/Application Support/equibop"; do
    if [[ -d "${candidate}" ]]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  printf '%s\n' "${HOME}/Library/Application Support/Equibop"
}

readonly SUPPORT_DIR="$(resolve_support_dir)"
readonly SETTINGS_FILE="${SUPPORT_DIR}/settings.json"

usage() {
  cat <<'USAGE'
Usage: scripts/launch-equibop-debug.sh [--enable-persistent] [--restart]

  no flag              report whether CDP is already up, otherwise print how to open it
  --enable-persistent  add --remote-debugging-port=9222 to launchArguments in settings.json
  --restart            quit Equibop gracefully and relaunch it with the debug flag
USAGE
}

cdp_ready() {
  curl -fsS --max-time 2 "${CDP_LIST}" >/dev/null 2>&1
}

equibop_running() {
  pgrep -f "${PROCESS_PATTERN}" >/dev/null 2>&1
}

print_discord_target() {
  curl -fsS --max-time 3 "${CDP_LIST}" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      let targets;
      try {
        targets = JSON.parse(raw || "[]");
      } catch {
        console.log("cdp endpoint responded with something other than a target list");
        process.exit(1);
      }
      const page = targets.find((target) => target.type === "page" && /discord\.com/i.test(target.url ?? ""));
      if (!page) {
        console.log("cdp is up but no Discord page target is attached yet, so finish loading the app and probe again");
        process.exit(1);
      }
      console.log(`discord page   ${page.url}`);
      console.log(`cdp endpoint   ${page.webSocketDebuggerUrl}`);
    });
  '
}

enable_persistent() {
  mkdir -p "${SUPPORT_DIR}"
  if [[ ! -f "${SETTINGS_FILE}" ]]; then
    printf '{}\n' > "${SETTINGS_FILE}"
    echo "settings      created ${SETTINGS_FILE}"
  else
    cp "${SETTINGS_FILE}" "${SETTINGS_FILE}.bak-$(date +%Y%m%d%H%M%S)"
  fi

  node - "${SETTINGS_FILE}" "${DEBUG_FLAG}" <<'NODE'
const fs = require("node:fs");

const [file, flag] = process.argv.slice(2);
const raw = fs.readFileSync(file, "utf8").trim();

let settings = {};
if (raw) {
  try {
    settings = JSON.parse(raw);
  } catch (error) {
    console.error(`settings      ${file} is not valid JSON (${error.message}), so it was left untouched`);
    process.exit(1);
  }
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
    console.error(`settings      ${file} does not hold a JSON object, so it was left untouched`);
    process.exit(1);
  }
}

if (!Array.isArray(settings.launchArguments)) settings.launchArguments = [];
const added = !settings.launchArguments.includes(flag);
if (added) settings.launchArguments.push(flag);

fs.writeFileSync(file, `${JSON.stringify(settings, null, 4)}\n`);
console.log(`settings      ${added ? `added ${flag}` : `${flag} was already present`} in launchArguments (${Object.keys(settings).length} keys preserved)`);
NODE
}

launch_with_debug_flag() {
  if [[ ! -x "${APP_BIN}" ]]; then
    echo "equibop       ${APP_BIN} is missing, so install Equibop first" >&2
    return 1
  fi
  nohup "${APP_BIN}" "${DEBUG_FLAG}" >/dev/null 2>&1 &
  disown 2>/dev/null || true

  local tick
  for tick in $(seq 1 "${RESTART_WAIT_TICKS}"); do
    sleep 0.5
    if cdp_ready; then
      echo "equibop       relaunched with ${DEBUG_FLAG} after ~$(awk "BEGIN { print ${tick} * 0.5 }")s"
      return 0
    fi
  done

  echo "equibop       relaunched but ${CDP_LIST} stayed silent for 30s" >&2
  echo "equibop       this build may ignore launchArguments, so check the app started and try again" >&2
  return 1
}

restart_equibop() {
  if equibop_running; then
    echo "equibop       quitting the running instance so the debug flag can take effect"
    osascript -e "tell application id \"${BUNDLE_ID}\" to quit" >/dev/null 2>&1 || true

    local tick
    for tick in $(seq 1 40); do
      if ! equibop_running; then
        break
      fi
      sleep 0.25
    done

    if equibop_running; then
      echo "equibop       did not quit within 10s, so nothing was relaunched" >&2
      echo "equibop       quit it from the tray and run --restart again" >&2
      return 1
    fi
  fi

  launch_with_debug_flag
}

print_manual_instructions() {
  cat <<INSTRUCTIONS
cdp           not reachable on 127.0.0.1:${CDP_PORT}
equibop       $([[ -n "$(pgrep -f "${PROCESS_PATTERN}" || true)" ]] && echo "running without a debugging port" || echo "not running")

Nothing was killed. Pick one of these:
  1. scripts/launch-equibop-debug.sh --restart
     quits Equibop gracefully, relaunches it with ${DEBUG_FLAG}, and waits for the port.
  2. scripts/launch-equibop-debug.sh --enable-persistent
     writes ${DEBUG_FLAG} into launchArguments in
     ${SETTINGS_FILE} so every future launch exposes the port.
     Restart Equibop yourself afterwards.
  3. Keep the current window and test the bundled harness instead:
     node scripts/test-theme.mjs --target harness
INSTRUCTIONS
}

main() {
  local enable_persistent_flag=false
  local restart_flag=false

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --enable-persistent) enable_persistent_flag=true ;;
      --restart) restart_flag=true ;;
      --help|-h) usage; exit 0 ;;
      *)
        echo "unknown option: $1" >&2
        usage >&2
        exit 2
        ;;
    esac
    shift
  done

  if [[ "${enable_persistent_flag}" == true ]]; then
    enable_persistent
  fi

  if cdp_ready; then
    print_discord_target
    exit 0
  fi

  if [[ "${restart_flag}" == true ]]; then
    restart_equibop
    print_discord_target
    exit 0
  fi

  print_manual_instructions
  exit 0
}

main "$@"
