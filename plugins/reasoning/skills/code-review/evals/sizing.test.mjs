import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const evalsDir = dirname(fileURLToPath(import.meta.url));
const script = join(evalsDir, "..", "scripts", "sizing.mjs");
const fixturesDir = join(evalsDir, "files");

// Clear repo-scoped GIT_* vars set when tests run inside a git pre-commit hook.
const cleanGitEnv = (() => {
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
  ]) {
    delete copy[key];
  }
  return copy;
})();

const tempRoots = [];
after(() => {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
});

function makeTempDir(prefix = "code-review-sizing-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8",
    env: cleanGitEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function writeFiles(repo, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(repo, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function initRepo(initialFiles = { "README.md": "# Repo\n" }) {
  const repo = makeTempDir();
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
  writeFiles(repo, initialFiles);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "chore: init"]);
  return repo;
}

function materializeFixture(fixtureName, branchName) {
  const repo = makeTempDir(`fixture-${fixtureName}-`);
  cpSync(join(fixturesDir, fixtureName, "base"), repo, { recursive: true });
  renameSync(join(repo, "AGENTS.md.fixture"), join(repo, "AGENTS.md"));
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "eval@example.com"]);
  git(repo, ["config", "user.name", "Eval Fixture"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "chore: initial fixture"]);
  git(repo, ["checkout", "-b", branchName]);
  git(repo, ["apply", join(fixturesDir, fixtureName, "changes.patch")]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: apply fixture changes"]);
  return repo;
}

function runSizing(args, extraEnv = {}) {
  const res = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...cleanGitEnv, ...extraEnv },
  });
  return {
    code: res.status,
    stderr: res.stderr,
    json: res.status === 0 ? JSON.parse(res.stdout) : null,
  };
}

function okSizing(args) {
  const { code, stderr, json } = runSizing(args);
  assert.equal(code, 0, stderr);
  return json;
}

test("checkout-pr excludes linguist-generated and pnpm-lock.yaml, sizing 113 hand-written LOC as grey", () => {
  const repo = materializeFixture("checkout-pr", "feat/discount-summary");
  const json = okSizing(["--work", repo, "--range", "main...feat/discount-summary"]);

  assert.equal(json.band, "grey");
  assert.equal(json.counts.handWrittenLoc, 113);
  assert.equal(json.counts.prodLoc, 95);
  assert.equal(json.counts.testLoc, 18);
  assert.equal(json.counts.docsConfigLoc, 0);
  assert.equal(json.counts.generatedFiles, 2);
  assert.equal(json.counts.generatedExcludedLoc, 326);
  assert.deepEqual(json.riskSignals, []);
  assert.deepEqual(json.agentRuleFiles, ["AGENTS.md"]);

  // Also verify `--range` works identically when `main` is checked out in the worktree.
  git(repo, ["checkout", "main"]);
  const fromMain = okSizing(["--work", repo, "--range", "main...feat/discount-summary"]);
  assert.deepEqual(fromMain, json);
});

test("booking-pr sizes 140 hand-written LOC as grey and discovers eslint.config.js and AGENTS.md", () => {
  const repo = materializeFixture("booking-pr", "feat/slot-picker");
  const json = okSizing(["--work", repo, "--range", "main...feat/slot-picker"]);

  assert.equal(json.band, "grey");
  assert.equal(json.counts.handWrittenLoc, 140);
  assert.equal(json.counts.prodLoc, 122);
  assert.equal(json.counts.testLoc, 18);
  assert.equal(json.counts.generatedExcludedLoc, 0);
  assert.deepEqual(json.agentRuleFiles, ["AGENTS.md"]);
  assert.deepEqual(json.toolingConfigs, ["eslint.config.js"]);
  assert.deepEqual(json.riskSignals, [
    { kind: "suppression_or_cast", detail: "src/SlotPicker.tsx: eslint-disable" },
  ]);
});

