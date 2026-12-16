#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE_JSON = join(ROOT, "package.json");
const SOURCE_CSS = join(ROOT, "src", "purple-night.css");
const BUILT_CSS = join(ROOT, "PurpleNight.theme.css");

function extractCssVersion(content, filePath) {
  const header = content.match(/^\/\*\*[\s\S]*?\*\//);
  if (!header) {
    throw new Error(`${filePath} is missing its /** */ metadata header`);
  }
  const match = header[0].match(/@version\s+(\S+)/);
  if (!match) {
    throw new Error(`${filePath} metadata header is missing @version`);
  }
  return match[1];
}

function main() {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  const pkgVersion = typeof pkg.version === "string" ? pkg.version.trim() : "";
  if (!pkgVersion) {
    throw new Error(`missing valid version in ${PACKAGE_JSON}`);
  }

  const sourceCss = readFileSync(SOURCE_CSS, "utf8");
  const builtCss = readFileSync(BUILT_CSS, "utf8");

  const sourceVersion = extractCssVersion(sourceCss, SOURCE_CSS);
  const builtVersion = extractCssVersion(builtCss, BUILT_CSS);

  const errors = [];
  if (sourceVersion !== pkgVersion) {
    errors.push(`src/purple-night.css @version (${sourceVersion}) !== package.json (${pkgVersion})`);
  }
  if (builtVersion !== pkgVersion) {
    errors.push(`PurpleNight.theme.css @version (${builtVersion}) !== package.json (${pkgVersion})`);
  }
  if (sourceCss.includes("[REPO_URL]") || builtCss.includes("[REPO_URL]")) {
    errors.push("found unreplaced [REPO_URL] placeholder in CSS metadata");
  }

  if (errors.length > 0) {
    console.error("version sync check failed:");
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }

  console.log(`version sync  ok (${pkgVersion})`);
}

main();
