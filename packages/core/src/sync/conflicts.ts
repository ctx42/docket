// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Reading and resolving the conflict blocks a pull writes into a note (see
// merge.ts), for an editor that shows each block as a card: the block's
// sides, how each side differs from the base word by word, and the text that
// replaces the block when the user picks a side.

import { lcs, mergeThreeWay, tokenize } from "./merge.ts";

/** Conflict is one conflict block of a note. */
export interface Conflict {
    /** Offset of the block's first character (the `<<<<<<<` line). */
    from: number;
    /** Offset just past the block's last character (end of the `>>>>>>>` line). */
    to: number;
    /** The local side: the user's text. */
    local: string;
    /** The base: the text both sides started from; null in a block without one. */
    base: string | null;
    /** The remote side: Confluence's text. */
    remote: string;
    localLabel: string;
    baseLabel: string | null;
    remoteLabel: string;
}

/**
 * parseConflicts returns the conflict blocks of `text` in order. A block runs from a
 * `<<<<<<< ` line to the next `>>>>>>> ` line, split by a `=======` line, with an
 * optional `||||||| ` base section before it. A block that never closes is skipped.
 */
export function parseConflicts(text: string): Conflict[] {
    const out: Conflict[] = [];
    const lines = text.split("\n");
    let at = 0;
    let open: {
        from: number;
        label: string;
        part: "local" | "base" | "remote";
        local: string[];
        base: string[] | null;
        baseLabel: string | null;
        remote: string[];
    } | null = null;
    for (const line of lines) {
        const start = at;
        at += line.length + 1;
        if (line.startsWith("<<<<<<< ") || line === "<<<<<<<") {
            open = {
                from: start,
                label: line.slice(8),
                part: "local",
                local: [],
                base: null,
                baseLabel: null,
                remote: [],
            };
            continue;
        }
        if (open === null) continue;
        if (open.part === "local" && line.startsWith("|||||||")) {
            open.part = "base";
            open.base = [];
            open.baseLabel = line.slice(8);
        } else if (open.part !== "remote" && line === "=======") {
            open.part = "remote";
        } else if (open.part === "remote" && line.startsWith(">>>>>>>")) {
            out.push({
                from: open.from,
                to: start + line.length,
                local: open.local.join("\n"),
                base: open.base === null ? null : open.base.join("\n"),
                remote: open.remote.join("\n"),
                localLabel: open.label,
                baseLabel: open.baseLabel,
                remoteLabel: line.slice(8),
            });
            open = null;
        } else {
            (open.part === "base" ? (open.base ?? []) : open[open.part]).push(
                line,
            );
        }
    }
    return out;
}

/** Pick is the side a user resolves a conflict with. */
export type Pick = "local" | "remote" | "both";

/** Replacement is an edit of a note: replace `[from, to)` with `insert`. */
export interface Replacement {
    from: number;
    to: number;
    insert: string;
}

/**
 * resolveConflict returns the edit of `text` that resolves conflict `c` with `pick`:
 * the block is replaced by the chosen side, and an empty side removes the
 * block's line too. "both" merges the two sides' word edits against the base;
 * it returns null when the block has no base or the edits touch.
 */
export function resolveConflict(
    text: string,
    c: Conflict,
    pick: Pick,
): Replacement | null {
    let insert: string;
    if (pick === "both") {
        if (c.base === null) return null;
        const r = mergeThreeWay(c.base, c.local, c.remote, {
            local: "",
            remote: "",
            base: "",
        });
        if (r.conflict) return null;
        insert = r.text;
    } else {
        insert = pick === "local" ? c.local : c.remote;
    }
    const to = insert === "" && text[c.to] === "\n" ? c.to + 1 : c.to;
    return { from: c.from, to, insert };
}

/** WordPart is a run of a word diff: kept, removed, or added text. */
export interface WordPart {
    kind: "same" | "del" | "add";
    text: string;
}

/**
 * diffWords diffs `after` against `before` word by word and returns the runs in
 * order; in a changed run the removed text comes before the added. Matching
 * runs from the end, so an added link such as `[x](a.md)` stays one run.
 */
export function diffWords(before: string, after: string): WordPart[] {
    const a = tokenize(before).reverse();
    const b = tokenize(after).reverse();
    const pairs = lcs(a, b).map((p) => ({
        a: a.length - 1 - p.a,
        b: b.length - 1 - p.b,
    }));
    pairs.reverse();
    a.reverse();
    b.reverse();
    const out: WordPart[] = [];
    const push = (kind: WordPart["kind"], text: string) => {
        if (text === "") return;
        const last = out[out.length - 1];
        if (last !== undefined && last.kind === kind) {
            last.text += text;
        } else {
            out.push({ kind, text });
        }
    };
    let i = 0;
    let j = 0;
    for (const p of [...pairs, { a: a.length, b: b.length }]) {
        push("del", a.slice(i, p.a).join(""));
        push("add", b.slice(j, p.b).join(""));
        push("same", a[p.a] ?? "");
        i = p.a + 1;
        j = p.b + 1;
    }
    return out;
}

/** RemoteEdit is one Confluence version that changed a conflict block. */
export interface RemoteEdit {
    /** The version number. */
    version: number;
    /** The display name of the version's author. */
    author: string;
    /** The day the version was saved, `YYYY-MM-DD`, or "" when unknown. */
    date: string;
}

/**
 * remoteLabel makes the label of a conflict's remote side: the current
 * version, then each version that changed the block, its author, and its
 * day, as in `remote (Confluence v44 · v43 Jan Kowalski 2026-12-02)`. Characters
 * the label uses as separators are dropped from author names.
 */
export function remoteLabel(version: number, edits: RemoteEdit[]): string {
    const parts = edits.map((e) =>
        [
            `v${e.version}`,
            e.author
                .replace(/[()·\n]/g, " ")
                .replace(/\s+/g, " ")
                .trim(),
            e.date,
        ]
            .filter((p) => p !== "")
            .join(" "),
    );
    return `remote (${[`Confluence v${version}`, ...parts].join(" · ")})`;
}

/**
 * parseRemoteLabel reads back a label {@link remoteLabel} wrote: the current
 * version (null for a label it did not write) and the edits it names.
 */
export function parseRemoteLabel(label: string): {
    version: number | null;
    edits: RemoteEdit[];
} {
    const m = /\(Confluence v(\d+)((?: · [^·)]+)*)\)/.exec(label);
    if (m === null) return { version: null, edits: [] };
    const edits: RemoteEdit[] = [];
    for (const part of (m[2] ?? "").split(" · ").slice(1)) {
        const e = /^v(\d+) (.+?)(?: (\d{4}-\d{2}-\d{2}))?$/.exec(part);
        if (e === null) continue;
        edits.push({
            version: Number(e[1]),
            author: e[2] ?? "",
            date: e[3] ?? "",
        });
    }
    return { version: Number(m[1]), edits };
}
