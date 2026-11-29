/**
 * Minimal line-based unified diff, used by the CLI's `--diff` mode.
 *
 * Implemented in-house so the CLI keeps its single runtime dependency
 * (`sql-formatter`). The diff is line-oriented with three lines of context,
 * matching the shape developers expect from `git diff` / `diff -u`.
 */

interface SplitText {
  readonly lines: readonly string[];
  readonly endsWithNewline: boolean;
}

function splitText(text: string): SplitText {
  if (text === "") return { lines: [], endsWithNewline: true };
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

type Op =
  | { readonly kind: "equal"; readonly oldIndex: number; readonly newIndex: number }
  | { readonly kind: "delete"; readonly oldIndex: number }
  | { readonly kind: "insert"; readonly newIndex: number };

/** Above this line-count product, LCS is skipped and the file is shown as replaced. */
const LCS_CELL_LIMIT = 4_000_000;

function computeOps(before: readonly string[], after: readonly string[]): Op[] {
  if (before.length * after.length > LCS_CELL_LIMIT) {
    return [
      ...before.map((_, oldIndex): Op => ({ kind: "delete", oldIndex })),
      ...after.map((_, newIndex): Op => ({ kind: "insert", newIndex })),
    ];
  }
  const rows = before.length + 1;
  const cols = after.length + 1;
  const lcs = new Uint32Array(rows * cols);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lcs[i * cols + j] =
        before[i] === after[j]
          ? (lcs[(i + 1) * cols + (j + 1)] ?? 0) + 1
          : Math.max(lcs[(i + 1) * cols + j] ?? 0, lcs[i * cols + (j + 1)] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      ops.push({ kind: "equal", oldIndex: i, newIndex: j });
      i++;
      j++;
    } else if ((lcs[(i + 1) * cols + j] ?? 0) >= (lcs[i * cols + (j + 1)] ?? 0)) {
      ops.push({ kind: "delete", oldIndex: i });
      i++;
    } else {
      ops.push({ kind: "insert", newIndex: j });
      j++;
    }
  }
  while (i < before.length) ops.push({ kind: "delete", oldIndex: i++ });
  while (j < after.length) ops.push({ kind: "insert", newIndex: j++ });
  return ops;
}

function rangeText(startIndex: number, count: number): string {
  const start = count === 0 ? startIndex : startIndex + 1;
  return count === 1 ? `${start}` : `${start},${count}`;
}

/**
 * Return a unified diff of *before* and *after* under *label*, or an empty
 * string when the two texts are identical.
 */
export function unifiedDiff(label: string, before: string, after: string, context = 3): string {
  if (before === after) return "";
  const oldText = splitText(before);
  const newText = splitText(after);
  const ops = computeOps(oldText.lines, newText.lines);

  const changeIndexes = ops.flatMap((op, index) => (op.kind === "equal" ? [] : [index]));
  if (changeIndexes.length === 0) return "";

  interface Hunk {
    start: number;
    end: number;
  }
  const hunks: Hunk[] = [];
  for (const index of changeIndexes) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = hunks[hunks.length - 1];
    if (last !== undefined && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const oldHeader = label === "<stdin>" ? "<stdin>" : `a/${label}`;
  const newHeader = label === "<stdin>" ? "<stdin>" : `b/${label}`;
  const out: string[] = [`--- ${oldHeader}`, `+++ ${newHeader}`];

  for (const hunk of hunks) {
    const hunkOps = ops.slice(hunk.start, hunk.end + 1);
    const oldStart = hunkOps.find((op) => op.kind !== "insert")?.oldIndex ?? 0;
    const newStart = hunkOps.find((op) => op.kind !== "delete")?.newIndex ?? 0;
    const oldCount = hunkOps.filter((op) => op.kind !== "insert").length;
    const newCount = hunkOps.filter((op) => op.kind !== "delete").length;
    out.push(`@@ -${rangeText(oldStart, oldCount)} +${rangeText(newStart, newCount)} @@`);
    for (const op of hunkOps) {
      if (op.kind === "equal") {
        out.push(` ${oldText.lines[op.oldIndex] ?? ""}`);
        if (
          (op.oldIndex === oldText.lines.length - 1 && !oldText.endsWithNewline) ||
          (op.newIndex === newText.lines.length - 1 && !newText.endsWithNewline)
        ) {
          out.push("\\ No newline at end of file");
        }
      } else if (op.kind === "delete") {
        out.push(`-${oldText.lines[op.oldIndex] ?? ""}`);
        if (op.oldIndex === oldText.lines.length - 1 && !oldText.endsWithNewline) {
          out.push("\\ No newline at end of file");
        }
      } else {
        out.push(`+${newText.lines[op.newIndex] ?? ""}`);
        if (op.newIndex === newText.lines.length - 1 && !newText.endsWithNewline) {
          out.push("\\ No newline at end of file");
        }
      }
    }
  }
  return `${out.join("\n")}\n`;
}
