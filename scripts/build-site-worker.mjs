// Bundles site/ into one Worker module, so a deploy needs no separate asset upload.
// Applies site/_headers (the /* block) and site/_redirects. Run by `npx wrangler deploy` in the repo root.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const site = join(root, "site");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".svg": "image/svg+xml", ".png": "image/png",
};

// Discovery files whose type does not follow from the extension.
const SPECIAL = {
  "mcp-registry-auth": "text/plain; charset=utf-8", "ai-catalog.json": "application/ai-catalog+json", "server-card": "application/mcp-server-card+json",
};

const stubs = join(root, "scripts", "hosted", "node-stubs.ts");
const shared = {
  bundle: true, format: "esm", target: "es2022", minify: true, legalComments: "none", logLevel: "warning",
  alias: { "node:fs": stubs, "node:os": stubs, "node:path": stubs }, define: { "process.env.STEINWALL_HOME": "undefined", SharedArrayBuffer: "ArrayBuffer" },
};
// The scanner page: site/scan.js is generated, but committed so the site also works as plain files.
await build({ ...shared, entryPoints: [join(root, "scripts", "hosted", "scan-page.ts")], outfile: join(site, "scan.js") });
await build({ ...shared, format: "iife", entryPoints: [join(root, "scripts", "hosted", "calc-page.ts")], outfile: join(site, "calculator.js") });

const files = {};
for (const entry of readdirSync(site, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || entry.name.startsWith("_")) continue;
  const full = join(entry.parentPath, entry.name);
  const type = SPECIAL[entry.name] ?? TYPES[extname(entry.name)];
  if (!type) throw new Error(`No content type for ${full}`);
  const body = readFileSync(full);
  files["/" + relative(site, full).replaceAll("\\", "/")] = {
    type, etag: `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`, body: body.toString("base64"),
  };
}
const lines = (name) => readFileSync(join(site, name), "utf8").split(/\r?\n/);
const headers = lines("_headers").filter((l) => /^\s+\S/.test(l)).map((l) => {
  const i = l.indexOf(":");
  return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
});
const redirects = lines("_redirects").map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 3)
  .map(([from, to, status]) => [from, to, Number(status)]);

const out = join(root, ".wrangler", "site-worker");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "data.js"),
  `export const files = ${JSON.stringify(files)};\nexport const headers = ${JSON.stringify(headers)};\nexport const redirects = ${JSON.stringify(redirects)};\n`);
await build({
  ...shared, entryPoints: [join(root, "scripts", "hosted", "site-worker.js")], outfile: join(out, "index.js"),
  alias: { ...shared.alias, "site-data": join(out, "data.js") },
});
console.log(`site worker: ${Object.keys(files).length} files`);
