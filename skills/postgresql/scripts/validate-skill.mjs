import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const skillDir = path.join(rootDir, "skills", "postgresql");

const ALLOWED_PLUGIN_FIELDS = new Set([
  "name",
  "description",
  "logo",
  "suggestedPrompts",
  "displayName",
  "version",
  "author",
  "homepage",
  "repository",
  "disabled",
]);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

// 1. Validate plugin.json
const pluginPath = path.join(rootDir, "plugin.json");
assert(fs.existsSync(pluginPath), "Missing plugin.json at repo root");
const plugin = JSON.parse(fs.readFileSync(pluginPath, "utf8"));

assert(typeof plugin.name === "string" && /^[a-z0-9-]+$/.test(plugin.name), "plugin.json name must be lowercase kebab-case");
assert(typeof plugin.description === "string" && plugin.description.length > 20, "plugin.json description is missing or too short");

for (const key of Object.keys(plugin)) {
  assert(ALLOWED_PLUGIN_FIELDS.has(key), `Unknown top-level field in plugin.json: ${key}`);
}

if (plugin.logo) {
  const logoPath = path.join(rootDir, plugin.logo);
  assert(fs.existsSync(logoPath), `plugin.json logo not found: ${plugin.logo}`);
}

if (plugin.suggestedPrompts) {
  assert(
    Array.isArray(plugin.suggestedPrompts) && plugin.suggestedPrompts.length <= 3,
    "plugin.json suggestedPrompts must be an array of at most 3 items"
  );
}

// 2. Validate SKILL.md frontmatter
const skillMdPath = path.join(skillDir, "SKILL.md");
assert(fs.existsSync(skillMdPath), "Missing skills/postgresql/SKILL.md");
const skillMd = fs.readFileSync(skillMdPath, "utf8");
const fmMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
assert(fmMatch, "SKILL.md must begin with YAML frontmatter");
assert(/\bname:\s*postgresql\b/.test(fmMatch[1]), "SKILL.md frontmatter must declare name: postgresql");
assert(/\bdescription:/.test(fmMatch[1]), "SKILL.md frontmatter must declare description");

// 3. Validate all relative markdown links across SKILL.md and rules/*.md
const mdFiles = [
  skillMdPath,
  ...fs
    .readdirSync(path.join(skillDir, "rules"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(skillDir, "rules", f)),
];

const linkRegex = /\[[^\]]+\]\((\.[^)#\s]+)(?:#[^)]*)?\)/g;
for (const file of mdFiles) {
  const content = fs.readFileSync(file, "utf8");
  let match;
  while ((match = linkRegex.exec(content)) !== null) {
    const target = path.resolve(path.dirname(file), match[1]);
    assert(fs.existsSync(target), `Broken relative link in ${path.relative(rootDir, file)}: ${match[1]}`);
  }
}

// 4. Validate plugin always-on rules/AGENTS.md
const agentsMdPath = path.join(rootDir, "rules", "AGENTS.md");
assert(fs.existsSync(agentsMdPath), "Missing rules/AGENTS.md for plugin");
const agentsMd = fs.readFileSync(agentsMdPath, "utf8");
assert(!agentsMd.startsWith("---"), "Plugin rules/AGENTS.md must be plain markdown with no YAML frontmatter");
assert(Buffer.byteLength(agentsMd, "utf8") <= 24000, "rules/AGENTS.md exceeds 24,000 byte limit");

// 5. Validate mcp_config.json
const mcpConfigPath = path.join(rootDir, "mcp_config.json");
assert(fs.existsSync(mcpConfigPath), "Missing mcp_config.json for plugin");
const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8"));
assert(mcpConfig.mcpServers && typeof mcpConfig.mcpServers === "object", "mcp_config.json must define mcpServers");
for (const [serverName, serverCfg] of Object.entries(mcpConfig.mcpServers)) {
  assert(serverName.startsWith("postgresql"), `MCP server name must be prefixed with "postgresql": ${serverName}`);
  assert(
    (typeof serverCfg.command === "string" && serverCfg.command.length > 0) || typeof serverCfg.url === "string",
    `MCP server ${serverName} must specify command or url`
  );
}

// 6. Validate evals.json
const evalsPath = path.join(skillDir, "evals", "evals.json");
assert(fs.existsSync(evalsPath), "Missing evals/evals.json");
const evals = JSON.parse(fs.readFileSync(evalsPath, "utf8"));
assert(evals.skill_name === "postgresql", "evals.json skill_name must be postgresql");
assert(Array.isArray(evals.evals) && evals.evals.length >= 5, "evals.json must contain at least 5 eval cases");

console.log(
  `Validated postgresql-skill: plugin.json, SKILL.md, ${mdFiles.length - 1} rule files, and ${evals.evals.length} eval cases.`
);
