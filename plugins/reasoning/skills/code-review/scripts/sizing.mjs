// Deterministic diff-sizing and repo-context helper for the code-review skill.
// Usage: node sizing.mjs --work <dir> [--range <base...head>]
// Output: formatted JSON on stdout.
// Exit codes: 0 ok, 2 invalid arguments or git failure. No dependencies.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_FANOUT_SYMBOLS = 15;
const FANOUT_CALLER_THRESHOLD = 8;
// Keeps each `git diff` argv well under OS ARG_MAX limits.
const PATHSPEC_CHUNK_SIZE = 200;

// User config (diff.external, textconv, color, noprefix/mnemonicPrefix/srcPrefix) must not alter the parsed output.
const DIFF_SAFE_ARGS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock",
  "bun.lock",
  "bun.lockb",
  "poetry.lock",
  "go.sum",
  "composer.lock",
  "Gemfile.lock",
]);

const AGENT_RULE_NAMES = new Set(["AGENTS.md", "CLAUDE.md"]);
const PACKAGE_TOOLING_KEYS = [
  "eslintConfig",
  "prettier",
  "stylelint",
  "oxlint",
  "biome",
  "engines",
  "browserslist",
];
const RUNTIME_DEP_KEYS = ["dependencies", "peerDependencies", "overrides", "resolutions"];

// Strip repo-scoped GIT_* vars (e.g. from git hooks) so `git -C <work>` always inspects `<work>`.
const CLEAN_GIT_ENV = (() => {
  const copy = { ...process.env };
  for (const key of [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
    "GIT_EXTERNAL_DIFF",
  ]) {
    delete copy[key];
  }
  return copy;
})();

const SENSITIVE_SEGMENT_RE =
  /(^|\/)(auth|authn|authz|crypto|permissions|rbac|acl|oauth|jwt|payments|billing|stripe|migrations|migrate|drizzle)(\/|\.[^/]+$|$)/i;
const EXPORT_DECL_RE =
  /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|abstract\s+class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_LIST_RE = /^\s*export\s+(?:type\s+)?\{([^}]+)\}/;

const SUPPRESSION_PATTERNS = [
  ["@ts-ignore", /@ts-ignore\b/],
  ["@ts-expect-error", /@ts-expect-error\b/],
  ["eslint-disable", /eslint-disable\b/],
  ["biome-ignore", /biome-ignore\b/],
  ["oxlint-disable", /oxlint-disable\b/],
  ["as any", /\bas\s+any\b/],
  [": any", /:\s*any\b/],
  ["as unknown as", /\bas\s+unknown\s+as\b/],
];

function fail(message) {
  process.stderr.write(`sizing: ${message}\n`);
  process.exit(2);
}

