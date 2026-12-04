// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// A vendored, dependency-free three-way line merge (the diff3 algorithm), used
// by the pull to fold remote changes into a note without clobbering unpushed
// local edits. Given a common `base`, the `local` note, and the `remote` render,
// it emits the merged text and reports whether any region genuinely conflicts.
// Non-overlapping changes from the two sides merge silently; only regions both
// sides changed differently get diff3-style conflict markers (local, base,
// remote), so the note stays resolvable in place (VS Code shows a merge UI; the
// Obsidian plugin draws each region as a conflict card).
//
// The engine is line-based (matching how the flavor renderer emits Markdown).
// Inside a region both sides changed, it pairs lines by their shared words, so
// a paragraph one side renumbered still takes a word edit from the other; edits
// to the same or neighbouring words conflict. It operates on plain strings with
// no filesystem, git, or YAML knowledge, so it is identical in the CLI and the
// Obsidian plugin and is unit-tested on its own. It is deliberately compact
// rather than optimal: the LCS is a quadratic DP, which is ample for note-sized
// inputs.

/** MergeLabels name the two sides in the conflict markers this merge emits. */
export interface MergeLabels {
    /** Label after `<<<<<<<` — the local side (the user's edits). */
    local: string;
    /**
     * Label after `>>>>>>>` — the remote side (Confluence); a function makes
     * one label per clash (it names who changed that block).
     */
    remote: string | ((clash: Clash) => string);
    /** Label after `|||||||` — the base (the last pulled version). */
    base: string;
}

/** MergeResult is a three-way merge's output text and whether it conflicts. */
export interface MergeResult {
    /** The merged body, with git-style markers around any conflicting region. */
    text: string;
    /** True when at least one region conflicted and carries markers. */
    conflict: boolean;
}

/** The marker lines a conflict region is wrapped in. */
const OURS = "<<<<<<<";
const BASE = "|||||||";
const SPLIT = "=======";
const THEIRS = ">>>>>>>";

/**
 * hasConflictMarkers reports whether `text` still carries an unresolved conflict
 * marker. It keys off the `<<<<<<<`/`>>>>>>>` lines only, never the `=======`
 * separator, because a bare line of `=` is a valid Markdown setext heading — the
 * angle-bracket markers have no Markdown meaning and so are unambiguous.
 */
export function hasConflictMarkers(text: string): boolean {
    return /^<<<<<<< /m.test(text) || /^>>>>>>> /m.test(text);
}

/**
 * mergeThreeWay merges `local` and `remote` against their common `base`,
 * line by line. A region only one side changed is taken from that side; a region
 * both changed identically is taken once. A region both changed differently is
 * merged again paragraph by paragraph ({@link mergeRegion}), so a paragraph the
 * remote renumbered still pairs with its edited local copy; what still clashes
 * is wrapped in conflict markers labelled with `labels`, the base text between
 * `|||||||` and `=======`. Passing an empty `base` degrades to a two-way
 * merge: any difference between the sides is one conflict spanning the whole
 * body (used when no cached base is available).
 */
export function mergeThreeWay(
    base: string,
    local: string,
    remote: string,
    labels: MergeLabels,
): MergeResult {
    const chunks = diff3(
        splitLines(base),
        splitLines(local),
        splitLines(remote),
        false,
    ).flatMap((c) => (isClash(c) ? mergeRegion(c) : [c]));

    const out: string[] = [];
    let conflict = false;
    for (const c of joinClashes(chunks)) {
        if (!isClash(c)) {
            out.push(...c.lines);
            continue;
        }
        conflict = true;
        out.push(`${OURS} ${labels.local}`);
        out.push(...c.local);
        out.push(`${BASE} ${labels.base}`);
        out.push(...c.base);
        out.push(SPLIT);
        out.push(...c.remote);
        const remote =
            typeof labels.remote === "string"
                ? labels.remote
                : labels.remote(c);
        out.push(`${THEIRS} ${remote}`);
    }
    return { text: out.join("\n"), conflict };
}

/** Chunk is a stretch of merge output: settled lines or a clash. */
type Chunk = Settled | Clash;

/** Settled lines need no decision. */
interface Settled {
    lines: string[];
}

/** Clash is a base stretch both sides changed differently. */
export interface Clash {
    base: string[];
    local: string[];
    remote: string[];
}

