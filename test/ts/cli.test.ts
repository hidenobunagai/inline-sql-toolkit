import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildCli } from "../../tools/build.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const cliPath = resolve(__dirname, "../../dist/cli.js");

function runCli(
  args: string[],
  options: { input?: string; cwd?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    input: options.input,
    cwd: options.cwd,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

describe("CLI inline-sql-toolkit", () => {
  let tempDir: string;

  beforeAll(async () => {
    await buildCli();
    tempDir = mkdtempSync(join(tmpdir(), "inline-sql-cli-test-"));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("formats file to stdout keeping single-line literals on a single line", () => {
    const filePath = join(tempDir, "sample.py");
    const inputCode = [
      'query = "select id, name from users where id = 1"',
      'multiline = """--sql',
      "select id, name from users where id = 1",
      '"""',
      "",
    ].join("\n");
    writeFileSync(filePath, inputCode, "utf8");

    const res = runCli([filePath]);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");

    // Single-line literal stays collapsed
    expect(res.stdout).toContain('query = "SELECT id, name FROM users WHERE id = 1"');
    // Multiline literal is formatted with indentation
    expect(res.stdout).toContain(
      'multiline = """--sql\n  SELECT\n    id,\n    name\n  FROM\n    users\n  WHERE\n    id = 1\n"""',
    );

    // Original file remains unchanged
    expect(readFileSync(filePath, "utf8")).toBe(inputCode);
  });

  it("formats stdin to stdout", () => {
    const inputCode = 'query = "select id, name from users where id = 1"\n';
    const res = runCli([], { input: inputCode });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.stdout).toBe('query = "SELECT id, name FROM users WHERE id = 1"\n');
  });

  it("rewrites files in place with --write and is idempotent", () => {
    const filePath = join(tempDir, "write_test.py");
    const initialCode = 'query = "select id from users where id = 1"\n';
    writeFileSync(filePath, initialCode, "utf8");

    // First write modifies the file
    const firstRun = runCli(["--write", filePath]);
    expect(firstRun.status).toBe(0);
    const formattedCode = readFileSync(filePath, "utf8");
    expect(formattedCode).toBe('query = "SELECT id FROM users WHERE id = 1"\n');

    // Set a known past mtime to verify idempotency does not touch the file
    const pastTime = new Date(Date.now() - 10000);
    utimesSync(filePath, pastTime, pastTime);
    const beforeMtime = statSync(filePath).mtimeMs;

    // Second write does not alter content or mtime
    const secondRun = runCli(["-w", filePath]);
    expect(secondRun.status).toBe(0);
    expect(readFileSync(filePath, "utf8")).toBe(formattedCode);
    const afterMtime = statSync(filePath).mtimeMs;
    expect(afterMtime).toBe(beforeMtime);

    // --write without files fails with usage error (code 2)
    const noFileRun = runCli(["--write"]);
    expect(noFileRun.status).toBe(2);
    expect(noFileRun.stderr).toContain("inline-sql-toolkit: --write requires at least one file");
  });

  it("reports rewritten files on stderr with --write unless --quiet", () => {
    const changedPath = join(tempDir, "write_report_changed.py");
    const unchangedPath = join(tempDir, "write_report_unchanged.py");
    writeFileSync(changedPath, 'query = "select id from users"\n', "utf8");
    writeFileSync(unchangedPath, 'query = "SELECT id FROM users"\n', "utf8");

    const res = runCli(["--write", changedPath, unchangedPath]);
    expect(res.status).toBe(0);
    expect(res.stderr).toContain(`inline-sql-toolkit: ${changedPath}: reformatted`);
    expect(res.stderr).not.toContain(unchangedPath);

    // --quiet suppresses the report for a file that does change.
    writeFileSync(changedPath, 'query = "select id from users"\n', "utf8");
    const quiet = runCli(["--write", "--quiet", changedPath]);
    expect(quiet.status).toBe(0);
    expect(quiet.stderr).toBe("");
    expect(readFileSync(changedPath, "utf8")).toBe('query = "SELECT id FROM users"\n');
  });

  it("exits 1 on unformatted files and 0 on formatted files with --check", () => {
    const filePath = join(tempDir, "check_test.py");
    const unformatted = 'query = "select id from users"\n';
    writeFileSync(filePath, unformatted, "utf8");

    // Unformatted check fails
    const unformattedRes = runCli(["--check", filePath]);
    expect(unformattedRes.status).toBe(1);
    expect(unformattedRes.stderr).toContain(filePath);
    expect(unformattedRes.stderr).toContain("inline-sql-toolkit:");
    // File content not modified
    expect(readFileSync(filePath, "utf8")).toBe(unformatted);

    // Format file
    runCli(["-w", filePath]);

    // Formatted check passes
    const formattedRes = runCli(["--check", filePath]);
    expect(formattedRes.status).toBe(0);
    expect(formattedRes.stderr).toBe("");
  });

  it("checks Python files recursively when given a directory", () => {
    const rootDir = join(tempDir, "directory_check_test");
    const nestedDir = join(rootDir, "nested", "deeper");
    mkdirSync(nestedDir, { recursive: true });
    const filePath = join(nestedDir, "query.py");
    writeFileSync(filePath, 'query = "select id from users"\n', "utf8");

    const unformattedRes = runCli(["--check", rootDir]);
    expect(unformattedRes.status).toBe(1);
    expect(unformattedRes.stderr).toContain(filePath);

    const writeRes = runCli(["--write", rootDir]);
    expect(writeRes.status).toBe(0);
    expect(readFileSync(filePath, "utf8")).toBe('query = "SELECT id FROM users"\n');

    const formattedRes = runCli(["--check", rootDir]);
    expect(formattedRes.status).toBe(0);
    expect(formattedRes.stderr).toBe("");
  });

  it("writes .py and .mo.py files from a directory and leaves other files byte-identical", () => {
    const rootDir = join(tempDir, "directory_write_test");
    const nestedDir = join(rootDir, "nested");
    mkdirSync(nestedDir, { recursive: true });
    const pythonFile = join(rootDir, "query.py");
    const marimoFile = join(nestedDir, "notebook.mo.py");
    const textFile = join(rootDir, "notes.txt");
    const textBytes = Buffer.from([0, 255, 10, 13, 128, 65]);
    writeFileSync(pythonFile, 'query = "select id from users"\n', "utf8");
    writeFileSync(marimoFile, 'query = "select name from users"\n', "utf8");
    writeFileSync(textFile, textBytes);

    const res = runCli(["--write", rootDir]);
    expect(res.status).toBe(0);
    expect(readFileSync(pythonFile, "utf8")).toBe('query = "SELECT id FROM users"\n');
    expect(readFileSync(marimoFile, "utf8")).toBe('query = "SELECT name FROM users"\n');
    expect(readFileSync(textFile).equals(textBytes)).toBe(true);

    const stdoutRes = runCli([rootDir]);
    expect(stdoutRes.status).toBe(0);
    expect(stdoutRes.stdout).toBe(
      ['query = "SELECT name FROM users"', 'query = "SELECT id FROM users"', ""].join("\n"),
    );
  });

  it("keeps processing explicitly named files regardless of extension", () => {
    const filePath = join(tempDir, "explicit_extension_test.txt");
    writeFileSync(filePath, 'query = "select id from users"\n', "utf8");

    const res = runCli([filePath]);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('query = "SELECT id FROM users"\n');
  });

  it("skips dependency, environment, cache, and dot-directories during directory scans", () => {
    const rootDir = join(tempDir, "directory_exclusion_test");
    const excludedDirectories = [
      "node_modules",
      ".venv",
      "venv",
      "__pycache__",
      ".git",
      ".jj",
      ".hidden",
    ];
    mkdirSync(rootDir, { recursive: true });
    const rootFile = join(rootDir, "included.py");
    const excludedFiles = excludedDirectories.map((directory) => {
      const directoryPath = join(rootDir, directory);
      mkdirSync(directoryPath, { recursive: true });
      const filePath = join(directoryPath, "ignored.py");
      writeFileSync(filePath, 'query = "select id from users"\n', "utf8");
      return filePath;
    });
    writeFileSync(rootFile, 'query = "select id from users"\n', "utf8");

    const res = runCli(["--write", rootDir]);
    expect(res.status).toBe(0);
    expect(readFileSync(rootFile, "utf8")).toBe('query = "SELECT id FROM users"\n');
    for (const filePath of excludedFiles) {
      expect(readFileSync(filePath, "utf8")).toBe('query = "select id from users"\n');
    }
  });

  it("skips virtual environments under any name but scans source directories named env", () => {
    const rootDir = join(tempDir, "directory_virtual_environment_test");
    const libraryDir = join(rootDir, "services", "venv311", "lib", "site-packages");
    const sourceDir = join(rootDir, "env");
    mkdirSync(libraryDir, { recursive: true });
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(join(rootDir, "services", "venv311", "pyvenv.cfg"), "version = 3.12.0\n", "utf8");
    const libraryFile = join(libraryDir, "library.py");
    const sourceFile = join(sourceDir, "settings.py");
    for (const filePath of [libraryFile, sourceFile]) {
      writeFileSync(filePath, 'query = "select id from users"\n', "utf8");
    }

    const res = runCli(["--write", rootDir]);
    expect(res.status).toBe(0);
    expect(readFileSync(sourceFile, "utf8")).toBe('query = "SELECT id FROM users"\n');
    expect(readFileSync(libraryFile, "utf8")).toBe('query = "select id from users"\n');
  });

  it("skips directories and files matched by --exclude during directory scans", () => {
    const rootDir = join(tempDir, "directory_user_exclusion_test");
    const generatedDir = join(rootDir, "generated");
    const migrationsDir = join(rootDir, "migrations");
    mkdirSync(generatedDir, { recursive: true });
    mkdirSync(migrationsDir, { recursive: true });
    const includedFile = join(rootDir, "included.py");
    const generatedFile = join(generatedDir, "ignored.py");
    const migrationFile = join(migrationsDir, "0001_initial.py");
    const draftFile = join(rootDir, "draft_queries.py");
    for (const filePath of [includedFile, generatedFile, migrationFile, draftFile]) {
      writeFileSync(filePath, 'query = "select id from users"\n', "utf8");
    }

    const res = runCli([
      "--write",
      "--exclude",
      "generated",
      "--exclude",
      "migrations/*",
      "--exclude",
      "draft_*",
      rootDir,
    ]);
    expect(res.status).toBe(0);
    expect(readFileSync(includedFile, "utf8")).toBe('query = "SELECT id FROM users"\n');
    for (const filePath of [generatedFile, migrationFile, draftFile]) {
      expect(readFileSync(filePath, "utf8")).toBe('query = "select id from users"\n');
    }
  });

  it("still processes a file named explicitly even when --exclude matches it", () => {
    const filePath = join(tempDir, "explicit_exclude_test.py");
    writeFileSync(filePath, 'query = "select id from users"\n', "utf8");

    const res = runCli(["--exclude", "explicit_*", filePath]);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('query = "SELECT id FROM users"\n');
  });

  it("exits 2 when --exclude removes every Python file from a directory", () => {
    const rootDir = join(tempDir, "directory_all_excluded_test");
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(join(rootDir, "query.py"), 'query = "select id from users"\n', "utf8");

    const res = runCli(["--check", "--exclude", "*.py", rootDir]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("no .py or .mo.py files found in directory");
  });

  it("does not follow symbolic-link directories while scanning", () => {
    const rootDir = join(tempDir, "directory_symlink_test");
    const linkedTargetDir = join(tempDir, "directory_symlink_target");
    mkdirSync(rootDir, { recursive: true });
    mkdirSync(linkedTargetDir, { recursive: true });
    const includedFile = join(rootDir, "included.py");
    const linkedFile = join(linkedTargetDir, "linked.py");
    writeFileSync(includedFile, 'query = "select id from users"\n', "utf8");
    writeFileSync(linkedFile, 'query = "select name from users"\n', "utf8");
    symlinkSync(linkedTargetDir, join(rootDir, "linked"), "dir");

    const res = runCli(["--write", rootDir]);
    expect(res.status).toBe(0);
    expect(readFileSync(includedFile, "utf8")).toBe('query = "SELECT id FROM users"\n');
    expect(readFileSync(linkedFile, "utf8")).toBe('query = "select name from users"\n');

    const linkArgument = join(tempDir, "directory_symlink_argument");
    symlinkSync(linkedTargetDir, linkArgument, "dir");
    const linkedDirectoryRes = runCli(["--check", `${linkArgument}${sep}`]);
    expect(linkedDirectoryRes.status).toBe(2);
    expect(linkedDirectoryRes.stderr).toContain(linkArgument);
  });

  it("processes a file only once when it is named directly and found in a directory", () => {
    const rootDir = join(tempDir, "directory_dedup_test");
    mkdirSync(rootDir, { recursive: true });
    const filePath = join(rootDir, "query.py");
    const original = 'query = "select id from users"\n';
    const formatted = 'query = "SELECT id FROM users"\n';
    writeFileSync(filePath, original, "utf8");

    const stdoutRes = runCli([rootDir, filePath]);
    expect(stdoutRes.status).toBe(0);
    expect(stdoutRes.stdout).toBe(formatted);

    const writeRes = runCli(["--write", rootDir, filePath]);
    expect(writeRes.status).toBe(0);
    expect(readFileSync(filePath, "utf8")).toBe(formatted);
  });

  it("exits 2 and names a directory with no Python files", () => {
    const emptyDir = join(tempDir, "directory_without_python_test");
    mkdirSync(emptyDir, { recursive: true });
    writeFileSync(join(emptyDir, "notes.txt"), "not Python\n", "utf8");

    const res = runCli(["--check", emptyDir]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(emptyDir);
    expect(res.stderr).toContain("no .py or .mo.py files found in directory");
  });

  it("finds and applies .inline-sql.json from parent directory", () => {
    const parentDir = join(tempDir, "parent_config_test");
    const childDir = join(parentDir, "child");
    mkdirSync(childDir, { recursive: true });

    // Config specifying lowercase keywords and indent width 4
    writeFileSync(
      join(parentDir, ".inline-sql.json"),
      JSON.stringify({
        format: {
          keywordCase: "lower",
          indentWidth: 4,
          dialect: "sqlite",
          commaPosition: "before",
        },
      }),
      "utf8",
    );

    const childPy = join(childDir, "query.py");
    writeFileSync(
      childPy,
      ['query = """--sql', "SELECT id, name FROM users", '"""', ""].join("\n"),
      "utf8",
    );

    // Run from child directory
    const res = runCli(["query.py"], { cwd: childDir });
    expect(res.status).toBe(0);
    // Lowercase keywords from parent config
    expect(res.stdout).toContain("select");
    expect(res.stdout).toContain("from");
    // Indent width 4
    expect(res.stdout).toContain("    id");
    // Leading comma from parent config
    expect(res.stdout).toMatch(/id\n\s+, name/);

    // CLI flag overrides config file
    const overrideRes = runCli(["--keyword-case", "upper", "query.py"], { cwd: childDir });
    expect(overrideRes.status).toBe(0);
    expect(overrideRes.stdout).toContain("SELECT");
  });

  it("finds .inline-sql.json from the target path when the working directory has none", () => {
    const projectDir = join(tempDir, "target_config_project");
    const elsewhereDir = join(tempDir, "target_config_elsewhere");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(elsewhereDir, { recursive: true });

    writeFileSync(
      join(projectDir, ".inline-sql.json"),
      JSON.stringify({ format: { keywordCase: "lower" } }),
      "utf8",
    );
    const targetPy = join(projectDir, "query.py");
    writeFileSync(targetPy, 'query = "select id from users"\n', "utf8");

    // cwd (elsewhereDir) and its parents hold no config, so the target
    // file's project config must be picked up instead of the defaults.
    const res = runCli([targetPy], { cwd: elsewhereDir });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('query = "select id from users"\n');

    // A directory argument contributes its own directory as the search start.
    const dirRes = runCli([projectDir], { cwd: elsewhereDir });
    expect(dirRes.status).toBe(0);
    expect(dirRes.stdout).toBe('query = "select id from users"\n');
  });

  it("prefers the working directory config over the target path config", () => {
    const projectDir = join(tempDir, "cwd_precedence_project");
    const workDir = join(tempDir, "cwd_precedence_work");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });

    writeFileSync(
      join(projectDir, ".inline-sql.json"),
      JSON.stringify({ format: { keywordCase: "lower" } }),
      "utf8",
    );
    writeFileSync(
      join(workDir, ".inline-sql.json"),
      JSON.stringify({ format: { keywordCase: "upper" } }),
      "utf8",
    );
    const targetPy = join(projectDir, "query.py");
    writeFileSync(targetPy, 'query = "select id from users"\n', "utf8");

    const res = runCli([targetPy], { cwd: workDir });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('query = "SELECT id FROM users"\n');
  });

  it("keeps ordinals by default and replaces them only when asked", () => {
    const input = 'query = "select a, b from t order by 1, 2"\n';
    expect(runCli([], { input }).stdout).toBe('query = "SELECT a, b FROM t ORDER BY 1, 2"\n');
    expect(runCli(["--ordinals"], { input }).stdout).toBe(
      'query = "SELECT a, b FROM t ORDER BY a, b"\n',
    );

    const configDir = join(tempDir, "ordinals_config");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, ".inline-sql.json"),
      JSON.stringify({ format: { replaceOrdinals: true } }),
      "utf8",
    );
    expect(runCli([], { input, cwd: configDir }).stdout).toBe(
      'query = "SELECT a, b FROM t ORDER BY a, b"\n',
    );
    expect(runCli(["--no-ordinals"], { input, cwd: configDir }).stdout).toBe(
      'query = "SELECT a, b FROM t ORDER BY 1, 2"\n',
    );
    const both = runCli(["--ordinals", "--no-ordinals"], { input });
    expect(both.status).toBe(2);
    expect(both.stderr).toContain("cannot use --ordinals and --no-ordinals together");
  });

  it("reports skipped candidates on stderr unless --quiet", () => {
    const input = 'query = "SELECT 1 " "FROM t"\nother = "select 1"\n';
    const res = runCli(["--check"], { input });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(
      "inline-sql-toolkit: <stdin>: skipped 1 SQL candidate (UNSUPPORTED_LITERAL x1)",
    );
    const quiet = runCli(["--quiet"], { input });
    expect(quiet.status).toBe(0);
    expect(quiet.stderr).toBe("");
    expect(quiet.stdout).toBe('query = "SELECT 1 " "FROM t"\nother = "SELECT 1"\n');
  });

  it("exits 2 on invalid configuration values", () => {
    const filePath = join(tempDir, "valid.py");
    writeFileSync(filePath, 'query = "select 1"\n', "utf8");

    // Invalid CLI dialect
    const dialectRes = runCli(["--dialect", "invalid_dialect", filePath]);
    expect(dialectRes.status).toBe(2);
    expect(dialectRes.stderr).toContain("inline-sql-toolkit: invalid configuration");

    // Invalid CLI indent width
    const indentRes = runCli(["--indent-width", "99", filePath]);
    expect(indentRes.status).toBe(2);
    expect(indentRes.stderr).toContain("inline-sql-toolkit: invalid configuration");

    // Invalid config file
    const badConfig = join(tempDir, "bad_config.json");
    writeFileSync(badConfig, JSON.stringify({ format: { wrapAfter: 10 } }), "utf8");
    const configRes = runCli(["-c", badConfig, filePath]);
    expect(configRes.status).toBe(2);
    expect(configRes.stderr).toContain("inline-sql-toolkit: invalid configuration");
  });

  it("exits 2 on unknown CLI options", () => {
    const res = runCli(["--no-such-option"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("inline-sql-toolkit:");
  });

  it("moves wrapping commas to the next line with --comma-position before", () => {
    const filePath = join(tempDir, "comma_before.py");
    writeFileSync(
      filePath,
      ['query = """--sql', "SELECT id, name FROM users", '"""', ""].join("\n"),
      "utf8",
    );

    const res = runCli(["--comma-position", "before", filePath]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("    id\n    , name\n");

    const defaultRes = runCli([filePath]);
    expect(defaultRes.status).toBe(0);
    expect(defaultRes.stdout).toContain("    id,\n    name\n");

    const badRes = runCli(["--comma-position", "middle", filePath]);
    expect(badRes.status).toBe(2);
    expect(badRes.stderr).toContain("inline-sql-toolkit: invalid configuration");
  });

  it("keeps functions on one line with --keep-functions-inline", () => {
    const filePath = join(tempDir, "fn_inline.py");
    writeFileSync(
      filePath,
      [
        'query = """--sql',
        "SELECT COUNT(CASE WHEN a THEN 1 ELSE 0 END) AS n FROM t",
        '"""',
        "",
      ].join("\n"),
      "utf8",
    );

    const on = runCli(["--keep-functions-inline", filePath]);
    expect(on.status).toBe(0);
    expect(on.stdout).toContain("  COUNT(CASE WHEN a THEN 1 ELSE 0 END) AS n\n");

    const off = runCli([filePath]);
    expect(off.status).toBe(0);
    expect(off.stdout).toContain("COUNT(\n");
  });

  it("displays version matching package.json on --version", () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8")) as {
      version: string;
    };

    const res = runCli(["--version"]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(pkg.version);
  });

  it("displays help text on --help and -h", () => {
    const res = runCli(["--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Usage: inline-sql-toolkit [options] [files-or-directories...]");
    expect(res.stdout).toContain("-w, --write");
    expect(res.stdout).toContain("--check");
    expect(res.stdout).toContain("Directories are scanned recursively for .py and .mo.py files");

    const resShort = runCli(["-h"]);
    expect(resShort.status).toBe(0);
    expect(resShort.stdout).toContain(
      "Usage: inline-sql-toolkit [options] [files-or-directories...]",
    );
  });

  it("does not partially write files if an error occurs during multi-file processing", () => {
    const file1 = join(tempDir, "file1.py");
    const file2 = join(tempDir, "non_existent_file2.py");
    const original1 = 'query = "select 1"\n';
    writeFileSync(file1, original1, "utf8");

    const res = runCli(["--write", file1, file2]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("inline-sql-toolkit:");
    // file1 must not have been modified
    expect(readFileSync(file1, "utf8")).toBe(original1);
  });

  it("exits 0 with empty stderr when unformatted SQL has skip pragma under --check", () => {
    const unformattedWithPragma = 'query = "select a,b from t"  # inline-sql: skip\n';
    const res = runCli(["--check"], { input: unformattedWithPragma });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
  });

  it("formats only unskipped SQL and leaves pragma-skipped SQL byte-identical with --write", () => {
    const filePath = join(tempDir, "write-skip.py");
    const originalContent = [
      'skipped = "select a,b from t"  # inline-sql: skip',
      'formatted = "select a,b from t"',
      "",
    ].join("\n");
    writeFileSync(filePath, originalContent, "utf8");

    const res = runCli(["--write", filePath]);
    expect(res.status).toBe(0);

    const updatedContent = readFileSync(filePath, "utf8");
    const lines = updatedContent.split("\n");
    expect(lines[0]).toBe('skipped = "select a,b from t"  # inline-sql: skip');
    expect(lines[1]).toBe('formatted = "SELECT a, b FROM t"');
  });

  it("prints a unified diff and exits 1 with --diff without modifying the file", () => {
    const filePath = join(tempDir, "diff_test.py");
    const original = 'query = "select id from users"\n';
    writeFileSync(filePath, original, "utf8");

    const res = runCli(["--diff", filePath]);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain(`--- a/${filePath}`);
    expect(res.stdout).toContain(`+++ b/${filePath}`);
    expect(res.stdout).toContain('-query = "select id from users"');
    expect(res.stdout).toContain('+query = "SELECT id FROM users"');
    expect(readFileSync(filePath, "utf8")).toBe(original);

    runCli(["--write", filePath]);
    const formattedRes = runCli(["--diff", filePath]);
    expect(formattedRes.status).toBe(0);
    expect(formattedRes.stdout).toBe("");
  });

  it("prints a unified diff for stdin with --diff", () => {
    const res = runCli(["--diff"], { input: 'query = "select id from users"\n' });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("--- <stdin>");
    expect(res.stdout).toContain('+query = "SELECT id FROM users"');

    const clean = runCli(["--diff"], { input: 'query = "SELECT id FROM users"\n' });
    expect(clean.status).toBe(0);
    expect(clean.stdout).toBe("");
  });

  it("formats stdin when - is given explicitly", () => {
    const inputCode = 'query = "select id, name from users where id = 1"\n';
    const res = runCli(["-"], { input: inputCode });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.stdout).toBe('query = "SELECT id, name FROM users WHERE id = 1"\n');
  });

  it("combines - with file arguments in argument order and reads stdin once", () => {
    const filePath = join(tempDir, "dash_mix.py");
    writeFileSync(filePath, 'from_file = "select id from files"\n', "utf8");
    const stdinCode = 'from_stdin = "select id from stdin"\n';

    const stdinFirst = runCli(["-", filePath], { input: stdinCode });
    expect(stdinFirst.status).toBe(0);
    expect(stdinFirst.stdout).toBe(
      'from_stdin = "SELECT id FROM stdin"\nfrom_file = "SELECT id FROM files"\n',
    );

    const stdinLast = runCli([filePath, "-"], { input: stdinCode });
    expect(stdinLast.status).toBe(0);
    expect(stdinLast.stdout).toBe(
      'from_file = "SELECT id FROM files"\nfrom_stdin = "SELECT id FROM stdin"\n',
    );

    const repeated = runCli(["-", "-"], { input: stdinCode });
    expect(repeated.status).toBe(0);
    expect(repeated.stdout).toBe('from_stdin = "SELECT id FROM stdin"\n');
  });

  it("supports --check and --diff with -", () => {
    const unformatted = 'query = "select id from users"\n';
    const check = runCli(["--check", "-"], { input: unformatted });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("inline-sql-toolkit: stdin is not formatted");

    const cleanCheck = runCli(["--check", "-"], {
      input: 'query = "SELECT id FROM users"\n',
    });
    expect(cleanCheck.status).toBe(0);

    const diff = runCli(["--diff", "-"], { input: unformatted });
    expect(diff.status).toBe(1);
    expect(diff.stdout).toContain("--- <stdin>");
    expect(diff.stdout).toContain('+query = "SELECT id FROM users"');
  });

  it("rejects --write combined with -", () => {
    const res = runCli(["--write", "-"], { input: 'query = "select 1"\n' });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("cannot use --write with stdin input");
  });

  it("rejects --diff combined with --write or --check", () => {
    const filePath = join(tempDir, "diff_conflict_test.py");
    writeFileSync(filePath, 'query = "select 1"\n', "utf8");
    const withWrite = runCli(["--diff", "--write", filePath]);
    expect(withWrite.status).toBe(2);
    expect(withWrite.stderr).toContain("cannot use --diff and --write together");
    const withCheck = runCli(["--diff", "--check", filePath]);
    expect(withCheck.status).toBe(2);
    expect(withCheck.stderr).toContain("cannot use --diff and --check together");
  });

  it("runs from the packed npm tarball", () => {
    // The published artifact is the tarball, not the working tree. 0.4.7 shipped
    // without dist/package.json (excluded by .npmignore), so Node loaded the CJS
    // bundle as ESM ("module is not defined in ES module scope") and the CLI died
    // on start — invisible to every test that ran `node dist/cli.js` locally,
    // because the working tree has dist/package.json. Only packing and running
    // the extracted tree catches it.
    const packDir = mkdtempSync(join(tmpdir(), "inline-sql-toolkit-pack-"));
    try {
      const packed = spawnSync("npm", ["pack", "--pack-destination", packDir], {
        cwd: resolve(__dirname, "../.."),
        encoding: "utf8",
      });
      expect(packed.status).toBe(0);
      const tarball = readdirSync(packDir).find((name) => name.endsWith(".tgz"));
      expect(tarball).toBeDefined();
      if (tarball === undefined) return;

      const extractDir = join(packDir, "extract");
      mkdirSync(extractDir);
      const untar = spawnSync("tar", ["xzf", join(packDir, tarball), "-C", extractDir], {
        encoding: "utf8",
      });
      expect(untar.status).toBe(0);

      const packageRoot = join(extractDir, "package");
      const cliEntry = join(packageRoot, "dist", "cli.js");
      expect(existsSync(cliEntry)).toBe(true);
      // dist/package.json marks dist/ as CommonJS; without it the CLI cannot load.
      expect(existsSync(join(packageRoot, "dist", "package.json"))).toBe(true);

      const version = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
        version: string;
      };
      const run = spawnSync(process.execPath, [cliEntry, "--version"], { encoding: "utf8" });
      expect(run.status).toBe(0);
      expect(run.stdout.trim()).toBe(version.version);
    } finally {
      rmSync(packDir, { recursive: true, force: true });
    }
  });
});