// Native realpath also normalizes letter case on case-insensitive filesystems.
function realPath(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

function toPosix(p) {
  return p.split(sep).join("/");
}

function isUnder(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function git(work, args, { input, allowStatuses } = {}) {
  try {
    return execFileSync(
      "git",
      [
        "-C",
        work,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.quotepath=false",
        ...args,
      ],
      {
        encoding: "utf8",
        env: CLEAN_GIT_ENV,
        maxBuffer: MAX_BUFFER,
        input,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  } catch (error) {
    if (allowStatuses?.includes(error.status)) return null;
    const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";
    const firstLine = (stderr || error.message || "git command failed").split(/\r?\n/)[0];
    fail(firstLine);
  }
}

// `git grep` exits 1 when zero files match; only exit >= 2 is a git error.
function gitGrepFiles(work, symbol, headCommit) {
  const out = git(
    work,
    [
      "grep",
      "-z",
      "-l",
      "-w",
      "-F",
      ...(headCommit ? [] : ["--untracked"]),
      "-e",
      symbol,
      ...(headCommit ? [headCommit] : []),
      "--",
    ],
    { allowStatuses: [1] },
  );
  if (!out) return [];
  const prefix = headCommit ? `${headCommit}:` : "";
  return out
    .split("\0")
    .filter(Boolean)
    .map((p) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p));
}

function isLockOrSnapshot(relPath) {
  const base = posix.basename(relPath);
  return LOCKFILES.has(base) || base.endsWith(".snap") || /(^|\/)__snapshots__\//.test(relPath);
}

// Prompt files steer agent behaviour, so a rewrite of one is a behaviour change, not a docs edit.
function isAgentInstructionFile(relPath) {
  const base = posix.basename(relPath);
  return (
    base === "SKILL.md" ||
    AGENT_RULE_NAMES.has(base) ||
    /(^|\/)skills\/[^/]+\/.+\.md$/i.test(relPath)
  );
}

// JS/TS tooling configs run code and can switch rules off, so they size as prod.
function isExecutableConfig(relPath) {
  return /\.[cm]?[jt]s$/i.test(relPath);
}

function isDocsConfigFile(relPath) {
  if (isAgentInstructionFile(relPath) || isExecutableConfig(relPath)) return false;
  const base = posix.basename(relPath);
  return (
    /\.(md|mdx|txt)$/i.test(base) ||
    /^LICENSE($|\.)/i.test(base) ||
    base === ".gitignore" ||
    base === ".gitattributes" ||
    base === ".editorconfig" ||
    /^\.prettierrc($|\.)/.test(base) ||
    /^prettier\.config\.[^/]+$/.test(base) ||
    /^\.eslintrc($|\.)/.test(base) ||
    /^eslint\.config\.[^/]+$/.test(base) ||
    /^oxlint($|\.)/.test(base) ||
    /^\.oxlintrc($|\.)/.test(base) ||
    base.startsWith("biome.json") ||
    /^\.stylelintrc($|\.)/.test(base) ||
    /^stylelint\.config\.[^/]+$/.test(base)
  );
}

function isProse(entry) {
  return /\.mdx?$/i.test(entry.path);
}

function isTestFile(relPath) {
  const base = posix.basename(relPath);
  return /\.(test|spec)\.[^/]+$/i.test(base) || /(^|\/)(__tests__|tests?)\//.test(relPath);
}

function isToolingConfigName(base) {
  return (
    /^eslint\.config\.[^/]+$/.test(base) ||
    /^\.eslintrc($|\.)/.test(base) ||
    /^\.?oxlint(rc)?\.jsonc?$/.test(base) ||
    /^biome\.jsonc?$/.test(base) ||
    /^\.prettierrc($|\.)/.test(base) ||
    /^prettier\.config\.[^/]+$/.test(base) ||
    /^\.stylelintrc($|\.)/.test(base) ||
    /^stylelint\.config\.[^/]+$/.test(base) ||
    /^tsconfig.*\.json$/.test(base)
  );
}

function isSensitiveProdPath(relPath) {
  return /\.sql$/i.test(relPath) || SENSITIVE_SEGMENT_RE.test(relPath);
}

// Strips `//` and `/* */` comments and trailing commas outside string literals so tsconfig/biome JSONC parses.
function parseJsonc(text) {
  try {
    return JSON.parse(text);
  } catch {
    const noComments = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (match) =>
      match.startsWith('"') ? match : "",
    );
    const cleaned = noComments.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (match) =>
      match.startsWith('"') ? match : "",
    );
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

function checkGeneratedSet(work, paths, headCommit) {
  const unique = [...new Set(paths)].filter(Boolean);
  if (unique.length === 0) return new Set();
  const args = [
    "check-attr",
    ...(headCommit ? [`--source=${headCommit}`] : []),
    "-z",
    "--stdin",
    "linguist-generated",
  ];
  const out = git(work, args, { input: `${unique.join("\0")}\0` });
  const parts = out.split("\0");
  const generated = new Set();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    if (parts[i + 2] === "true" || parts[i + 2] === "set") generated.add(parts[i]);
  }
  return generated;
}

function parseDiffStats(numstatOut, nameStatusOut) {
  const nTokens = numstatOut.split("\0");
  if (nTokens.at(-1) === "") nTokens.pop();
  const sTokens = nameStatusOut.split("\0");
  if (sTokens.at(-1) === "") sTokens.pop();

  const entries = [];
  let ni = 0;
  let si = 0;
  while (ni < nTokens.length) {
    const firstTab = nTokens[ni].indexOf("\t");
    const secondTab = nTokens[ni].indexOf("\t", firstTab + 1);
    const addStr = nTokens[ni].slice(0, firstTab);
    const delStr = nTokens[ni].slice(firstTab + 1, secondTab);
    const rest = nTokens[ni].slice(secondTab + 1);

    let oldPath = null;
    let path;
    if (rest === "") {
      oldPath = nTokens[ni + 1];
      path = nTokens[ni + 2];
      ni += 3;
    } else {
      path = rest;
      ni += 1;
    }

    let status = "M";
    if (si < sTokens.length) {
      const code = sTokens[si];
      status = code[0] || "M";
      si += status === "R" || status === "C" ? 3 : 2;
    }

    const binary = addStr === "-" || delStr === "-";
    const additions = binary ? 0 : Number(addStr);
    const deletions = binary ? 0 : Number(delStr);
    entries.push({
      path,
      oldPath,
      status,
      binary,
      additions,
      deletions,
      loc: additions + deletions,
      untracked: false,
    });
  }
  return entries;
}

function unquoteGitPath(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed.slice(1, -1);
  }
}

function stripSidePrefix(p, prefix) {
  return p.startsWith(prefix) ? p.slice(prefix.length) : p;
}

function parseUnifiedHunks(diffText) {
  const hunks = [];
  let currentFile = null;
  let oldHeaderPath = null;
  let newHeaderPath = null;
  let inHunk = false;
  let currentHunk = null;

  const flush = () => {
    if (currentHunk && currentHunk.file) hunks.push(currentHunk);
    currentHunk = null;
  };

  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      currentFile = null;
      oldHeaderPath = null;
      newHeaderPath = null;
      inHunk = false;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("rename to ")) {
        currentFile = unquoteGitPath(line.slice("rename to ".length));
      } else if (line.startsWith("copy to ")) {
        currentFile = unquoteGitPath(line.slice("copy to ".length));
      } else if (line.startsWith("--- ")) {
        oldHeaderPath = stripSidePrefix(unquoteGitPath(line.slice(4)), "a/");
      } else if (line.startsWith("+++ ")) {
        newHeaderPath = stripSidePrefix(unquoteGitPath(line.slice(4)), "b/");
        currentFile = newHeaderPath !== "/dev/null" ? newHeaderPath : oldHeaderPath;
      }
    }
    if (line.startsWith("@@ ")) {
      flush();
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (match) {
        inHunk = true;
        currentHunk = {
          file: currentFile,
          oldCount: match[2] === undefined ? 1 : Number(match[2]),
          newStart: Number(match[3]),
          removed: [],
          added: [],
        };
      }
      continue;
    }
    if (inHunk && currentHunk) {
      if (line.startsWith("+")) currentHunk.added.push(line.slice(1));
      else if (line.startsWith("-")) currentHunk.removed.push(line.slice(1));
    }
  }
  flush();
  return hunks;
}