/** isClash reports whether `c` is a clash. */
function isClash(c: Chunk): c is Clash {
    return "base" in c;
}

/**
 * diff3 runs the three-way merge over token arrays `o` (base), `a` and `b`
 * (the sides) and returns the output as chunks. A stretch only one side
 * changed is taken from it; a stretch both changed alike is taken once; any
 * other stretch both changed is a {@link Clash}. When `strict` is false,
 * changes that only touch (one ends where the other starts) merge cleanly;
 * when true they clash too, as two edits to neighbouring words do.
 */
function diff3(
    o: string[],
    a: string[],
    b: string[],
    strict: boolean,
): Chunk[] {
    const lh = hunks(o, a);
    const rh = hunks(o, b);
    const out: Chunk[] = [];
    let bi = 0; // base cursor
    let li = 0; // index into lh
    let ri = 0; // index into rh

    while (li < lh.length || ri < rh.length || bi < o.length) {
        const nextL = li < lh.length ? (lh[li]?.bStart ?? Infinity) : Infinity;
        const nextR = ri < rh.length ? (rh[ri]?.bStart ?? Infinity) : Infinity;
        const nextStart = Math.min(nextL, nextR);

        // Stable stretch before the next change: copy base tokens verbatim.
        if (bi < nextStart) {
            const end = Math.min(nextStart, o.length);
            out.push({ lines: o.slice(bi, end) });
            bi = end;
            continue;
        }

        // A change starts here. Seed the combined range with every hunk that
        // starts exactly at `bi`, then absorb the hunks that overlap it —
        // or, when strict, that touch it.
        const usedL: Hunk[] = [];
        const usedR: Hunk[] = [];
        let rangeEnd = bi;
        const takes = (h: Hunk | undefined, end: number): h is Hunk =>
            h !== undefined &&
            (h.bStart < end || near(o, end, h.bStart, strict));
        while (li + usedL.length < lh.length) {
            const h = lh[li + usedL.length];
            if (h === undefined || h.bStart !== bi) break;
            usedL.push(h);
            rangeEnd = Math.max(rangeEnd, h.bEnd);
        }
        while (ri + usedR.length < rh.length) {
            const h = rh[ri + usedR.length];
            if (h === undefined || h.bStart !== bi) break;
            usedR.push(h);
            rangeEnd = Math.max(rangeEnd, h.bEnd);
        }
        let grew = true;
        while (grew) {
            grew = false;
            for (;;) {
                const h = lh[li + usedL.length];
                if (!takes(h, rangeEnd) || usedR.length === 0) break;
                usedL.push(h);
                rangeEnd = Math.max(rangeEnd, h.bEnd);
                grew = true;
            }
            for (;;) {
                const h = rh[ri + usedR.length];
                if (!takes(h, rangeEnd) || usedL.length === 0) break;
                usedR.push(h);
                rangeEnd = Math.max(rangeEnd, h.bEnd);
                grew = true;
            }
        }

        if (usedR.length === 0) {
            out.push({ lines: sideOf(bi, rangeEnd, usedL, a, o) });
        } else if (usedL.length === 0) {
            out.push({ lines: sideOf(bi, rangeEnd, usedR, b, o) });
        } else {
            const left = sideOf(bi, rangeEnd, usedL, a, o);
            const right = sideOf(bi, rangeEnd, usedR, b, o);
            if (linesEqual(left, right)) {
                out.push({ lines: left });
            } else {
                out.push({
                    base: o.slice(bi, rangeEnd),
                    local: left,
                    remote: right,
                });
            }
        }

        li += usedL.length;
        ri += usedR.length;
        bi = rangeEnd;
    }
    return out;
}

/**
 * near reports whether a change starting at base index `start` is too close to
 * a change ending at `end` to merge apart: only white space lies between them
 * (blank lines between lines, or spaces between words). Lines that touch still
 * merge apart, as git's do; when `strict` (words), touching ones clash too.
 */
function near(
    o: string[],
    end: number,
    start: number,
    strict: boolean,
): boolean {
    if (start === end) return strict;
    for (let k = end; k < start; k++) {
        if ((o[k] ?? "").trim() !== "") return false;
    }
    return true;
}

/** PAIR_MIN is the word likeness two lines need to count as one paragraph. */
export const PAIR_MIN = 0.6;

/** PAIR_CAP bounds the line pairs a clash is scored over; past it, it stays whole. */
const PAIR_CAP = 4000;