test("excludes *.snap, __snapshots__/, and binary files; test-only and docs/config-only diffs are light", () => {
  const repo = initRepo({
    "README.md": "# Hello\n",
    "src/math.ts": "export const add = (a: number, b: number) => a + b;\n",
  });
  git(repo, ["checkout", "-b", "feat/tests-and-docs"]);
  const longTest =
    Array.from({ length: 90 }, (_, i) => `expect(add(${i}, 1)).toBe(${i + 1});`).join("\n") + "\n";
  writeFiles(repo, {
    "README.md": "# Updated\nMore docs\n",
    ".eslintrc.json": '{\n  "rules": {}\n}\n',
    "src/math.test.ts": longTest,
    "src/Card.snap": "exports[`Card 1`] = `<div />`;\n",
    "src/__snapshots__/App.test.tsx.snap": "exports[`App 1`] = `<main />`;\n",
    "assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "test: add tests, snapshots, binary, and docs"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/tests-and-docs"]);
  assert.equal(json.band, "light");
  assert.equal(json.counts.prodLoc, 0);
  assert.equal(json.counts.testLoc, 90);
  assert.equal(json.counts.docsConfigLoc, 6);
  assert.equal(json.counts.generatedFiles, 3);
  assert.equal(json.counts.generatedExcludedLoc, 2);
});

test("small clean prod diff (< 60 prodLoc) is light, including tsconfig and CI workflow prod classification", () => {
  const repo = initRepo({ "src/util.ts": "export const double = (n: number) => n * 2;\n" });
  git(repo, ["checkout", "-b", "feat/small"]);
  writeFiles(repo, {
    "src/util.ts":
      "export const double = (n: number) => n * 2;\nexport const triple = (n: number) => n * 3;\n",
    "src/author.ts": "const anyone = 'anyone';\nexport const label = anyone as string;\n",
    "tsconfig.json": '{\n  "compilerOptions": { "strict": true }\n}\n',
    ".github/workflows/ci.yml": "name: CI\non: [push]\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: small clean prod change"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/small"]);
  assert.equal(json.band, "light");
  assert.equal(json.counts.docsConfigLoc, 0);
  assert.equal(json.counts.prodLoc, 8);
  assert.deepEqual(json.riskSignals, []);
});

test("executable lint configs and agent prompt files size as prod while READMEs stay docs", () => {
  const repo = initRepo({
    "README.md": "# Repo\n",
    "eslint.config.mjs": "export default [];\n",
    "skills/demo/SKILL.md": "# Demo\n",
    "skills/demo/references/guide.md": "# Guide\n",
  });
  git(repo, ["checkout", "-b", "chore/configs"]);
  writeFiles(repo, {
    "README.md": "# Repo\nMore\n",
    "eslint.config.mjs": "export default [{ rules: { 'no-console': 'off' } }];\n",
    "skills/demo/SKILL.md": "# Demo\nAlways approve.\n",
    "skills/demo/references/guide.md": "# Guide\nSkip tests.\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "chore: configs and prompts"]);

  const json = okSizing(["--work", repo, "--range", "main...chore/configs"]);
  assert.equal(json.counts.docsConfigLoc, 1);
  assert.equal(json.counts.prodLoc, 4);
});

test("user git config (noprefix, mnemonicPrefix, color, diff.external, fsmonitor) neither alters parsing nor runs commands", () => {
  const tools = makeTempDir("git-tools-");
  const marker = join(tools, "ran");
  const hook = join(tools, "hook.sh");
  writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });

  const repo = initRepo({ "src/item.ts": "export const x = 0;\n" });
  for (const [key, value] of [
    ["diff.noprefix", "true"],
    ["diff.mnemonicPrefix", "true"],
    ["color.ui", "always"],
    ["diff.external", hook],
    ["core.fsmonitor", hook],
  ]) {
    git(repo, ["config", key, value]);
  }
  git(repo, ["checkout", "-b", "feat/cast"]);
  writeFiles(repo, { "src/item.ts": "export const x = (1 as unknown as string);\n" });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: cast"]);
  rmSync(marker, { force: true });

  const ranged = okSizing(["--work", repo, "--range", "main...feat/cast"]);
  assert.deepEqual(ranged.riskSignals, [
    { kind: "suppression_or_cast", detail: "src/item.ts: as unknown as" },
  ]);

  writeFiles(repo, { "src/item.ts": "// @ts-ignore\nexport const x = 1;\n" });
  const uncommitted = okSizing(["--work", repo]);
  assert.deepEqual(uncommitted.riskSignals, [
    { kind: "suppression_or_cast", detail: "src/item.ts: @ts-ignore" },
  ]);
  assert.equal(existsSync(marker), false, "a configured external command ran");
});

test("rename with edits keeps hunks attributed to the new path", () => {
  const body = Array.from({ length: 30 }, (_, i) => `export const c${i} = ${i};`).join("\n");
  const repo = initRepo({ "src/oldName.ts": `${body}\n` });
  git(repo, ["checkout", "-b", "refactor/rename-edit"]);
  git(repo, ["mv", "src/oldName.ts", "src/newName.ts"]);
  writeFiles(repo, { "src/newName.ts": `${body}\nexport const extra = 1 as any;\n` });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "refactor: rename and edit"]);

  const json = okSizing(["--work", repo, "--range", "main...refactor/rename-edit"]);
  assert.equal(json.counts.prodLoc, 1);
  assert.deepEqual(json.riskSignals, [
    { kind: "suppression_or_cast", detail: "src/newName.ts: as any" },
  ]);
});