// Resolves symlinks and returns the real path only when it stays inside `work`.
function realPathInside(work, relPath) {
  const real = realPath(resolve(work, relPath));
  return isUnder(work, real) ? real : null;
}

function readTreeFile(work, relPath, headCommit, useWorkingTree) {
  if (useWorkingTree) {
    try {
      const real = realPathInside(work, relPath);
      return real ? readFileSync(real, "utf8") : null;
    } catch {
      return null;
    }
  }
  return git(work, ["show", `${headCommit}:${relPath}`], { allowStatuses: [128] });
}

function discoverContextFiles(work, changedPaths, headCommit, useWorkingTree) {
  const candidateDirs = new Set([""]);
  for (const relPath of changedPaths) {
    let dir = posix.dirname(relPath);
    while (dir !== "." && dir !== "") {
      candidateDirs.add(dir);
      dir = posix.dirname(dir);
    }
  }

  let dirEntriesByRel = null;
  let treeFileSet = null;
  if (!useWorkingTree) {
    const names = git(work, ["ls-tree", "-r", "-z", "--name-only", headCommit])
      .split("\0")
      .filter(Boolean);
    treeFileSet = new Set(names);
    dirEntriesByRel = new Map();
    for (const file of names) {
      const dir = posix.dirname(file) === "." ? "" : posix.dirname(file);
      const list = dirEntriesByRel.get(dir) ?? [];
      list.push(posix.basename(file));
      dirEntriesByRel.set(dir, list);
    }
  }

  const listDirFiles = (relDir) => {
    if (!useWorkingTree) return dirEntriesByRel.get(relDir) ?? [];
    try {
      const absDir = relDir ? resolve(work, relDir) : work;
      return readdirSync(absDir, { withFileTypes: true })
        .filter((d) => {
          if (d.isFile()) return true;
          if (!d.isSymbolicLink()) return false;
          try {
            const target = realPath(resolve(absDir, d.name));
            return isUnder(work, target) && statSync(target).isFile();
          } catch {
            return false;
          }
        })
        .map((d) => d.name);
    } catch {
      return [];
    }
  };

  const fileExistsInTree = (relPath) => {
    if (!useWorkingTree) return treeFileSet.has(relPath);
    const abs = resolve(work, relPath);
    if (!existsSync(abs)) return false;
    try {
      const real = realPath(abs);
      return isUnder(work, real) && statSync(real).isFile();
    } catch {
      return false;
    }
  };

  const agentRuleFiles = new Set();
  const toolingConfigs = new Set();
  const extendedQueue = [];

  for (const dir of candidateDirs) {
    for (const name of listDirFiles(dir)) {
      const relPath = dir ? `${dir}/${name}` : name;
      if (AGENT_RULE_NAMES.has(name)) {
        agentRuleFiles.add(relPath);
      }
      if (isToolingConfigName(name)) {
        toolingConfigs.add(relPath);
        extendedQueue.push(relPath);
      } else if (name === "package.json") {
        const text = readTreeFile(work, relPath, headCommit, useWorkingTree);
        const pkg = text ? parseJsonc(text) : null;
        if (isPlainObject(pkg) && PACKAGE_TOOLING_KEYS.some((k) => Object.hasOwn(pkg, k))) {
          toolingConfigs.add(relPath);
          if (isPlainObject(pkg.eslintConfig)) extendedQueue.push(relPath);
        }
      }
    }
  }

  const skippedExtends = new Set();
  const visited = new Set();
  while (extendedQueue.length > 0) {
    const configRel = extendedQueue.pop();
    if (visited.has(configRel)) continue;
    visited.add(configRel);

    if (!/\.(json|jsonc)$/i.test(configRel) && !posix.basename(configRel).startsWith(".eslintrc")) {
      continue;
    }
    const text = readTreeFile(work, configRel, headCommit, useWorkingTree);
    const parsed = text ? parseJsonc(text) : null;
    if (!isPlainObject(parsed)) continue;

    const rawExtends =
      posix.basename(configRel) === "package.json" ? parsed.eslintConfig?.extends : parsed.extends;
    const specs = Array.isArray(rawExtends)
      ? rawExtends
      : typeof rawExtends === "string"
        ? [rawExtends]
        : [];

    const baseDir = posix.dirname(configRel) === "." ? "" : posix.dirname(configRel);
    for (const spec of specs) {
      if (typeof spec !== "string") continue;
      if (!spec.startsWith(".")) {
        skippedExtends.add(`${configRel}: ${spec}`);
        continue;
      }
      const joined = posix.normalize(baseDir ? `${baseDir}/${spec}` : spec);
      if (joined === ".." || joined.startsWith("../") || isAbsolute(joined)) {
        skippedExtends.add(`${configRel}: ${spec}`);
        continue;
      }
      let found = false;
      for (const candidate of [joined, `${joined}.json`, `${joined}/tsconfig.json`]) {
        const normalizedCandidate = posix.normalize(candidate);
        if (fileExistsInTree(normalizedCandidate)) {
          toolingConfigs.add(normalizedCandidate);
          extendedQueue.push(normalizedCandidate);
          found = true;
          break;
        }
      }
      if (!found) skippedExtends.add(`${configRel}: ${spec}`);
    }
  }

  return {
    agentRuleFiles: [...agentRuleFiles].toSorted(),
    toolingConfigs: [...toolingConfigs].toSorted(),
    skippedExtends: [...skippedExtends].toSorted(),
  };
}