/**
 * mergeRegion merges a clash again, line by line, pairing each base line with
 * the most alike line on each side ({@link align}). A Markdown paragraph is one
 * line, so this pairs paragraphs by content: a paragraph the other side
 * renumbered or moved down still meets its edited copy. A base line paired on
 * both sides merges on its own ({@link mergeLine}); the unpaired lines between
 * two such anchors merge as one stretch. A clash with no base, or too large to
 * score, stays whole.
 */
function mergeRegion(c: Clash): Chunk[] {
    const { base: o, local: a, remote: b } = c;
    const size = o.length * Math.max(a.length, b.length);
    if (o.length === 0 || size > PAIR_CAP) return [c];
    const ma = align(o, a);
    const mb = align(o, b);
    const out: Chunk[] = [];
    let gi = 0;
    let ai = 0;
    let bj = 0;
    for (let i = 0; i <= o.length; i++) {
        const pa = i < o.length ? (ma[i] ?? -1) : a.length;
        const pb = i < o.length ? (mb[i] ?? -1) : b.length;
        if (pa < 0 || pb < 0) continue;
        out.push(
            mergeStretch(o.slice(gi, i), a.slice(ai, pa), b.slice(bj, pb)),
        );
        if (i < o.length) {
            out.push(mergeLine(o[i] ?? "", a[pa] ?? "", b[pb] ?? ""));
        }
        gi = i + 1;
        ai = pa + 1;
        bj = pb + 1;
    }
    return out;
}

/** mergeStretch merges unpaired lines: one changed side wins, else they clash. */
function mergeStretch(o: string[], a: string[], b: string[]): Chunk {
    if (linesEqual(a, o) || linesEqual(a, b)) return { lines: b };
    if (linesEqual(b, o)) return { lines: a };
    return { base: o, local: a, remote: b };
}

/**
 * mergeLine merges one paired line: one changed side wins; when both changed
 * it, their word edits merge when they do not touch, else the line clashes.
 */
function mergeLine(o: string, a: string, b: string): Chunk {
    if (a === o || a === b) return { lines: [b] };
    if (b === o) return { lines: [a] };
    const words = diff3(tokenize(o), tokenize(a), tokenize(b), true);
    if (words.some(isClash)) return { base: [o], local: [a], remote: [b] };
    return {
        lines: [words.flatMap((w) => (isClash(w) ? [] : w.lines)).join("")],
    };
}

/** joinClashes folds clashes with no settled line between them into one. */
function joinClashes(chunks: Chunk[]): Chunk[] {
    const out: Chunk[] = [];
    for (const c of chunks) {
        if (!isClash(c) && c.lines.length === 0) continue;
        const last = out[out.length - 1];
        if (last !== undefined && isClash(last) && isClash(c)) {
            last.base.push(...c.base);
            last.local.push(...c.local);
            last.remote.push(...c.remote);
            continue;
        }
        out.push(
            isClash(c)
                ? {
                      base: [...c.base],
                      local: [...c.local],
                      remote: [...c.remote],
                  }
                : c,
        );
    }
    return out;
}

/**
 * align pairs base lines `o` with side lines `s` in order, maximising the
 * summed word likeness of the pairs; a pair needs {@link PAIR_MIN}. It returns,
 * per base line, the index of its side line or -1.
 */
function align(o: string[], s: string[]): number[] {
    const m = o.length;
    const n = s.length;
    const sim: number[][] = o.map((x) => s.map((y) => likeness(x, y)));
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
        new Array<number>(n + 1).fill(0),
    );
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            const row = dp[i] ?? [];
            const next = dp[i + 1] ?? [];
            const k = sim[i]?.[j] ?? 0;
            const pair = k >= PAIR_MIN ? (next[j + 1] ?? 0) + k : -1;
            row[j] = Math.max(next[j] ?? 0, row[j + 1] ?? 0, pair);
        }
    }
    const out = new Array<number>(m).fill(-1);
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        const k = sim[i]?.[j] ?? 0;
        const here = dp[i]?.[j] ?? 0;
        if (k >= PAIR_MIN && here === (dp[i + 1]?.[j + 1] ?? 0) + k) {
            out[i] = j;
            i++;
            j++;
        } else if (here === (dp[i + 1]?.[j] ?? 0)) {
            i++;
        } else {
            j++;
        }
    }
    return out;
}