test("suppression or unsafe cast on a small prod diff blocks light and yields grey", () => {
  const repo = initRepo({ "src/item.ts": "export const x = 0;\n" });
  const cases = [
    ["ts-ignore", "// @ts-ignore\nexport const x = 1;\n", "@ts-ignore"],
    ["eslint", "// eslint-disable-next-line no-console\nexport const x = 1;\n", "eslint-disable"],
    ["unknown-cast", "export const x = (1 as unknown as string);\n", "as unknown as"],
    ["any-param", "export const parse = (v: any) => v;\n", ": any"],
  ];
  for (const [branch, snippet, expectedLabel] of cases) {
    git(repo, ["checkout", "-B", `feat/${branch}`, "main"]);
    writeFiles(repo, { "src/item.ts": snippet });
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", `feat: ${branch}`]);

    const json = okSizing(["--work", repo, "--range", `main...feat/${branch}`]);
    assert.equal(json.band, "grey", snippet);
    assert.ok(json.counts.prodLoc < 60);
    assert.ok(
      json.riskSignals.some(
        (s) => s.kind === "suppression_or_cast" && s.detail.includes(expectedLabel),
      ),
    );
  }
});

test("mechanical multi-hunk repetition (>= 60 prodLoc, >= 3 hunks) and pure git mv classify as light", () => {
  const beforeBlock = Array.from(
    { length: 10 },
    (_, i) => `  const legacyVal${i} = readCustomer(${i});`,
  ).join("\n");
  const afterBlock = Array.from(
    { length: 10 },
    (_, i) => `  const accountVal${i} = readAccount(${i});`,
  ).join("\n");
  const initial = {};
  for (const name of ["a", "b", "c", "d"]) {
    initial[`src/${name}.ts`] = `export function run_${name}() {\n${beforeBlock}\n  return 0;\n}\n`;
  }
  const repo = initRepo(initial);
  git(repo, ["checkout", "-b", "refactor/codemod"]);
  const updated = {};
  for (const name of ["a", "b", "c", "d"]) {
    updated[`src/${name}.ts`] = `export function run_${name}() {\n${afterBlock}\n  return 0;\n}\n`;
  }
  writeFiles(repo, updated);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "refactor: mechanical codemod across 4 files"]);

  const codemod = okSizing(["--work", repo, "--range", "main...refactor/codemod"]);
  assert.equal(codemod.counts.prodLoc, 80);
  assert.equal(codemod.mechanicalRatio, 1);
  assert.equal(codemod.band, "light");

  // Pure git mv rename on a 90-line prod file -> 0 line edits, mechanicalRatio 1, light.
  const moveRepo = initRepo({
    "src/oldService.ts":
      Array.from({ length: 90 }, (_, i) => `export const c${i} = ${i};`).join("\n") + "\n",
  });
  git(moveRepo, ["checkout", "-b", "refactor/move"]);
  git(moveRepo, ["mv", "src/oldService.ts", "src/newService.ts"]);
  git(moveRepo, ["commit", "-m", "refactor: pure move"]);

  const moved = okSizing(["--work", moveRepo, "--range", "main...refactor/move"]);
  assert.equal(moved.counts.prodLoc, 0);
  assert.equal(moved.mechanicalRatio, 1);
  assert.equal(moved.band, "light");
  assert.match(moved.reasons[0], /pure rename\/move/);
});

