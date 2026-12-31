// Serves the files bundled by build-site-worker.mjs with the same URLs as Workers static assets:
// /docs/ serves docs/index.html, /agb serves agb.html, /agb.html and /docs redirect to those.
import { files, headers, redirects } from "site-data";
import { handleMcp } from "./mcp.ts";

const bodies = new Map();
const bodyOf = (path) => {
  if (!bodies.has(path)) bodies.set(path, Uint8Array.from(atob(files[path].body), (c) => c.charCodeAt(0)));
  return bodies.get(path);
};
const has = (path) => Object.hasOwn(files, path);

function route(path) {
  for (const [from, to, status] of redirects) {
    const match = from.endsWith("/*") ? path === from.slice(0, -2) || path.startsWith(from.slice(0, -1)) : path === from;
    if (match) return { to, status };
  }
  if (path.endsWith("/index.html") && has(path)) return { to: path.slice(0, -10), status: 307 };
  if (path.endsWith("/")) {
    if (has(`${path}index.html`)) return { file: `${path}index.html` };
    if (has(`${path.slice(0, -1)}.html`)) return { to: path.slice(0, -1), status: 307 };
    return null;
  }
  if (path.endsWith(".html") && has(path)) return { to: path.slice(0, -5), status: 307 };
  if (has(path)) return { file: path };
  if (has(`${path}.html`)) return { file: `${path}.html` };
  if (has(`${path}/index.html`)) return { to: `${path}/`, status: 307 };
  return null;
}

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") return handleMcp(request);
    const h = new Headers(headers);
    if (request.method !== "GET" && request.method !== "HEAD") {
      h.set("Allow", "GET, HEAD");
      return new Response("Method not allowed", { status: 405, headers: h });
    }
    const hit = route(url.pathname);
    if (!hit) return new Response("Not found", { status: 404, headers: h });
    if (hit.to) {
      const [path, hash] = hit.to.split("#");
      h.set("Location", path + url.search + (hash ? `#${hash}` : ""));
      return new Response(null, { status: hit.status, headers: h });
    }
    const { type, etag } = files[hit.file];
    h.set("Content-Type", type);
    h.set("ETag", etag);
    h.set("Cache-Control", "public, max-age=0, must-revalidate");
    if ((request.headers.get("If-None-Match") ?? "").includes(etag)) return new Response(null, { status: 304, headers: h });
    return new Response(request.method === "HEAD" ? null : bodyOf(hit.file), { headers: h });
  },
};
