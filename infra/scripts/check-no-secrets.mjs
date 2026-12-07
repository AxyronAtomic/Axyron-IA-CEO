import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const IGNORE_DIRS = new Set([".git", "node_modules", "dist", "data", ".tmp", "coverage"]);
const ALLOW_BASENAMES = new Set([".env.example"]);
const TEXT_EXT = new Set([".ts", ".js", ".mjs", ".cjs", ".json", ".md", ".yml", ".yaml", ".sql", ".txt", ".toml", ".env", ".example", ""]);

const PATTERNS = [
  { name: "private-key", re: /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/ },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "github-pat", re: /\bghp_[A-Za-z0-9]{36}\b/ },
  { name: "github-fine-grained-pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "stripe-secret", re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "generic-secret-assignment", re: /\b(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)\s*[:=]\s*["'](?!\s*$)(?!changeme)(?!example)(?!your_)(?!<)(?!\$\{)[A-Za-z0-9_\-./+=]{8,}["']/i },
];

function isProbablyText(file) {
  const base = file.split("/").pop() ?? file;
  if (base.startsWith(".env") && !ALLOW_BASENAMES.has(base)) return false; // don't read real env files
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot) : "";
  return TEXT_EXT.has(ext) || base === ".env.example" || base === ".gitignore";
}

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (IGNORE_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

const findings = [];
for (const file of walk(root)) {
  const rel = relative(root, file);
  const base = rel.split("/").pop() ?? rel;
  if (base.startsWith(".env") && !ALLOW_BASENAMES.has(base)) continue; // never inspect real env files
  if (!isProbablyText(file)) continue;
  let content;
  try { content = readFileSync(file, "utf8"); } catch { continue; }
  // skip very large files
  if (content.length > 500_000) continue;
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    // allow obvious placeholders in env example
    if (rel === ".env.example") continue;
    for (const p of PATTERNS) {
      if (p.re.test(line)) {
        findings.push({ file: rel, line: i + 1, pattern: p.name });
      }
    }
  }
}

if (findings.length > 0) {
  console.error("[check-no-secrets] Potential secrets detected:");
  for (const f of findings) {
    console.error(` - ${f.file}:${f.line} (${f.pattern})`);
  }
  process.exit(1);
}
console.log("[check-no-secrets] OK - no obvious secrets detected.");
