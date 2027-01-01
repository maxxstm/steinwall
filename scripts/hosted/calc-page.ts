/** Cost calculator page (site/calculator/). Prices come from src/core/pricing.ts. */
import { costUsd, ZERO_USAGE } from "../../src/core/pricing.js";

export const MODELS: [string, string][] = [
  ["claude-opus-5-6", "Opus 5.6"], ["claude-sonnet-5-6", "Sonnet 5.6"], ["claude-haiku-5-5", "Haiku 5.5"], ["claude-fable-5-2", "Fable 5.2"],
  ["claude-opus-5", "Opus 5"], ["claude-sonnet-4-6", "Sonnet 4.6"], ["claude-haiku-4-5", "Haiku 4.5"],
];
export interface Input { start: number; end: number; requests: number; output: number; breaks: number; ttl: "5m" | "1h" }

/** One session: the context grows evenly from start to end; a break longer than the cache lifetime rewrites all of it. */
export function session(model: string, i: Input) {
  const n = Math.max(1, Math.round(i.requests));
  const end = Math.max(i.start, i.end);
  const breaks = Math.min(Math.max(0, Math.round(i.breaks)), n - 1);
  const cold = new Set(Array.from({ length: breaks }, (_, k) => Math.round(((k + 1) * n) / (breaks + 1))).map((x) => Math.min(Math.max(x, 1), n - 1)));
  const out = { total: 0, output: 0, read: 0, write: 0, cold: 0 };
  let prev = 0;
  for (let r = 0; r < n; r++) {
    const ctx = n === 1 ? end : i.start + ((end - i.start) * r) / (n - 1);
    const isCold = cold.has(r);
    const read = isCold ? 0 : prev;
    const write = ctx - read;
    const w = i.ttl === "1h" ? { cacheWrite1h: write } : { cacheWrite5m: write };
    const total = costUsd(model, { ...ZERO_USAGE, ...w, cacheRead: read, output: i.output });
    const noOut = costUsd(model, { ...ZERO_USAGE, ...w, cacheRead: read });
    // Zero-price the parts by difference, so long-context rates stay consistent within a request.
    const scale = noOut / (costUsd(model, { ...ZERO_USAGE, ...w }) * (write ? 1 : 0) + costUsd(model, { ...ZERO_USAGE, cacheRead: read }) || 1);
    const readCost = costUsd(model, { ...ZERO_USAGE, cacheRead: read }) * scale;
    out.total += total;
    out.output += total - noOut;
    out.read += readCost;
    if (isCold) out.cold += noOut; else out.write += noOut - readCost;
    prev = ctx;
  }
  return out;
}

if (typeof document !== "undefined") {
  const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
  const usd = (v: number) => "$" + (v < 1000 ? v.toFixed(2) : Math.round(v).toLocaleString("en-US"));
  const num = (id: string, min: number, max: number) => Math.min(max, Math.max(min, Number($(id).value) || 0));
  const row = (...c: string[]) => `<tr>${c.map((x, k) => (k ? `<td>${x}</td>` : `<th scope="row">${x}</th>`)).join("")}</tr>`;
  ($("c-model") as unknown as HTMLSelectElement).innerHTML = MODELS.map(([id, name]) => `<option value="${id}">${name}</option>`).join("");
  const run = () => {
    const i: Input = {
      start: num("c-start", 0, 1000) * 1000, end: num("c-end", 0, 1000) * 1000, requests: num("c-req", 1, 5000),
      output: num("c-out", 0, 100000), breaks: num("c-breaks", 0, 100), ttl: $("c-ttl").value as "5m" | "1h",
    };
    const perMonth = num("c-sessions", 0, 1000) * num("c-days", 0, 31);
    const model = $("c-model").value;
    const s = session(model, i);
    const pct = (v: number) => (s.total ? Math.round((v / s.total) * 100) : 0) + "%";
    $("c-total").innerHTML = `<strong>${usd(s.total)}</strong> per session, <strong>${usd(s.total * perMonth)}</strong> per month`;
    $("c-parts").innerHTML = row("Claude’s output", usd(s.output), pct(s.output)) + row("Re-reading the context from cache", usd(s.read), pct(s.read))
      + row("New context", usd(s.write), pct(s.write)) + row("Rebuilding the cache after breaks", usd(s.cold), pct(s.cold));
    $("c-models").innerHTML = MODELS.map(([id, name]) => { const t = session(id, i).total; return row(name, usd(t), usd(t * perMonth)); }).join("");
  };
  for (const el of document.querySelectorAll("#calc input, #calc select")) el.addEventListener("input", run);
  run();
}
