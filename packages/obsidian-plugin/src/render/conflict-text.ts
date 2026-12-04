// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The text of a conflict card row: inline Markdown shown as styled text and
// marked word by word against the base. Pure, so tests run without a DOM.

import { diffWords } from "@docket/core";

/**
 * Run is a stretch of a row's text with one look: how it differs from the
 * base and its inline style ("" plain, "b" bold, "i" italic, "c" code, "l"
 * link).
 */
export interface Run {
    kind: "same" | "del" | "add";
    text: string;
    style: string;
}

/** Shown is the visible text of inline Markdown with each character's style. */
interface Shown {
    text: string;
    styles: string[];
}

/** INLINE matches the inline Markdown a row shows styled, one form per group. */
const INLINE =
    /\*\*(.+?)\*\*|__(.+?)__|\*([^*\s](?:[^*]*?[^*\s])?)\*|`([^`]+)`|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)]*)\)/gu;

/**
 * rowRuns returns the runs of one row: `side` with its inline Markdown
 * styled, and, when `base` is given, its words marked against the base.
 * Text whose words stay but whose style changes (a phrase made a link) counts
 * as added.
 */
export function rowRuns(base: string | null, side: string): Run[] {
    const s = shown(side);
    const out: Run[] = [];
    if (base === null) {
        for (let i = 0; i < s.text.length; i++) {
            push(out, "same", s.text[i] ?? "", s.styles[i] ?? "");
        }
        return out;
    }
    const b = shown(base);
    let bi = 0;
    let si = 0;
    for (const p of diffWords(b.text, s.text)) {
        for (const ch of p.text) {
            if (p.kind === "del") {
                push(out, "del", ch, b.styles[bi] ?? "");
                bi += ch.length;
                continue;
            }
            const style = s.styles[si] ?? "";
            if (p.kind === "add") {
                push(out, "add", ch, style);
            } else {
                const was = b.styles[bi] ?? "";
                push(out, was === style ? "same" : "add", ch, style);
                bi += ch.length;
            }
            si += ch.length;
        }
    }
    return out;
}

/** shown reads inline Markdown into its visible text and styles. */
function shown(md: string): Shown {
    let text = "";
    const styles: string[] = [];
    const add = (t: string, style: string): void => {
        text += t;
        for (let i = 0; i < t.length; i++) styles.push(style);
    };
    let at = 0;
    for (const m of md.matchAll(INLINE)) {
        add(md.slice(at, m.index), "");
        const [, b1, b2, it, code, wiki, alias, link] = m;
        if (b1 !== undefined || b2 !== undefined) add(b1 ?? b2 ?? "", "b");
        else if (it !== undefined) add(it, "i");
        else if (code !== undefined) add(code, "c");
        else if (wiki !== undefined) add(alias ?? wiki, "l");
        else add(link ?? "", "l");
        at = m.index + m[0].length;
    }
    add(md.slice(at), "");
    return { text, styles };
}

/** push appends one character to the runs, joining it to a run of one look. */
function push(out: Run[], kind: Run["kind"], ch: string, style: string): void {
    const last = out[out.length - 1];
    if (last !== undefined && last.kind === kind && last.style === style) {
        last.text += ch;
    } else {
        out.push({ kind, text: ch, style });
    }
}
