// Text-only entry points to the plugin's scanner and guard, shared by /scan/ and the hosted MCP server.
import { DEFAULT_CONFIG } from "../../src/core/config.js";
import { checkCommand } from "../../src/core/guard/index.js";
import { contextFor, type Finding, scanMcpConfig, scanText, sortFindings, verdictOf, type Verdict } from "../../src/core/scanner/index.js";

export const MAX_CHARS = 200_000;

export function checkExtension(content: string, filename: string): { verdict: Verdict; findings: Finding[] } {
  const findings = scanText(content, filename, contextFor(filename) ?? "instructions");
  if (/\.jsonc?$/i.test(filename)) {
    try {
      const config = JSON.parse(content) as { mcpServers?: unknown };
      if (config?.mcpServers) findings.push(...scanMcpConfig(config, filename));
    } catch { /* Not valid JSON: the text rules above still apply. */ }
  }
  return { verdict: verdictOf(findings), findings: sortFindings(findings) };
}

export function checkShell(command: string): { verdict: "deny" | "ask" | "ok"; rules: string[] } {
  const findings = checkCommand(command, DEFAULT_CONFIG).filter((f) => f.rule !== "self-protect");
  const verdict = findings.some((f) => f.severity === "deny") ? "deny" : findings.length ? "ask" : "ok";
  return { verdict, rules: [...new Set(findings.map((f) => f.rule as string))] };
}