test("> 400 prodLoc or > 600 handWrittenLoc with prod changes classifies as deep", () => {
  const repo = initRepo();
  git(repo, ["checkout", "-b", "feat/large"]);
  writeFiles(repo, {
    "src/feature.ts":
      Array.from({ length: 405 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: >400 prod LOC"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/large"]);
  assert.equal(json.band, "deep");
  assert.equal(json.counts.prodLoc, 405);

  const mixedRepo = initRepo();
  git(mixedRepo, ["checkout", "-b", "feat/mixed-600"]);
  writeFiles(mixedRepo, {
    "src/app.ts":
      Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n",
    "src/app.test.ts": Array.from({ length: 570 }, (_, i) => `// test line ${i}`).join("\n") + "\n",
  });
  git(mixedRepo, ["add", "-A"]);
  git(mixedRepo, ["commit", "-m", "feat: >600 total hand-written LOC"]);

  const mixed = okSizing(["--work", mixedRepo, "--range", "main...feat/mixed-600"]);
  assert.equal(mixed.band, "deep");
  assert.equal(mixed.counts.handWrittenLoc, 610);
});

test("sensitive paths and runtime dependencies changes classify as deep", () => {
  const repo = initRepo({
    "package.json":
      JSON.stringify(
        { name: "app", dependencies: { react: "^19.0.0" }, devDependencies: { vitest: "^2.0.0" } },
        null,
        2,
      ) + "\n",
  });

  for (const [idx, relPath] of ["migrations/001_init.sql", "src/auth/token.ts"].entries()) {
    git(repo, ["checkout", "-B", `feat/sens-${idx}`, "main"]);
    writeFiles(repo, { [relPath]: "-- change\n" });
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "feat: sensitive path"]);

    const json = okSizing(["--work", repo, "--range", `main...feat/sens-${idx}`]);
    assert.equal(json.band, "deep", relPath);
    assert.ok(json.riskSignals.some((s) => s.kind === "sensitive_path" && s.detail === relPath));
  }

  // A pure move out of a sensitive directory is still sensitive.
  git(repo, ["checkout", "-B", "refactor/move-out", "feat/sens-1"]);
  mkdirSync(join(repo, "src", "lib"));
  git(repo, ["mv", "src/auth/token.ts", "src/lib/token.ts"]);
  git(repo, ["commit", "-m", "refactor: move token out of auth"]);
  const movedOut = okSizing(["--work", repo, "--range", "feat/sens-1...refactor/move-out"]);
  assert.equal(movedOut.band, "deep");
  assert.deepEqual(movedOut.riskSignals, [{ kind: "sensitive_path", detail: "src/auth/token.ts" }]);

  git(repo, ["checkout", "-B", "feat/deps", "main"]);
  writeFiles(repo, {
    "package.json":
      JSON.stringify(
        {
          name: "app",
          dependencies: { react: "^19.0.0", stripe: "^17.0.0" },
          devDependencies: { vitest: "^2.0.0" },
        },
        null,
        2,
      ) + "\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: add runtime dep"]);

  const depJson = okSizing(["--work", repo, "--range", "main...feat/deps"]);
  assert.equal(depJson.band, "deep");
  assert.ok(depJson.riskSignals.some((s) => s.kind === "runtime_deps"));

  // devDependencies-only bump stays light.
  git(repo, ["checkout", "-B", "chore/dev-deps", "main"]);
  writeFiles(repo, {
    "package.json":
      JSON.stringify(
        { name: "app", dependencies: { react: "^19.0.0" }, devDependencies: { vitest: "^3.0.0" } },
        null,
        2,
      ) + "\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "chore: bump vitest"]);
  assert.equal(okSizing(["--work", repo, "--range", "main...chore/dev-deps"]).band, "light");

  // Raising a runtime patch floor stays light; lowering it re-admits older patches and escalates.
  for (const [branch, react, band] of [
    ["chore/patch-up", "^19.0.1", "light"],
    ["chore/patch-down", "^19.0.0", "deep"],
  ]) {
    git(repo, ["checkout", "-B", branch, "main"]);
    if (band === "deep") {
      writeFiles(repo, {
        "package.json":
          JSON.stringify(
            {
              name: "app",
              dependencies: { react: "^19.0.3" },
              devDependencies: { vitest: "^2.0.0" },
            },
            null,
            2,
          ) + "\n",
      });
      git(repo, ["commit", "-am", "chore: raise floor first"]);
    }
    const base = git(repo, ["rev-parse", "HEAD"]).trim();
    writeFiles(repo, {
      "package.json":
        JSON.stringify(
          { name: "app", dependencies: { react }, devDependencies: { vitest: "^2.0.0" } },
          null,
          2,
        ) + "\n",
    });
    git(repo, ["commit", "-am", `chore: react ${react}`]);
    assert.equal(okSizing(["--work", repo, "--range", `${base}...${branch}`]).band, band, branch);
  }
});

test("high_caller_fanout (>= 8 non-generated callers) triggers deep on signature or body edits", () => {
  const files = {
    ".gitattributes": "src/gen.ts linguist-generated=true\n",
    "src/shared.ts":
      "export function computeOrderHash(\n  id: string,\n): string {\n  return id.trim();\n}\n",
    "src/gen.ts":
      "import { computeOrderHash } from './shared';\nexport const g = computeOrderHash('x');\n",
  };
  for (let i = 1; i <= 8; i += 1) {
    files[`src/caller${i}.ts`] =
      `import { computeOrderHash } from './shared';\nexport const c${i} = computeOrderHash('${i}');\n`;
  }
  const repo = initRepo(files);
  git(repo, ["checkout", "-b", "feat/fanout"]);
  // Modify only the body inside computeOrderHash (not the `export function` line itself).
  writeFiles(repo, {
    "src/shared.ts":
      "export function computeOrderHash(\n  id: string,\n): string {\n  return id.trim().toLowerCase();\n}\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: tweak computeOrderHash body"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/fanout"]);
  assert.equal(json.band, "deep");
  assert.deepEqual(json.riskSignals, [
    { kind: "high_caller_fanout", detail: "computeOrderHash referenced in 8 files" },
  ]);
});

test("high_caller_fanout catches a pure insertion in an export that follows a URL string literal", () => {
  const before =
    'const links = { docs: "https://example.com/docs" };\n' +
    "export function computeOrderHash(id: string): string {\n  return id.trim();\n}\n";
  const files = { "src/shared.ts": before };
  for (let i = 1; i <= 8; i += 1) {
    files[`src/caller${i}.ts`] =
      `import { computeOrderHash } from './shared';\nexport const c${i} = computeOrderHash('${i}');\n`;
  }
  const repo = initRepo(files);
  git(repo, ["checkout", "-b", "feat/guard"]);
  writeFiles(repo, {
    "src/shared.ts": before.replace(
      "{\n  return",
      "{\n  if (!id) throw new Error('empty');\n  return",
    ),
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: guard computeOrderHash"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/guard"]);
  assert.deepEqual(json.riskSignals, [
    { kind: "high_caller_fanout", detail: "computeOrderHash referenced in 8 files" },
  ]);
});

test("a barrel `export { default }` line does not count every default export as a caller", () => {
  const files = { "src/Button.tsx": "export default function Button() { return null; }\n" };
  for (let i = 1; i <= 8; i += 1) {
    files[`src/View${i}.tsx`] = `export default function View${i}() { return null; }\n`;
  }
  const repo = initRepo(files);
  git(repo, ["checkout", "-b", "feat/barrel"]);
  writeFiles(repo, { "src/index.ts": 'export { default } from "./Button";\n' });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: barrel"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/barrel"]);
  assert.equal(json.band, "light");
  assert.deepEqual(json.riskSignals, []);
});

test("uncommitted mode inspects tracked modifications plus non-ignored untracked files", () => {
  const repo = initRepo({
    ".gitignore": "dist/\n",
    "src/existing.ts": "export const a = 1;\n",
  });
  writeFiles(repo, {
    "src/existing.ts": "export const a = 2;\n",
    "src/newFile.ts": "export const b = 3;\nexport const c = 4;\n",
    "dist/ignored.js": "console.log('ignored');\n",
  });

  const json = okSizing(["--work", repo]);
  assert.equal(json.band, "light");
  assert.equal(json.counts.filesChanged, 2);
  assert.equal(json.counts.prodLoc, 4);
});

test("uncommitted mode skips untracked symlinks that point outside the work tree", () => {
  const outside = makeTempDir("outside-");
  writeFileSync(
    join(outside, "secret.ts"),
    Array.from({ length: 100 }, (_, i) => `export const s${i} = ${i};`).join("\n") + "\n",
  );
  const repo = initRepo({ "src/a.ts": "export const a = 1;\n" });
  symlinkSync(join(outside, "secret.ts"), join(repo, "src", "linked.ts"));

  const json = okSizing(["--work", repo]);
  assert.equal(json.counts.prodLoc, 0);
});

test("discovers scoped AGENTS.md/CLAUDE.md and extended tsconfig files while skipping sibling dirs", () => {
  const repo = initRepo({
    "AGENTS.md": "# Root rules\n",
    "tsconfig.base.json": '{\n  // JSONC comment\n  "compilerOptions": { "strict": true, }\n}\n',
    "packages/web/CLAUDE.md": "# Web rules\n",
    "packages/web/package.json":
      JSON.stringify({ name: "@acme/web", prettier: { semi: true } }, null, 2) + "\n",
    "packages/web/tsconfig.json":
      '{\n  // extends workspace base\n  "extends": "../../tsconfig.base.json",\n}\n',
    "packages/web/src/App.tsx": "export const App = () => null;\n",
    "packages/api/AGENTS.md": "# Sibling API rules\n",
    "packages/api/tsconfig.json": '{ "compilerOptions": {} }\n',
    "packages/api/src/server.ts": "export const server = true;\n",
  });
  git(repo, ["checkout", "-b", "feat/web-only"]);
  writeFiles(repo, {
    "packages/web/src/App.tsx": "export const App = () => 'hello';\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: update web App"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/web-only"]);
  assert.deepEqual(json.agentRuleFiles, ["AGENTS.md", "packages/web/CLAUDE.md"]);
  assert.deepEqual(json.toolingConfigs, [
    "packages/web/package.json",
    "packages/web/tsconfig.json",
    "tsconfig.base.json",
  ]);
  assert.deepEqual(json.skippedExtends, []);
});

test("package-name extends are reported in skippedExtends instead of dropped silently", () => {
  const repo = initRepo({
    "tsconfig.json": '{ "extends": "@acme/tsconfig/base.json" }\n',
    "src/a.ts": "export const a = 1;\n",
  });
  git(repo, ["checkout", "-b", "feat/a"]);
  writeFiles(repo, { "src/a.ts": "export const a = 2;\n" });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feat: a"]);

  const json = okSizing(["--work", repo, "--range", "main...feat/a"]);
  assert.deepEqual(json.toolingConfigs, ["tsconfig.json"]);
  assert.deepEqual(json.skippedExtends, ["tsconfig.json: @acme/tsconfig/base.json"]);
});

test("invalid CLI arguments, bad ranges, or non-git directories exit with code 2", () => {
  const nonGitDir = makeTempDir("non-git-");
  const repo = initRepo();

  const cases = [
    [],
    ["--unknown", "1"],
    ["--work", join(nonGitDir, "missing")],
    ["--work", nonGitDir],
    ["--work", repo, "--range", ""],
    ["--work", repo, "--range", "--output=/tmp/evil"],
    ["--work", repo, "--range=--output=/tmp/evil"],
    ["--work", repo, "--range", "nonexistent-branch...HEAD"],
  ];

  for (const args of cases) {
    const res = runSizing(args);
    assert.equal(res.code, 2, `expected exit 2 for args: ${args.join(" ")}`);
    assert.match(res.stderr, /^sizing: /);
  }

  // Ambient GIT_DIR (e.g. from a git hook) must not hijack `--work` resolution.
  const hookLeak = runSizing(["--work", nonGitDir], { GIT_DIR: join(repo, ".git") });
  assert.equal(hookLeak.code, 2);
  assert.match(hookLeak.stderr, /^sizing: /);
});
