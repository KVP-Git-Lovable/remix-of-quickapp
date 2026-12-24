// Two versions of a file, line by line, for the "before and after" view of a
// fix. Lines only one side has are marked; long stretches that did not change
// are folded to a few lines around each change.
export interface DiffLine {
  kind: "same" | "gone" | "new" | "skip";
  text: string;
  /** The line's number in its own version (0 for a fold). */
  number: number;
}

type Op = { kind: "same" | "gone" | "new"; text: string; a: number; b: number };

function lines(text: string): string[] {
  if (text === "") return [];
  const parts = text.replace(/\r\n/g, "\n").split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function operations(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const ops: Op[] = [];
  for (let index = 0; index < start; index += 1) ops.push({ kind: "same", text: a[index], a: index + 1, b: index + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > 4_000_000) {
    // Too large to compare line by line: shown as one block out, one block in.
    midA.forEach((text, index) => ops.push({ kind: "gone", text, a: start + index + 1, b: 0 }));
    midB.forEach((text, index) => ops.push({ kind: "new", text, a: 0, b: start + index + 1 }));
  } else {
    // Longest common subsequence, from the end, so the walk forward reads it directly.
    const width = midB.length + 1;
    const table = new Uint32Array((midA.length + 1) * width);
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
        ops.push({ kind: "same", text: midA[i], a: start + i + 1, b: start + j + 1 });
        i += 1; j += 1;
      } else if (i < midA.length && (j >= midB.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
        ops.push({ kind: "gone", text: midA[i], a: start + i + 1, b: 0 });
        i += 1;
      } else {
        ops.push({ kind: "new", text: midB[j], a: 0, b: start + j + 1 });
        j += 1;
      }
    }
  }
  for (let index = 0; endA + index < a.length; index += 1) ops.push({ kind: "same", text: a[endA + index], a: endA + index + 1, b: endB + index + 1 });
  return ops;
}

/** The two sides of a change. `context` unchanged lines are kept around each change. */
export function sideBySide(before: string, after: string, context = 3): { before: DiffLine[]; after: DiffLine[]; added: number; removed: number } {
  const ops = operations(lines(before), lines(after));
  const keep = new Uint8Array(ops.length);
  ops.forEach((op, index) => {
    if (op.kind === "same") return;
    for (let near = Math.max(0, index - context); near <= Math.min(ops.length - 1, index + context); near += 1) keep[near] = 1;
  });
  const left: DiffLine[] = [];
  const right: DiffLine[] = [];
  let hidden = 0;
  const fold = () => {
    if (hidden === 0) return;
    const text = `… ${hidden} unchanged line${hidden === 1 ? "" : "s"}`;
    left.push({ kind: "skip", text, number: 0 });
    right.push({ kind: "skip", text, number: 0 });
    hidden = 0;
  };
  let added = 0;
  let removed = 0;
  ops.forEach((op, index) => {
    if (!keep[index]) { hidden += 1; return; }
    fold();
    if (op.kind === "same") {
      left.push({ kind: "same", text: op.text, number: op.a });
      right.push({ kind: "same", text: op.text, number: op.b });
    } else if (op.kind === "gone") {
      removed += 1;
      left.push({ kind: "gone", text: op.text, number: op.a });
    } else {
      added += 1;
      right.push({ kind: "new", text: op.text, number: op.b });
    }
  });
  fold();
  return { before: left, after: right, added, removed };
}