// Raising a ^/~ patch floor on a >=1.0 dep only narrows the range; lowering it re-admits older patches, so it escalates.
function isCompatiblePatchFloorBump(beforeSpec, afterSpec) {
  if (typeof beforeSpec !== "string" || typeof afterSpec !== "string") return false;
  const re = /^([\^~])([1-9]\d*\.\d+)\.(\d+)$/;
  const m1 = beforeSpec.match(re);
  const m2 = afterSpec.match(re);
  return Boolean(m1 && m2 && m1[1] === m2[1] && m1[2] === m2[2] && Number(m2[3]) > Number(m1[3]));
}

function detectRuntimeDepsSignals(work, prodEntries, baseCommit, headCommit, useWorkingTree) {
  const signals = [];
  for (const entry of prodEntries) {
    if (posix.basename(entry.path) !== "package.json") continue;
    const beforeText =
      entry.status === "A" || entry.untracked
        ? "{}"
        : readTreeFile(work, entry.oldPath || entry.path, baseCommit, false);
    const afterText =
      entry.status === "D" ? "{}" : readTreeFile(work, entry.path, headCommit, useWorkingTree);

    let beforePkg = null;
    let afterPkg = null;
    try {
      beforePkg = beforeText ? JSON.parse(beforeText) : null;
      afterPkg = afterText ? JSON.parse(afterText) : null;
    } catch {
      beforePkg = null;
    }

    if (!isPlainObject(beforePkg) || !isPlainObject(afterPkg)) {
      const combined = `${beforeText ?? ""}\n${afterText ?? ""}`;
      if (RUNTIME_DEP_KEYS.some((k) => combined.includes(`"${k}"`))) {
        signals.push({
          kind: "runtime_deps",
          detail: `${entry.path}: runtime dependency block edited`,
        });
      }
      continue;
    }

    for (const sec of RUNTIME_DEP_KEYS) {
      const b = isPlainObject(beforePkg[sec]) ? beforePkg[sec] : {};
      const a = isPlainObject(afterPkg[sec]) ? afterPkg[sec] : {};
      if (sec === "overrides" || sec === "resolutions") {
        if (JSON.stringify(b) !== JSON.stringify(a)) {
          signals.push({ kind: "runtime_deps", detail: `${entry.path}: ${sec} modified` });
        }
        continue;
      }
      const names = new Set([...Object.keys(b), ...Object.keys(a)]);
      for (const dep of [...names].toSorted()) {
        if (b[dep] === a[dep]) continue;
        if (dep in b && dep in a && isCompatiblePatchFloorBump(b[dep], a[dep])) continue;
        const change = !(dep in b)
          ? `added ${dep}@${a[dep]}`
          : !(dep in a)
            ? `removed ${dep}`
            : `${dep} (${b[dep]} -> ${a[dep]})`;
        signals.push({ kind: "runtime_deps", detail: `${entry.path}: ${sec} ${change}` });
      }
    }
  }
  return signals;
}

