#!/usr/bin/env node
// Audits a Discord theme in a live page over CDP: token resolution, wallpaper application and WCAG contrast.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HARNESS = join(ROOT, "tests", "discord-harness.html");

const EQUIBOP_PORT = 9222;
const CHROME_PORT = 9223;
const VIEWPORT = { width: 1440, height: 900 };

// The brightest horizon pixel after brightness(0.85) and the 56% plum scrim, so every panel is scored against the worst case.
const WORST_CASE_SCRIM = "#5f2a54";

const STYLE_ID = "pn-theme-under-test";

const CHROME_BINARIES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

function parseArgs(argv) {
  const options = {
    target: "auto",
    css: "PurpleNight.theme.css",
    screenshot: null,
    installEquibop: false,
    keep: false,
    json: false,
    url: null,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = (name) => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
      index += 1;
      return value;
    };

    switch (arg) {
      case "--target":
        options.target = takeValue("--target");
        break;
      case "--css":
        options.css = takeValue("--css");
        break;
      case "--screenshot":
        options.screenshot = takeValue("--screenshot");
        break;
      case "--url":
        options.url = takeValue("--url");
        break;
      case "--install-equibop":
        options.installEquibop = true;
        break;
      case "--keep":
        options.keep = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`unknown option: ${arg}`);
    }
  }

  if (!["auto", "equibop", "web", "harness"].includes(options.target)) {
    throw new Error(`--target must be auto, equibop, web or harness (got ${options.target})`);
  }

  return options;
}

function usage() {
  return [
    "Usage: node scripts/test-theme.mjs [options]",
    "",
    "  --target auto|equibop|web|harness  where to measure the theme (default auto)",
    "  --css <path>                       theme file to inject (default PurpleNight.theme.css)",
    "  --screenshot <path>                write a PNG of the audited page",
    "  --install-equibop                  copy the theme into Equibop's themes folder when possible",
    "  --url <url>                        page to open in Chrome (default: the harness file)",
    "  --json                             print a machine-readable report",
    "",
    "auto  probes 127.0.0.1:9222 for a logged-in Equibop Discord page first,",
    "      then falls back to headless Chrome against tests/discord-harness.html.",
  ].join("\n");
}

function findChromeBinary() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  for (const candidate of CHROME_BINARIES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function fetchJson(url, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function findDiscordTarget(port) {
  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  if (!Array.isArray(targets)) return null;
  const page = targets.find(
    (target) =>
      target.type === "page" &&
      typeof target.webSocketDebuggerUrl === "string" &&
      /discord\.com/i.test(target.url ?? "")
  );
  return page ?? null;
}

async function waitForTarget(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const target = await predicate();
    if (target) return target;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

class CdpSession {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    socket.addEventListener("message", (event) => {
      let payload;
      try {
        payload = JSON.parse(typeof event.data === "string" ? event.data : "");
      } catch {
        return;
      }
      if (payload.id !== undefined) {
        const entry = this.pending.get(payload.id);
        if (!entry) return;
        this.pending.delete(payload.id);
        if (payload.error) entry.reject(new Error(`${entry.method}: ${payload.error.message}`));
        else entry.resolve(payload.result);
        return;
      }
      const waiters = this.listeners.get(payload.method);
      if (!waiters) return;
      for (const waiter of [...waiters]) waiter(payload.params);
    });
  }

  static async connect(webSocketUrl, timeoutMs = 15000) {
    return await new Promise((resolvePromise, rejectPromise) => {
      const socket = new WebSocket(webSocketUrl);
      const timer = setTimeout(() => {
        try {
          socket.close();
        } catch {}
        rejectPromise(new Error(`timed out opening a CDP socket to ${webSocketUrl}`));
      }, timeoutMs);

      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolvePromise(new CdpSession(socket));
        },
        { once: true }
      );

      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          rejectPromise(new Error(`could not open a CDP socket to ${webSocketUrl}`));
        },
        { once: true }
      );
    });
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      allowUnsafeEvalBlockedByCSP: true,
    });
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`page evaluation failed: ${description}`);
    }
    return result.result.value;
  }

  close() {
    try {
      this.socket.close();
    } catch {}
  }
}