/**
 * likeness scores how alike two lines are, 0 to 1: twice their common words
 * over their word count. Equal lines (blank ones too) score 1.
 */
export function likeness(x: string, y: string): number {
    if (x === y) return 1;
    const a = words(x);
    const b = words(y);
    if (a.length + b.length === 0) return 0;
    return (2 * lcs(a, b).length) / (a.length + b.length);
}

/** words returns the tokens of `s` that are not white space. */
function words(s: string): string[] {
    return tokenize(s).filter((t) => t.trim() !== "");
}

/**
 * tokenize splits `s` into words, runs of white space, and single other
 * characters; joining the tokens gives `s` back.
 */
export function tokenize(s: string): string[] {
    return s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

/** Hunk is a base range `[bStart, bEnd)` replaced by side range `[sStart, sEnd)`. */
interface Hunk {
    bStart: number;
    bEnd: number;
    sStart: number;
    sEnd: number;
}

/**
 * hunks diffs `base` against `side` and returns the change hunks between them:
 * the maximal runs where they disagree, each pairing a base range with the side
 * range that replaced it. A deletion has an empty side range; an insertion an
 * empty base range. The gaps between hunks are the lines both share verbatim.
 */
function hunks(base: string[], side: string[]): Hunk[] {
    const matched = lcs(base, side);
    const out: Hunk[] = [];
    let bi = 0;
    let si = 0;
    for (const m of matched) {
        if (m.a > bi || m.b > si) {
            out.push({ bStart: bi, bEnd: m.a, sStart: si, sEnd: m.b });
        }
        bi = m.a + 1;
        si = m.b + 1;
    }
    if (bi < base.length || si < side.length) {
        out.push({
            bStart: bi,
            bEnd: base.length,
            sStart: si,
            sEnd: side.length,
        });
    }
    return out;
}

/**
 * sideOf renders one side's view of the base range `[b0, b1)`: for each `hunk`
 * in the range it emits the side's replacement lines, and for the stable gaps
 * between hunks it copies the base lines (which that side kept verbatim). The
 * hunks must be the subset of that side's hunks lying within `[b0, b1)`.
 */
function sideOf(
    b0: number,
    b1: number,
    hs: Hunk[],
    side: string[],
    base: string[],
): string[] {
    const out: string[] = [];
    let b = b0;
    for (const h of hs) {
        for (let k = b; k < h.bStart; k++) {
            out.push(base[k] ?? "");
        }
        for (let k = h.sStart; k < h.sEnd; k++) {
            out.push(side[k] ?? "");
        }
        b = Math.max(b, h.bEnd);
    }
    for (let k = b; k < b1; k++) {
        out.push(base[k] ?? "");
    }
    return out;
}

/**
 * lcs returns a longest common subsequence of `a` and `b` as index pairs, in
 * increasing order of both indices. It is the standard quadratic DP; note-sized
 * inputs keep it cheap.
 */
export function lcs(a: string[], b: string[]): { a: number; b: number }[] {
    const m = a.length;
    const n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
        new Array<number>(n + 1).fill(0),
    );
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            const row = dp[i];
            const next = dp[i + 1];
            if (row === undefined || next === undefined) {
                continue;
            }
            row[j + 1] = row[j + 1] ?? 0; // keep tsc's noUncheckedIndexedAccess happy
            next[j + 1] = next[j + 1] ?? 0;
            row[j] =
                a[i] === b[j]
                    ? (next[j + 1] ?? 0) + 1
                    : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
        }
    }
    const pairs: { a: number; b: number }[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        if (a[i] === b[j]) {
            pairs.push({ a: i, b: j });
            i++;
            j++;
            continue;
        }
        const down = dp[i + 1]?.[j] ?? 0;
        const right = dp[i]?.[j + 1] ?? 0;
        if (down >= right) {
            i++;
        } else {
            j++;
        }
    }
    return pairs;
}

/** splitLines splits into lines, treating the empty string as zero lines. */
function splitLines(text: string): string[] {
    return text === "" ? [] : text.split("\n");
}

/** linesEqual reports whether two line arrays are identical. */
function linesEqual(x: string[], y: string[]): boolean {
    if (x.length !== y.length) {
        return false;
    }
    for (let i = 0; i < x.length; i++) {
        if (x[i] !== y[i]) {
            return false;
        }
    }
    return true;
}