function extractLineExports(line, into) {
  const decl = line.match(EXPORT_DECL_RE);
  if (decl && decl[1].length >= 3) into.add(decl[1]);
  const list = line.match(EXPORT_LIST_RE);
  if (list) {
    for (const raw of list[1].split(",")) {
      const cleaned = raw.replace(/^\s*type\s+/, "").trim();
      if (!cleaned) continue;
      const exported = cleaned
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      // `default` would grep-match every default export and `switch` default in the repo.
      if (
        exported &&
        exported !== "default" &&
        /^[A-Za-z_$][\w$]*$/.test(exported) &&
        exported.length >= 3
      ) {
        into.add(exported);
      }
    }
  }
}

function countBraces(line) {
  // One alternation so a `//` inside a string literal is consumed as part of the string.
  const stripped = line.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*$/g,
    "",
  );
  let delta = 0;
  for (const ch of stripped) {
    if (ch === "{") delta += 1;
    else if (ch === "}") delta -= 1;
  }
  return delta;
}

function findEnclosingExport(lines, targetLine1Based) {
  let depth = 0;
  let activeExport = null;
  let openedBlock = false;
  const limit = Math.min(lines.length, Math.max(0, targetLine1Based));
  for (let i = 0; i < limit; i += 1) {
    const line = lines[i];
    if (depth === 0) {
      const decl = line.match(EXPORT_DECL_RE);
      if (decl && decl[1].length >= 3) {
        activeExport = decl[1];
        openedBlock = false;
      } else if (activeExport && !openedBlock) {
        if (line.trim() === "" || /^[A-Za-z_$@]/.test(line)) activeExport = null;
      } else {
        activeExport = null;
        openedBlock = false;
      }
    }
    const delta = countBraces(line);
    if (delta > 0 && activeExport) openedBlock = true;
    depth = Math.max(0, depth + delta);
    if (i < limit - 1 && depth === 0 && openedBlock) {
      activeExport = null;
      openedBlock = false;
    }
  }
  return activeExport;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        work: { type: "string" },
        range: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (error) {
    fail(error.message);
  }

  const { work: rawWork, range } = parsed.values;
  if (!rawWork) fail("usage: sizing.mjs --work <dir> [--range <base...head>]");
  if (range !== undefined && (range.length === 0 || range.startsWith("-"))) {
    fail("--range must be a non-empty git revision or range");
  }

  const resolvedWork = realPath(rawWork);
  try {
    if (!statSync(resolvedWork).isDirectory()) fail(`--work is not a directory: ${rawWork}`);
  } catch {
    fail(`--work directory does not exist: ${rawWork}`);
  }

  const revInfo = git(resolvedWork, ["rev-parse", "--is-inside-work-tree", "--show-toplevel"])
    .trim()
    .split(/\r?\n/);
  if (revInfo[0] !== "true" || !revInfo[1]) {
    fail(`--work is not inside a git work tree: ${rawWork}`);
  }
  const work = realPath(revInfo[1]);

  let baseCommit;
  let headCommit = null;
  if (range !== undefined) {
    if (range.includes("...")) {
      const idx = range.indexOf("...");
      const left = range.slice(0, idx) || "HEAD";
      const right = range.slice(idx + 3) || "HEAD";
      headCommit = git(work, ["rev-parse", "--verify", `${right}^{commit}`]).trim();
      baseCommit = git(work, ["merge-base", left, headCommit]).trim();
    } else if (range.includes("..")) {
      const idx = range.indexOf("..");
      const left = range.slice(0, idx) || "HEAD";
      const right = range.slice(idx + 2) || "HEAD";
      baseCommit = git(work, ["rev-parse", "--verify", `${left}^{commit}`]).trim();
      headCommit = git(work, ["rev-parse", "--verify", `${right}^{commit}`]).trim();
    } else {
      baseCommit = git(work, ["rev-parse", "--verify", `${range}^{commit}`]).trim();
    }
  } else {
    baseCommit = git(work, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  }

  // Committed ranges read git objects only, so working-tree edits and symlinks never leak in.
  const useWorkingTree = headCommit === null;

  const diffTarget = range ?? "HEAD";
  const numstatOut = git(work, [
    "diff",
    ...DIFF_SAFE_ARGS,
    "--numstat",
    "-z",
    "-M",
    "-C",
    diffTarget,
    "--",
  ]);
  const nameStatusOut = git(work, [
    "diff",
    ...DIFF_SAFE_ARGS,
    "--name-status",
    "-z",
    "-M",
    "-C",
    diffTarget,
    "--",
  ]);
  const entries = parseDiffStats(numstatOut, nameStatusOut);

  if (range === undefined) {
    const seen = new Set(entries.map((e) => e.path));
    const untrackedPaths = git(work, ["ls-files", "-z", "--others", "--exclude-standard"])
      .split("\0")
      .filter(Boolean);
    for (const relPath of untrackedPaths) {
      if (seen.has(relPath)) continue;
      let buf;
      try {
        const real = realPathInside(work, relPath);
        if (!real || !statSync(real).isFile()) continue;
        buf = readFileSync(real);
      } catch {
        continue;
      }
      const binary = buf.subarray(0, 8000).includes(0);
      let lines = 0;
      let textLines = [];
      if (!binary && buf.length > 0) {
        const text = buf.toString("utf8");
        textLines = text.split("\n");
        if (text.endsWith("\n")) textLines.pop();
        lines = textLines.length;
      }
      entries.push({
        path: toPosix(relPath),
        oldPath: null,
        status: "A",
        binary,
        additions: lines,
        deletions: 0,
        loc: lines,
        untracked: true,
        untrackedLines: textLines,
      });
    }
  }

  const generatedByAttr = checkGeneratedSet(
    work,
    entries.map((e) => e.path),
    headCommit,
  );

  let prodLoc = 0;
  let testLoc = 0;
  let docsConfigLoc = 0;
  let generatedExcludedLoc = 0;
  let generatedFiles = 0;
  let hasPureRenameOrCopy = false;

  const prodEntries = [];
  const prodByPath = new Map();

  for (const entry of entries) {
    const excluded =
      entry.binary || isLockOrSnapshot(entry.path) || generatedByAttr.has(entry.path);
    entry.excluded = excluded;
    if (excluded) {
      generatedFiles += 1;
      generatedExcludedLoc += entry.loc;
      continue;
    }
    if (isDocsConfigFile(entry.path)) {
      entry.bucket = "docsConfig";
      docsConfigLoc += entry.loc;
    } else if (isTestFile(entry.path)) {
      entry.bucket = "test";
      testLoc += entry.loc;
    } else {
      entry.bucket = "prod";
      prodLoc += entry.loc;
      prodEntries.push(entry);
      prodByPath.set(entry.path, entry);
      if ((entry.status === "R" || entry.status === "C") && entry.loc === 0) {
        hasPureRenameOrCopy = true;
      }
    }
  }

  const handWrittenLoc = prodLoc + testLoc + docsConfigLoc;

  // Limit the patch to prod code paths so huge generated/lockfile diffs never hit maxBuffer.
  // Each chunk keeps a rename/copy source next to its target so `-M -C` still pairs them.
  const codeEntries = prodEntries.filter((e) => !e.untracked && !isProse(e));
  const prodHunks = [];
  for (let i = 0; i < codeEntries.length; i += PATHSPEC_CHUNK_SIZE) {
    const pathspecs = codeEntries
      .slice(i, i + PATHSPEC_CHUNK_SIZE)
      .flatMap((e) => (e.oldPath ? [e.oldPath, e.path] : [e.path]))
      .map((p) => `:(literal)${p}`);
    const chunk = parseUnifiedHunks(
      git(work, ["diff", ...DIFF_SAFE_ARGS, "-U0", "-M", "-C", diffTarget, "--", ...pathspecs]),
    );
    prodHunks.push(...chunk.filter((h) => prodByPath.has(h.file)));
  }
  for (const entry of prodEntries) {
    if (entry.untracked && !isProse(entry) && entry.untrackedLines?.length) {
      prodHunks.push({
        file: entry.path,
        oldCount: 0,
        newStart: 1,
        removed: [],
        added: entry.untrackedLines,
      });
    }
  }

  // Mechanical ratio: identical non-empty normalized hunk transformations repeating across >= 3 hunks.
  const hunkGroups = new Map();
  for (const hunk of prodHunks) {
    const remNorm = hunk.removed
      .map((l) => l.trim())
      .filter(Boolean)
      .join("\n");
    const addNorm = hunk.added
      .map((l) => l.trim())
      .filter(Boolean)
      .join("\n");
    if (!remNorm && !addNorm) continue;
    const key = `${remNorm}\0=>\0${addNorm}`;
    const group = hunkGroups.get(key) ?? { count: 0, loc: 0 };
    group.count += 1;
    group.loc += hunk.removed.length + hunk.added.length;
    hunkGroups.set(key, group);
  }

  let mechanicalProdLoc = 0;
  let repeatedHunkCount = 0;
  for (const group of hunkGroups.values()) {
    if (group.count >= 3) {
      mechanicalProdLoc += group.loc;
      repeatedHunkCount += group.count;
    }
  }
  const rawMechanical = prodLoc === 0 ? 1 : Math.min(1, mechanicalProdLoc / prodLoc);
  const mechanicalRatio = Math.round(rawMechanical * 100) / 100;

  // Risk signals on hand-written prod changes.
  const riskSignals = [];

  // A move out of a sensitive directory can stop the moved code from running, so check both sides.
  for (const entry of prodEntries) {
    for (const p of [entry.oldPath, entry.path]) {
      if (p && isSensitiveProdPath(p)) {
        riskSignals.push({ kind: "sensitive_path", detail: p });
        break;
      }
    }
  }

  riskSignals.push(
    ...detectRuntimeDepsSignals(work, prodEntries, baseCommit, headCommit, useWorkingTree),
  );

  // Modified/removed exported symbols and caller fan-out.
  const symbolToDefining = new Map();
  const fileLinesCache = new Map();
  for (const hunk of prodHunks) {
    const perHunk = new Set();
    for (const line of hunk.removed) extractLineExports(line, perHunk);
    for (const line of hunk.added) extractLineExports(line, perHunk);

    if (hunk.newStart > 0) {
      let lines = fileLinesCache.get(hunk.file);
      if (lines === undefined) {
        const content = readTreeFile(work, hunk.file, headCommit, useWorkingTree);
        lines = content ? content.split("\n") : null;
        fileLinesCache.set(hunk.file, lines);
      }
      if (lines) {
        const enclosing = findEnclosingExport(lines, hunk.newStart);
        if (enclosing) perHunk.add(enclosing);
      }
    }

    const entry = prodByPath.get(hunk.file);
    for (const sym of perHunk) {
      if (!symbolToDefining.has(sym) && symbolToDefining.size >= MAX_FANOUT_SYMBOLS) continue;
      const defs = symbolToDefining.get(sym) ?? new Set();
      defs.add(hunk.file);
      if (entry?.oldPath) defs.add(entry.oldPath);
      symbolToDefining.set(sym, defs);
    }
  }

  for (const [symbol, definingFiles] of symbolToDefining.entries()) {
    const candidates = gitGrepFiles(work, symbol, headCommit).filter(
      (f) => !definingFiles.has(f) && !isLockOrSnapshot(f),
    );
    if (candidates.length < FANOUT_CALLER_THRESHOLD) continue;
    const generatedMatches = checkGeneratedSet(work, candidates, headCommit);
    const callers = candidates.filter((f) => !generatedMatches.has(f));
    if (callers.length >= FANOUT_CALLER_THRESHOLD) {
      riskSignals.push({
        kind: "high_caller_fanout",
        detail: `${symbol} referenced in ${callers.length} files`,
      });
    }
  }

  // Suppressions or unsafe `any` / `as unknown as` casts on added lines in prod files.
  const seenSuppressionPerFile = new Set();
  for (const hunk of prodHunks) {
    for (const line of hunk.added) {
      for (const [label, re] of SUPPRESSION_PATTERNS) {
        const key = `${hunk.file}:${label}`;
        if (!seenSuppressionPerFile.has(key) && re.test(line)) {
          seenSuppressionPerFile.add(key);
          riskSignals.push({ kind: "suppression_or_cast", detail: `${hunk.file}: ${label}` });
        }
      }
    }
  }

  const { agentRuleFiles, toolingConfigs, skippedExtends } = discoverContextFiles(
    work,
    entries.map((e) => e.path),
    headCommit,
    useWorkingTree,
  );

  // Band assignment.
  const deepSignals = riskSignals.filter(
    (s) =>
      s.kind === "sensitive_path" || s.kind === "runtime_deps" || s.kind === "high_caller_fanout",
  );
  const reasons = [];
  let band;

  if (prodLoc > 400 || (handWrittenLoc > 600 && prodLoc > 0) || deepSignals.length > 0) {
    band = "deep";
    if (prodLoc > 400) reasons.push(`prodLoc ${prodLoc} > 400`);
    if (handWrittenLoc > 600 && prodLoc > 0) reasons.push(`handWrittenLoc ${handWrittenLoc} > 600`);
    for (const sig of deepSignals) reasons.push(`${sig.kind}: ${sig.detail}`);
  } else if (
    riskSignals.length === 0 &&
    (prodLoc === 0 || prodLoc < 60 || mechanicalRatio >= 0.75)
  ) {
    band = "light";
    if (prodLoc === 0) {
      reasons.push(
        hasPureRenameOrCopy
          ? "pure rename/move (0 prod line edits)"
          : handWrittenLoc === 0
            ? "no hand-written line changes"
            : "no prod LOC changed (test/docs/config only)",
      );
    } else if (prodLoc < 60) {
      reasons.push(`prodLoc ${prodLoc} < 60 with no risk signals`);
    } else {
      reasons.push(`mechanicalRatio ${mechanicalRatio} across ${repeatedHunkCount} repeated hunks`);
    }
  } else {
    band = "grey";
    if (prodLoc >= 60) reasons.push(`prodLoc ${prodLoc} in grey zone (60..400)`);
    for (const sig of riskSignals) reasons.push(`${sig.kind}: ${sig.detail}`);
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        band,
        reasons,
        counts: {
          filesChanged: entries.length,
          handWrittenLoc,
          prodLoc,
          testLoc,
          docsConfigLoc,
          generatedExcludedLoc,
          generatedFiles,
        },
        mechanicalRatio,
        riskSignals,
        agentRuleFiles,
        toolingConfigs,
        skippedExtends,
      },
      null,
      2,
    )}\n`,
  );
}

main();