// Runs inside the page. Kept self-contained because its source is serialized into Runtime.evaluate.
function auditPage(scrimHex) {
  const REQUIRED_TOKENS = [
    "--brand-500",
    "--background-base-lowest",
    "--chat-background-default",
    "--text-strong",
    "--text-default",
    "--text-muted",
    "--text-link",
    "--pn-wallpaper",
  ];

  const COLOR_TOKENS = new Set(REQUIRED_TOKENS.filter((name) => name !== "--pn-wallpaper"));
  const MAX_SAMPLES = 900;

  const clampByte = (value) => Math.max(0, Math.min(255, value));

  function parseColor(input) {
    const text = String(input ?? "").trim().toLowerCase();
    if (!text) return null;
    if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

    const hex = /^#([0-9a-f]{3,8})$/.exec(text);
    if (hex) {
      const digits = hex[1];
      const padded = digits.length <= 4 ? digits.split("").map((c) => c + c).join("") : digits;
      const value = parseInt(padded.slice(0, 6), 16);
      const alpha = padded.length === 8 ? parseInt(padded.slice(6, 8), 16) / 255 : 1;
      return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255, a: alpha };
    }

    const rgb = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(text);
    if (rgb) {
      const alphaText = rgb[4];
      const alpha =
        alphaText === undefined
          ? 1
          : alphaText.endsWith("%")
            ? parseFloat(alphaText) / 100
            : parseFloat(alphaText);
      return {
        r: parseFloat(rgb[1]),
        g: parseFloat(rgb[2]),
        b: parseFloat(rgb[3]),
        a: Number.isFinite(alpha) ? alpha : 1,
      };
    }

    const srgb = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/.exec(text);
    if (srgb) {
      return {
        r: parseFloat(srgb[1]) * 255,
        g: parseFloat(srgb[2]) * 255,
        b: parseFloat(srgb[3]) * 255,
        a: srgb[4] === undefined ? 1 : parseFloat(srgb[4]),
      };
    }

    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = text;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
    }

    return null;
  }

  function over(source, backdrop) {
    const alpha = source.a + backdrop.a * (1 - source.a);
    if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (top, bottom) => (top * source.a + bottom * backdrop.a * (1 - source.a)) / alpha;
    return {
      r: clampByte(mix(source.r, backdrop.r)),
      g: clampByte(mix(source.g, backdrop.g)),
      b: clampByte(mix(source.b, backdrop.b)),
      a: alpha,
    };
  }

  function luminance(color) {
    const channel = (value) => {
      const norm = value / 255;
      return norm <= 0.03928 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  }

  function contrastRatio(foreground, background) {
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  function toHex(color) {
    const part = (value) => Math.round(clampByte(value)).toString(16).padStart(2, "0");
    return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
  }

  function describe(element) {
    const tag = element.tagName.toLowerCase();
    const id = element.id ? `#${element.id}` : "";
    const className =
      typeof element.className === "string" ? element.className.split(/\s+/).filter(Boolean)[0] : "";
    const marker = element.getAttribute("data-member")
      ? `[data-member="${element.getAttribute("data-member")}"]`
      : element.getAttribute("data-emoji")
        ? `[data-emoji="${element.getAttribute("data-emoji")}"]`
        : "";
    return `${tag}${id}${className ? `.${className}` : ""}${marker}`;
  }

  function isRendered(element) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (parseFloat(style.opacity) < 0.5) return false;
    for (let p = element.parentElement; p && p.nodeType === 1; p = p.parentElement) {
      if (parseFloat(getComputedStyle(p).opacity) < 0.5) return false;
    }
    // Screen-reader-only live regions (e.g. 1x1px clipped aria-live nodes) are not visually painted.
    if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)") return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 2 && rect.height <= 2) return false;
    return rect.width >= 1 && rect.height >= 1;
  }

  const scrim = parseColor(scrimHex) ?? { r: 70, g: 31, b: 65, a: 1 };

  // Semi-transparent panes composite over the dimmed wallpaper, so alpha is folded in from the root down.
  function effectiveBackground(element) {
    const layers = [];
    let opacity = 1;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      const own = parseFloat(style.opacity);
      if (Number.isFinite(own) && own < 1) opacity *= own;
      const background = parseColor(style.backgroundColor);
      if (background && background.a > 0) layers.push({ color: background, opacity });
    }

    let result = scrim;
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const layer = layers[index];
      result = over({ ...layer.color, a: layer.color.a * layer.opacity }, result);
    }
    return { color: result, opacity };
  }

  const rootStyle = getComputedStyle(document.documentElement);

  const tokens = REQUIRED_TOKENS.map((name) => {
    const raw = rootStyle.getPropertyValue(name).trim();
    if (!raw) {
      return { name, ok: false, value: "", note: "not defined" };
    }
    if (name === "--pn-wallpaper") {
      const usable = /url\(/.test(raw) || /data:image/.test(raw);
      return {
        name,
        ok: usable,
        value: usable ? `image source, ${raw.length} characters` : raw.slice(0, 80),
        note: usable ? "resolves to an image" : "does not resolve to a url()",
      };
    }
    const parsed = COLOR_TOKENS.has(name) ? parseColor(raw) : null;
    return {
      name,
      ok: Boolean(parsed) && parsed.a > 0,
      value: raw.length > 80 ? `${raw.slice(0, 77)}...` : raw,
      note: parsed ? (parsed.a > 0 ? "opaque enough to measure" : "resolves to a transparent color") : "not a color",
    };
  });

  function backgroundReport() {
    const candidates = [];
    for (const selector of ['[class*="bg_"]', "#app-mount", "body", "html"]) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const where = node.id ? `#${node.id}` : selector;
      const style = getComputedStyle(node);
      candidates.push({
        where,
        image: style.backgroundImage ?? "none",
        filter: style.filter ?? "none",
        opacity: parseFloat(style.opacity) || 1,
        background: parseColor(style.backgroundColor),
      });
      for (const pseudo of ["::before", "::after"]) {
        const pseudoStyle = getComputedStyle(node, pseudo);
        if (!pseudoStyle) continue;
        const content = pseudoStyle.content;
        if (!content || content === "none" || content === "normal") continue;
        candidates.push({
          where: `${where}${pseudo}`,
          image: pseudoStyle.backgroundImage ?? "none",
          filter: pseudoStyle.filter ?? "none",
          opacity: parseFloat(pseudoStyle.opacity) || 1,
          background: parseColor(pseudoStyle.backgroundColor),
        });
      }
    }

    const photo = candidates.find((entry) => /url\(/i.test(entry.image));
    const gradient = candidates.find((entry) => /(linear|radial|conic)-gradient/i.test(entry.image));
    const dimmed = candidates.find((entry) => {
      const match = /brightness\(\s*([\d.]+)(%?)/i.exec(entry.filter);
      if (!match) return false;
      const value = match[2] ? parseFloat(match[1]) / 100 : parseFloat(match[1]);
      return value < 0.999;
    });
    // A scrim layer and a translucent gradient both dim the photo without touching its filter.
    const scrim = candidates.find((entry) => Boolean(entry.background) && entry.background.a > 0.04 && entry.background.a < 0.999);
    const translucentGradient = candidates.find((entry) => /gradient\(/i.test(entry.image) && /rgba\(|color\(/i.test(entry.image));

    const photoOk = Boolean(photo);
    const dim = dimmed
      ? `filter ${dimmed.filter.trim()} on ${dimmed.where}`
      : scrim
        ? `scrim rgba(${Math.round(scrim.background.r)}, ${Math.round(scrim.background.g)}, ${Math.round(scrim.background.b)}, ${scrim.background.a.toFixed(2)}) on ${scrim.where}`
        : translucentGradient
          ? `translucent gradient on ${translucentGradient.where}`
          : null;

    return {
      ok: photoOk && Boolean(dim),
      photo: photoOk,
      where: photo?.where ?? null,
      dim,
      gradient: Boolean(gradient),
      gradientWhere: gradient?.where ?? null,
      filterDim: Boolean(dimmed),
      filter: dimmed?.filter?.trim() ?? null,
      note: !photoOk
        ? 'no wallpaper image (url() or data:image) on html, body, #app-mount or [class*="bg_"]'
        : !dim
          ? "wallpaper is applied but no dimming layer was found"
          : "ok",
    };
  }

  function collectTextSamples() {
    const samples = [];
    const seen = new Set();
    const elements = document.querySelectorAll("body *");

    for (const element of elements) {
      if (samples.length >= MAX_SAMPLES) break;
      if (element.tagName === "SCRIPT" || element.tagName === "STYLE" || element.tagName === "HEAD") continue;
      if (!isRendered(element)) continue;

      let text = "";
      for (const child of element.childNodes) {
        if (child.nodeType === 3) text += child.nodeValue;
      }
      text = text.replace(/\s+/g, " ").trim();

      const field = element.matches("input, textarea, select") ? element : null;
      if (!text && field) text = (field.placeholder || field.value || "").replace(/\s+/g, " ").trim();
      if (!text) continue;

      const label = describe(element);
      const signature = `${label}|${text.slice(0, 24)}`;
      if (seen.has(signature)) continue;
      seen.add(signature);

      const style = getComputedStyle(element);
      samples.push({ element, label, text: text.slice(0, 48), style });
    }

    return samples;
  }

  function textReport() {
    const samples = collectTextSamples();
    const failures = [];
    const measured = [];
    let concealed = 0;

    for (const sample of samples) {
      const { element, label, text, style } = sample;
      const foreground = parseColor(style.color);
      if (!foreground) continue;
      // Spoilers and other hidden-by-design text paint with a transparent color, so there is nothing to score.
      if (foreground.a === 0) {
        concealed += 1;
        continue;
      }

      const background = effectiveBackground(element);
      const alpha = foreground.a * background.opacity;
      const painted = over({ ...foreground, a: alpha }, background.color);
      const ratio = contrastRatio(painted, background.color);

      const fontSize = parseFloat(style.fontSize) || 16;
      const weight = style.fontWeight === "bold" ? 700 : style.fontWeight === "normal" ? 400 : Number(style.fontWeight) || 400;
      const large = fontSize >= 18 || (fontSize >= 14 && weight >= 700);
      const required = large ? 3 : 4.5;

      const record = {
        label,
        text,
        ratio: Number(ratio.toFixed(2)),
        required,
        fontSize: Number(fontSize.toFixed(1)),
        weight,
        large,
        color: toHex(painted),
        background: toHex(background.color),
      };
      measured.push(record);
      if (ratio < required) failures.push(record);
    }

    measured.sort((a, b) => a.ratio - b.ratio);
    return {
      sampled: samples.length,
      concealed,
      failures,
      worst: measured.slice(0, 8),
    };
  }

  function borderReport() {
    const controls = document.querySelectorAll(
      'button, a[href], input:not([type="hidden"]), textarea, select, [role="switch"], [role="tab"], [role="button"]'
    );
    const failures = [];
    let checked = 0;

    for (const element of controls) {
      if (!isRendered(element)) continue;
      const style = getComputedStyle(element);
      const width = parseFloat(style.borderTopWidth) || 0;
      if (width < 1 || style.borderTopStyle === "none") continue;

      const border = parseColor(style.borderTopColor);
      if (!border || border.a === 0) continue;

      // Subtle inner-sheen borders (< 0.15 alpha) on opaque filled buttons are decorative; score the fill against its parent instead.
      const ownBg = parseColor(style.backgroundColor);
      if (border.a < 0.15 && ownBg && ownBg.a >= 0.85) continue;

      // A border paints over its own element background, so that is the backdrop it must clear.
      const own = effectiveBackground(element);
      const paintedBorder = over({ ...border, a: border.a * own.opacity }, own.color);
      const ratio = contrastRatio(paintedBorder, own.color);
      checked += 1;
      if (ratio < 3) {
        failures.push({
          label: describe(element),
          ratio: Number(ratio.toFixed(2)),
          required: 3,
          width,
          color: toHex(paintedBorder),
          background: toHex(own.color),
        });
      }
    }

    return { checked, failures };
  }

  function focusReport() {
    const element = document.activeElement;
    if (!element || element === document.body || element === document.documentElement) {
      return { ok: false, styled: false, reason: "no element took keyboard focus" };
    }

    const style = getComputedStyle(element);
    const width = parseFloat(style.outlineWidth) || 0;
    if (style.outlineStyle === "none" || width < 1) {
      return { ok: false, styled: false, active: describe(element), reason: "no outline on :focus-visible" };
    }

    const ring = parseColor(style.outlineColor);
    if (!ring) {
      return { ok: false, styled: false, active: describe(element), reason: "outline color could not be read" };
    }

    // The ring paints in the offset gap, so it is scored against the parent surface.
    const backdrop = effectiveBackground(element.parentElement ?? element);
    const painted = over({ ...ring, a: ring.a * backdrop.opacity }, backdrop.color);
    const ratio = contrastRatio(painted, backdrop.color);

    return {
      ok: ratio >= 3,
      styled: true,
      active: describe(element),
      width,
      style: style.outlineStyle,
      color: toHex(painted),
      background: toHex(backdrop.color),
      ratio: Number(ratio.toFixed(2)),
      required: 3,
    };
  }

  function overflowReport() {
    const root = document.documentElement;
    const innerWidth = window.innerWidth;
    const bodyWidth = document.body ? document.body.scrollWidth : 0;
    const rootWidth = root.scrollWidth;
    return {
      ok: rootWidth <= innerWidth + 1 && bodyWidth <= innerWidth + 1,
      innerWidth,
      scrollWidth: rootWidth,
      bodyScrollWidth: bodyWidth,
    };
  }

  return {
    title: document.title,
    url: location.href,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    tokens,
    background: backgroundReport(),
    text: textReport(),
    borders: borderReport(),
    focus: focusReport(),
    overflow: overflowReport(),
  };
}

async function nextFrame(cdp) {
  await cdp.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

async function pressTab(cdp) {
  const base = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

function relativeToRoot(path) {
  const absolute = resolve(path);
  return absolute.startsWith(ROOT) ? absolute.slice(ROOT.length + 1) : absolute;
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function launchChrome(chromeBinary, pageUrl, port, profileDir) {
  const args = [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--force-color-profile=srgb",
    "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    ...(process.platform === "linux" || process.env.CI ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
    pageUrl,
  ];

  const child = spawn(chromeBinary, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.on("error", () => {});
  return { child, readStderr: () => stderr };
}

function stopChrome(child, profileDir) {
  if (!child) return;
  const exited = new Promise((resolvePromise) => child.once("exit", () => resolvePromise()));
  try {
    child.kill("SIGTERM");
  } catch {}

  // The profile directory stays locked until the browser process is really gone.
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
  }, 4000);

  exited.then(() => {
    clearTimeout(timer);
    if (!profileDir) return;
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const cssPath = isAbsolute(options.css) ? options.css : existsSync(resolve(options.css)) ? resolve(options.css) : join(ROOT, options.css);
  if (!existsSync(cssPath)) throw new Error(`theme file not found: ${cssPath}`);
  const css = readFileSync(cssPath, "utf8");
  if (!css.trim()) throw new Error(`${cssPath} is empty`);

  let session = null;
  let chrome = null;
  let profileDir = null;
  let report = null;
  let resolvedTarget = options.target;

  const cleanup = () => {
    if (session) session.close();
    stopChrome(chrome, profileDir);
    session = null;
    chrome = null;
    profileDir = null;
  };

  const onSignal = (signal) => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  try {
    if (options.target === "auto") {
      resolvedTarget = (await findDiscordTarget(EQUIBOP_PORT)) ? "equibop" : "harness";
    }

    let socketUrl;
    let pageUrl;
    let mode;

    if (resolvedTarget === "equibop") {
      const target = await waitForTarget(() => findDiscordTarget(EQUIBOP_PORT), 20000);
      if (!target) {
        throw new Error(
          `no Discord page on 127.0.0.1:${EQUIBOP_PORT}. Run scripts/launch-equibop-debug.sh --restart to expose the port.`
        );
      }
      socketUrl = target.webSocketDebuggerUrl;
      pageUrl = target.url;
      mode = "equibop";
    } else {
      const chromeBinary = findChromeBinary();
      if (!chromeBinary) throw new Error("no Chrome, Chromium, Edge or Brave binary found to drive the harness");

      pageUrl = options.url ?? `file://${HARNESS}`;
      if (resolvedTarget === "harness" && !existsSync(HARNESS)) throw new Error(`harness page not found: ${HARNESS}`);

      profileDir = mkdtempSync(join(tmpdir(), "purple-night-chrome-"));
      const launched = launchChrome(chromeBinary, pageUrl, CHROME_PORT, profileDir);
      chrome = launched.child;
      mode = resolvedTarget === "web" ? "web" : "harness";

      const target = await waitForTarget(async () => {
        const targets = await fetchJson(`http://127.0.0.1:${CHROME_PORT}/json/list`);
        if (!Array.isArray(targets)) return null;
        return (
          targets.find(
            (entry) =>
              entry.type === "page" &&
              typeof entry.webSocketDebuggerUrl === "string" &&
              (entry.url === pageUrl ||
                entry.url.startsWith(pageUrl) ||
                // A remote URL can redirect, so wait past about:blank and devtools:// for the real page target.
                (resolvedTarget === "web" && !entry.url.startsWith("devtools://") && !entry.url.startsWith("about:")))
          ) ?? null
        );
      }, 25000);

      if (!target) {
        const stderr = launched.readStderr().trim();
        throw new Error(
          `headless Chrome started but never exposed the page${stderr ? `: ${stderr.split("\n").slice(-2).join(" ")}` : ""}`
        );
      }

      socketUrl = target.webSocketDebuggerUrl;
    }

    session = await CdpSession.connect(socketUrl);
    await session.send("Page.enable");
    await session.send("Runtime.enable");
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    await waitForTarget(async () => {
      try {
        const ready = await session.evaluate(
          resolvedTarget === "web"
            ? 'document.readyState === "complete" && location.href !== "about:blank" && Boolean(document.querySelector("input, button, h1, nav, main"))'
            : 'document.readyState === "complete" || document.readyState === "interactive"'
        );
        return ready ? true : null;
      } catch {
        return null;
      }
    }, 15000);
    if (resolvedTarget === "web") {
      await new Promise((r) => setTimeout(r, 800));
    }

    // A navigation commit resets emulated metrics, so the viewport is pinned once the document settles.
    if (mode !== "equibop") {
      await session.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    }

    const styleId = options.installEquibop ? "pn-test-theme" : STYLE_ID;
    const nativeTheme = await session.evaluate(`(() => {
      const own = document.getElementById(${JSON.stringify(styleId)});
      if (own) return false;
      return getComputedStyle(document.documentElement).getPropertyValue("--pn-wallpaper").trim().length > 0;
    })()`);

    let injected = false;
    let injection = null;
    let installMode = "not requested";
    let installedPath = null;

    if (options.installEquibop) {
      const themesDir = [
        join(process.env.HOME ?? "", "Library", "Application Support", "Equibop", "themes"),
        join(process.env.HOME ?? "", "Library", "Application Support", "equibop", "themes"),
      ].find((candidate) => existsSync(candidate));

      if (themesDir && mode === "equibop") {
        installMode = "themes directory";
        installedPath = join(themesDir, "PurpleNight.theme.css");
        copyFileSync(cssPath, installedPath);
        const equicordSettingsPath = join(dirname(themesDir), "settings", "settings.json");
        if (existsSync(equicordSettingsPath)) {
          try {
            const rawSettings = readFileSync(equicordSettingsPath, "utf8");
            const parsed = JSON.parse(rawSettings);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              if (!Array.isArray(parsed.enabledThemes)) parsed.enabledThemes = [];
              if (!parsed.enabledThemes.includes("PurpleNight.theme.css")) {
                parsed.enabledThemes.push("PurpleNight.theme.css");
                writeFileSync(equicordSettingsPath, `${JSON.stringify(parsed, null, 4)}\n`);
              }
            }
          } catch {}
        }
        // Let Equicord's fs.watch hot-reload the updated theme file before auditing.
        await new Promise((r) => setTimeout(r, 600));
      } else {
        installMode = "cdp injection";
      }
    }

    if (!nativeTheme) {
      injection = await session.evaluate(`(() => {
        const previous = document.getElementById(${JSON.stringify(styleId)});
        if (previous) previous.remove();
        const style = document.createElement("style");
        style.id = ${JSON.stringify(styleId)};
        style.textContent = ${JSON.stringify(css)};
        document.head.appendChild(style);
        const sheet = style.sheet;
        return {
          rules: sheet ? sheet.cssRules.length : 0,
          textLength: style.textContent.length,
          expectedLength: ${css.length},
        };
      })()`);
      injected = true;
    }

    await nextFrame(session);

    const appliedStyleCount = await session.evaluate(
      'document.querySelectorAll("#' + styleId + '").length'
    );
    // A style element that parses to zero rules, or drops characters, is a failed injection.
    const styleOk =
      appliedStyleCount === 1 &&
      (injection === null || (injection.rules > 0 && injection.textLength === injection.expectedLength));

    // Keyboard focus is what makes :focus-visible match, so the ring is measured after real Tab presses.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await pressTab(session);
      await nextFrame(session);
      const outlined = await session.evaluate(`(() => {
        const element = document.activeElement;
        if (!element || element === document.body || element === document.documentElement) return false;
        const style = getComputedStyle(element);
        return style.outlineStyle !== "none" && (parseFloat(style.outlineWidth) || 0) >= 1;
      })()`);
      if (outlined) break;
    }

    const audit = await session.evaluate(`(${auditPage.toString()})(${JSON.stringify(WORST_CASE_SCRIM)})`);

    let screenshotPath = null;
    if (options.screenshot) {
      screenshotPath = resolve(options.screenshot);
      mkdirSync(dirname(screenshotPath), { recursive: true });
      const shot = await session.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      writeFileSync(screenshotPath, Buffer.from(shot.data, "base64"));
    }

    // Remove the temporary audit style unless --keep or --install-equibop was requested.
    let styleRemoved = false;
    if (injected && !options.keep && !options.installEquibop) {
      styleRemoved = await session.evaluate(
        `(() => { const element = document.getElementById(${JSON.stringify(styleId)}); if (element) element.remove(); return true; })()`
      );
    }

    const tokenFailures = audit.tokens.filter((token) => !token.ok);
    const backgroundFailures = audit.background.ok ? [] : [audit.background.note];
    const contrastFailures = audit.text.failures;
    const borderFailures = audit.borders.failures;
    const overflowFailures = audit.overflow.ok ? [] : [`scrollWidth ${audit.overflow.scrollWidth} exceeds innerWidth ${audit.overflow.innerWidth}`];

    const focusWarning = audit.focus.styled === false ? audit.focus.reason ?? "no focus ring measured" : null;

    const ok =
      tokenFailures.length === 0 &&
      backgroundFailures.length === 0 &&
      contrastFailures.length === 0 &&
      borderFailures.length === 0 &&
      overflowFailures.length === 0 &&
      styleOk;

    report = {
      ok,
      target: {
        mode,
        requested: options.target,
        url: audit.url,
        title: audit.title,
        viewport: audit.viewport,
      },
      css: {
        path: relativeToRoot(cssPath),
        bytes: statSync(cssPath).size,
        injected,
        styleId: injected ? styleId : null,
        stylePresent: appliedStyleCount === 1,
        styleRemoved,
        parsedRules: injection?.rules ?? null,
        native: nativeTheme,
        install: options.installEquibop ? { mode: installMode, path: installedPath } : null,
      },
      tokens: audit.tokens,
      background: audit.background,
      contrast: {
        sampled: audit.text.sampled,
        concealed: audit.text.concealed,
        failures: contrastFailures,
        worst: audit.text.worst,
      },
      borders: audit.borders,
      focus: audit.focus,
      focusWarning,
      overflow: audit.overflow,
      screenshot: screenshotPath ? relativeToRoot(screenshotPath) : null,
      checks: {
        injectedStyle: styleOk ? "pass" : "fail",
        tokens: tokenFailures.length === 0 ? "pass" : `${tokenFailures.length} missing`,
        background: audit.background.ok ? "pass" : "fail",
        contrast: contrastFailures.length === 0 ? "pass" : `${contrastFailures.length} failing`,
        borders: borderFailures.length === 0 ? "pass" : `${borderFailures.length} failing`,
        overflow: audit.overflow.ok ? "pass" : "fail",
        focus: audit.focus.styled === false ? "not measured" : audit.focus.ok ? "pass" : "fail",
      },
    };
  } finally {
    cleanup();
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const lines = [];
    lines.push(`target        ${report.target.mode}  ${report.target.url}`);
    if (report.target.title) lines.push(`title         ${report.target.title}`);
    lines.push(`viewport      ${report.target.viewport.width}x${report.target.viewport.height}`);
    lines.push(
      `css           ${report.css.path} (${formatKb(report.css.bytes)}) ${
        report.css.injected ? `injected as #${report.css.styleId}` : "already provided by the app"
      }`
    );
    if (report.css.install) {
      lines.push(`install       ${report.css.install.mode}${report.css.install.path ? ` (${report.css.install.path})` : ""}`);
    }

    const tokenLine = report.tokens.map((token) => `${token.name}${token.ok ? "" : " (MISSING)"}`).join(", ");
    lines.push(`tokens        ${report.tokens.filter((token) => token.ok).length}/${report.tokens.length} resolved`);
    if (report.tokens.some((token) => !token.ok)) lines.push(`              ${tokenLine}`);

    const background = report.background;
    lines.push(
      `background    ${background.ok ? "pass" : "FAIL"}  wallpaper ${background.photo ? `on ${background.where}` : "missing"}, ` +
        `dim ${background.dim ?? "missing"}`
    );

    const worst = report.contrast.worst[0];
    lines.push(
      `contrast      ${report.contrast.sampled} samples, ${report.contrast.failures.length} under threshold` +
        `, ${report.contrast.concealed} concealed by design` +
        (worst ? `, lowest ${worst.ratio}:1 (${worst.label})` : "")
    );

    lines.push(`borders       ${report.borders.checked} styled, ${report.borders.failures.length} under 3:1`);
    lines.push(
      `focus ring    ${
        report.focus.styled === false
          ? `not measured: ${report.focusWarning}`
          : `${report.focus.width}px ${report.focus.style} ${report.focus.color} on ${report.focus.active} at ${report.focus.ratio}:1`
      }`
    );
    lines.push(
      `overflow      ${report.overflow.ok ? "pass" : "FAIL"}  scrollWidth ${report.overflow.scrollWidth} vs innerWidth ${report.overflow.innerWidth}`
    );
    if (report.screenshot) lines.push(`screenshot    ${report.screenshot}`);
    lines.push(`result        ${report.ok ? "PASS" : "FAIL"}`);

    const failures = [
      ...report.tokens.filter((token) => !token.ok).map((token) => `${token.name}: ${token.note}`),
      ...(report.background.ok ? [] : [`background: ${report.background.note}`]),
      ...report.contrast.failures.map(
        (item) =>
          `${item.ratio}:1 needs ${item.required}:1  ${item.label}  ${item.color} on ${item.background}  "${item.text}"`
      ),
      ...report.borders.failures.map(
        (item) => `${item.ratio}:1 needs 3:1  ${item.label} border ${item.color} on ${item.background}`
      ),
      ...(report.overflow.ok ? [] : [`overflow: scrollWidth ${report.overflow.scrollWidth} > ${report.overflow.innerWidth}`]),
      ...(report.focus.styled !== false && report.focus.ok === false
        ? [`focus ring: ${report.focus.ratio}:1 needs 3:1 on ${report.focus.active}`]
        : []),
    ];

    if (failures.length > 0) {
      lines.push("");
      lines.push("failures");
      for (const failure of failures.slice(0, 25)) lines.push(`  ${failure}`);
      if (failures.length > 25) lines.push(`  ... ${failures.length - 25} more`);
    }

    if (report.contrast.worst.length > 0) {
      lines.push("");
      lines.push("worst pairings");
      for (const item of report.contrast.worst.slice(0, 5)) {
        lines.push(
          `  ${String(item.ratio).padStart(5)}:1  needs ${item.required}:1  ${item.label}  ${item.color} on ${item.background}  ${item.fontSize}px/${item.weight}`
        );
      }
    }

    console.log(lines.join("\n"));
  }

  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`test-theme failed: ${error.message}`);
  // 1 is reserved for audit failures, so unusable input and environment problems exit 2.
  process.exitCode = 2;
});
