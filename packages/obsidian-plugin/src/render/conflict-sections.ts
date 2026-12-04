// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Reading view draws a note in sections (roughly, runs of lines between blank
// lines), and a conflict block can span several of them. This decides, for one
// section, what Reading view shows in its place: the card of a block that
// starts in it, nothing for the rest of that block, and the section's other
// lines as Markdown. Pure, so tests run without Obsidian.

import { parseConflicts } from "@docket/core";
import type { Card } from "./conflict-state.ts";

/** Piece is one part of a section in Reading view, in note order. */
export type Piece =
    | { kind: "md"; text: string }
    | { kind: "card"; card: Card; total: number };

/** Block is a conflict block with the note lines it spans. */
interface Block {
    card: Card;
    first: number;
    last: number;
}

/** memo holds the blocks of the last note read, as every section asks again. */
let memo: { text: string; lines: string[]; blocks: Block[] } | null = null;

/**
 * sectionPlan returns what Reading view shows for the section spanning lines
 * `lineStart` to `lineEnd` (0-based, inclusive) of `text`: null when the section
 * touches no conflict block, so it stays as rendered; otherwise its pieces,
 * empty when the section lies inside a block whose card an earlier section
 * draws.
 */
export function sectionPlan(
    text: string,
    lineStart: number,
    lineEnd: number,
): Piece[] | null {
    if (!text.includes("<<<<<<<")) return null;
    const { lines, blocks } = read(text);
    const touched = blocks.filter(
        (b) => b.first <= lineEnd && b.last >= lineStart,
    );
    if (touched.length === 0) return null;
    const out: Piece[] = [];
    let run: string[] = [];
    const flush = (): void => {
        if (run.some((l) => l.trim() !== "")) {
            out.push({ kind: "md", text: run.join("\n") });
        }
        run = [];
    };
    for (let l = lineStart; l <= lineEnd; l++) {
        const b = touched.find((x) => x.first <= l && l <= x.last);
        if (b === undefined) {
            run.push(lines[l] ?? "");
            continue;
        }
        flush();
        if (l === b.first) {
            out.push({ kind: "card", card: b.card, total: blocks.length });
        }
    }
    flush();
    return out;
}

/** read finds the conflict blocks of `text` and the lines each spans. */
function read(text: string): { lines: string[]; blocks: Block[] } {
    if (memo?.text === text) return memo;
    const lines = text.split("\n");
    const starts: number[] = [];
    let at = 0;
    for (const l of lines) {
        starts.push(at);
        at += l.length + 1;
    }
    const lineOf = (pos: number): number => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if ((starts[mid] ?? 0) <= pos) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    };
    const blocks = parseConflicts(text).map((c, i) => ({
        card: { ...c, n: i + 1 },
        first: lineOf(c.from),
        last: lineOf(c.to),
    }));
    memo = { text, lines, blocks };
    return memo;
}
