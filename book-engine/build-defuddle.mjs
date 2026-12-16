/**
 * [INPUT]: book-engine/src/sip-defuddle.js, defuddle@0.19.13 (MIT), and esbuild
 * [OUTPUT]: ext/sip-native/assets/sip-defuddle.js.gz offline browser bundle for WKWebView Defuddle extraction
 * [POS]: Build-time bundler run when updating Defuddle; Sip runtime embeds the prebuilt .js.gz with zero external Node dependency
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const scratchModules = process.env.DEFUDDLE_NODE_MODULES
  || path.resolve(repoRoot, "node_modules");

const { build } = await import(path.join(scratchModules, "esbuild", "lib", "main.js"));
const license = await readFile(path.join(scratchModules, "defuddle", "LICENSE"), "utf8").catch(() => "MIT License (kepano/defuddle)");

const bundle = await build({
  entryPoints: [path.join(__dirname, "src", "sip-defuddle.js")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: ["safari16", "chrome118"],
  minify: true,
  write: false,
  nodePaths: [scratchModules],
  banner: { js: `/*! Defuddle (Obsidian Web Clipper)\n${license.trim()} */` },
});

const js = bundle.outputFiles[0].text;
const gz = gzipSync(Buffer.from(js, "utf8"), { level: 9 });
const outPath = path.join(repoRoot, "ext", "sip-native", "assets", "sip-defuddle.js.gz");
await writeFile(outPath, gz);
console.log(`Built ${outPath} (${(js.length / 1024).toFixed(1)} KB raw -> ${(gz.length / 1024).toFixed(1)} KB gz)`);
