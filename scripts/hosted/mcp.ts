// Hosted, stateless MCP server (streamable HTTP) at https://steinwall.dev/mcp. Stores nothing.
import { checkExtension, checkShell, MAX_CHARS } from "./check.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TOOLS = [
  {
    name: "scan_extension",
    title: "Scan a skill, plugin or MCP config",
    description: "Check the text of a skill (SKILL.md), hook script, plugin file or MCP config for malicious patterns before installing it: prompt injection, hidden text, remote code execution, data exfiltration, known-bad packages. Rule-based; a clean result is not a guarantee. The text is sent to steinwall.dev and not stored, so do not include secrets.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", maxLength: MAX_CHARS, description: "Full text of the file" },
        filename: { type: "string", maxLength: 200, description: "File name such as SKILL.md, install.sh or .mcp.json. Decides which rules apply." },
      },
      required: ["content", "filename"], additionalProperties: false,
    },
    annotations,
  },
  {
    name: "check_shell_command",
    title: "Check a shell command",
    description: "Check a shell command for destructive or risky actions before running it: recursive deletes, history-rewriting git commands, downloads piped into a shell, access to secret files. Does not run the command. The text is sent to steinwall.dev and not stored, so do not include secrets.",
    inputSchema: {
      type: "object",
      properties: { command: { type: "string", maxLength: 10_000 } },
      required: ["command"], additionalProperties: false,
    },
    annotations,
  },
];

type Rpc = { id?: string | number | null; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } };

function call(name: string | undefined, args: Record<string, unknown>): { text: string; isError?: boolean } {
  if (name === "scan_extension") {
    const { content, filename } = args;
    if (typeof content !== "string" || typeof filename !== "string" || content.length > MAX_CHARS || filename.length > 200) return { text: "content and filename are required (content up to 200,000 characters)", isError: true };
    const { verdict, findings } = checkExtension(content, filename);
    const label = { ok: "NO KNOWN PATTERN FOUND (not a security guarantee)", warn: "SUSPICIOUS", block: "DO NOT INSTALL without review" }[verdict];
    return { text: [label, ...findings.slice(0, 20).map((f) => `- [${f.severity}] ${f.ruleId}${f.line ? ` (line ${f.line})` : ""}: ${f.excerpt}`)].join("\n") };
  }
  if (name === "check_shell_command") {
    const { command } = args;
    if (typeof command !== "string" || !command || command.length > 10_000) return { text: "command is required (up to 10,000 characters)", isError: true };
    const { verdict, rules } = checkShell(command);
    return { text: { ok: "NO KNOWN RISK FOUND (not a guarantee)", ask: `ASK THE USER FIRST: ${rules.join(", ")}`, deny: `DO NOT RUN: ${rules.join(", ")}` }[verdict] };
  }
  return { text: `unknown tool ${name}`, isError: true };
}

export async function handleMcp(request: Request): Promise<Response> {
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, accept, mcp-protocol-version, mcp-session-id", "X-Content-Type-Options": "nosniff" };
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
  const fail = (code: number, message: string, status: number, id: Rpc["id"] = null) => json({ jsonrpc: "2.0", id, error: { code, message } }, status);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return new Response("SteinWall MCP server. Use POST (streamable HTTP).", { status: 405, headers: { ...headers, Allow: "POST, OPTIONS" } });
  if (Number(request.headers.get("content-length") ?? 0) > 1_000_000) return fail(-32600, "request too large", 413);
  const raw = await request.text();
  if (raw.length > 1_000_000) return fail(-32600, "request too large", 413);
  let rpc: Rpc;
  try { rpc = JSON.parse(raw) as Rpc; } catch { return fail(-32700, "parse error", 400); }
  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) || typeof rpc.method !== "string") return fail(-32600, "invalid request", 400);
  if (rpc.id === undefined || rpc.id === null) return new Response(null, { status: 202, headers });
  const reply = (result: unknown) => json({ jsonrpc: "2.0", id: rpc.id, result });
  switch (rpc.method) {
    case "initialize": {
      const asked = rpc.params?.protocolVersion ?? "";
      return reply({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "steinwall-scanner", title: "SteinWall Scanner", version: "1.0.0", websiteUrl: "https://steinwall.dev/scan/" } });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      const r = call(rpc.params?.name, rpc.params?.arguments ?? {});
      return reply({ content: [{ type: "text", text: r.text }], isError: r.isError ?? false });
    }
    default: return fail(-32601, `method not found: ${rpc.method}`, 200, rpc.id);
  }
}
