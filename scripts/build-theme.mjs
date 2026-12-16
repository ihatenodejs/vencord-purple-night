#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE_JSON = join(ROOT, "package.json");
const SOURCE = join(ROOT, "src", "purple-night.css");
const WALLPAPER = join(ROOT, "assets", "purple-night-skyline.jpg");
const OUTPUT = join(ROOT, "PurpleNight.theme.css");
const PLACEHOLDER = "/* __PN_WALLPAPER_PLACEHOLDER__ */";
const MAX_WIDTH = 1600;
const JPEG_QUALITY = 76;

const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function readPackageVersion() {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  if (typeof pkg.version !== "string" || !pkg.version.trim()) {
    throw new Error(`missing valid version in ${PACKAGE_JSON}`);
  }
  return pkg.version.trim();
}

function stampVersion(css, version) {
  return css.replace(/^(\s*\*\s+@version\s+)\S+/m, `$1${version}`);
}

async function trySharp() {
  try {
    const { default: sharp } = await import("sharp");
    return await sharp(WALLPAPER)
      .rotate()
      .resize({ width: MAX_WIDTH, height: MAX_WIDTH, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer();
  } catch {
    return null;
  }
}

function hasSips() {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("sips", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// sharp gives identical output on Linux CI and macOS; sips and the raw asset are fallbacks.
async function buildWallpaperDataUri() {
  const viaSharp = await trySharp();
  const viaSips = viaSharp ? null : trySips();
  const bytes = viaSharp ?? viaSips ?? readFileSync(WALLPAPER);
  const origin = viaSharp
    ? `sharp max ${MAX_WIDTH}px jpeg q${JPEG_QUALITY}`
    : viaSips
      ? `sips -Z ${MAX_WIDTH} jpeg q${JPEG_QUALITY}`
      : "original asset";

  for (let i = 0; i < JPEG_MAGIC.length; i += 1) {
    if (bytes[i] !== JPEG_MAGIC[i]) {
      throw new Error(`${WALLPAPER} is not a JPEG, so the embedded image cannot be trusted`);
    }
  }

  return {
    uri: `url("data:image/jpeg;base64,${bytes.toString("base64")}")`,
    bytes: bytes.length,
    origin,
  };
}

function trySips() {
  if (!hasSips()) return null;
  const dir = mkdtempSync(join(tmpdir(), "purple-night-"));
  const out = join(dir, "wallpaper.jpg");
  try {
    execFileSync(
      "sips",
      ["-Z", String(MAX_WIDTH), "-s", "format", "jpeg", "-s", "formatOptions", String(JPEG_QUALITY), WALLPAPER, "--out", out],
      { stdio: "ignore" }
    );
    return readFileSync(out);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Comments and quoted strings can hold braces, so they are skipped before counting.
function bracesBalanced(css) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i];
    const next = css[i + 1];
    if (quote) {
      if (char === "\\") i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) return { ok: false, reason: "unterminated comment" };
      i = end + 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth < 0) return { ok: false, reason: "closing brace without an opening brace" };
    }
  }
  if (depth !== 0) return { ok: false, reason: `${depth} unclosed brace(s)` };
  return { ok: true };
}

const METADATA = [
  ["@name", /@name\s+Purple Night\b/],
  ["@description", /@description\s+\S/],
  ["@author", /@author\s+\S/],
  ["@version", /@version\s+\S/],
  ["@website", /@website\s+\S/],
  ["@source", /@source\s+\S/],
];

function validate(css) {
  const errors = [];

  const headerMatch = css.match(/^\/\*\*[\s\S]*?\*\//);
  if (!headerMatch) {
    errors.push("missing the /** */ metadata header at the top of the file");
  } else {
    for (const [field, pattern] of METADATA) {
      if (!pattern.test(headerMatch[0])) errors.push(`metadata header is missing ${field}`);
    }
  }

  const braces = bracesBalanced(css);
  if (!braces.ok) errors.push(`unbalanced CSS braces: ${braces.reason}`);

  if (css.includes(PLACEHOLDER)) errors.push("the wallpaper placeholder was not replaced");

  const embedded = /url\("data:image\/jpeg;base64,([A-Za-z0-9+/=]+)"\)/.exec(css);
  if (!embedded) {
    errors.push("no data:image/jpeg;base64 URI found in the built file");
  } else if (embedded[1].length < 1024) {
    errors.push(`the embedded image is too small to be real (${embedded[1].length} base64 chars)`);
  }

  return errors;
}

async function main() {
  const syncSource = process.argv.includes("--sync");
  const version = readPackageVersion();

  let source = readFileSync(SOURCE, "utf8");
  if (!source.includes(PLACEHOLDER)) {
    throw new Error(`${SOURCE} no longer contains ${PLACEHOLDER}, so the wallpaper cannot be injected`);
  }

  if (syncSource) {
    const synced = stampVersion(source, version);
    if (synced !== source) {
      writeFileSync(SOURCE, synced);
      source = synced;
    }
  }

  const wallpaper = await buildWallpaperDataUri();
  const built = stampVersion(source.replace(PLACEHOLDER, wallpaper.uri), version);

  writeFileSync(OUTPUT, built);

  const errors = validate(built);
  if (errors.length > 0) {
    console.error(`build failed: ${errors.length} problem(s) in ${OUTPUT}`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }

  const outKb = (statSync(OUTPUT).size / 1024).toFixed(0);
  const imgKb = (wallpaper.bytes / 1024).toFixed(0);
  console.log(`version       ${version}`);
  console.log(`source        ${SOURCE} (${(Buffer.byteLength(source) / 1024).toFixed(0)} KB)`);
  console.log(`wallpaper     ${imgKb} KB from ${wallpaper.origin}`);
  console.log(`output        ${OUTPUT} (${outKb} KB)`);
  console.log("checks        metadata header, balanced braces, embedded image: pass");
}

main().catch((error) => {
  console.error(error?.stack ?? String(error));
  process.exitCode = 1;
});
