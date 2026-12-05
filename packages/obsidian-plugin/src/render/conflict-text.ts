// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The text of a conflict card row: inline Markdown shown as styled text and
// marked word by word against the base. Pure, so tests run without a DOM.

import { diffWords, parseRemoteLabel } from "@docket/core";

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
    /\*\*(.+?)\*\*|__(.+?)__|\*([^*\s](?:[^*]*?[^*\s])?)\*|`([^`]+)`|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/gu;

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

/** Sentence is one sentence of a row; `changed` asks for a tint. */
export interface Sentence {
    runs: Run[];
    changed: boolean;
}

/** SideRows holds the sentences of the Yours and Confluence rows. */
export interface SideRows {
    yours: Sentence[];
    remote: Sentence[];
}

/**
 * sideRows returns the Yours and Confluence rows of a card as sentences.
 * Words are marked against `base`; without one, each side is marked against
 * the other and nothing is struck. A changed sentence is flagged for a tint.
 * A sentence that is more than half new, or, without a base, every changed
 * sentence of two sides that share less than half their text, keeps the tint
 * but loses its word marks.
 */
export function sideRows(
    base: string | null,
    local: string,
    remote: string,
): SideRows {
    if (base !== null) {
        return {
            yours: sentences(rowRuns(base, local), false),
            remote: sentences(rowRuns(base, remote), false),
        };
    }
    const yours = own(rowRuns(remote, local));
    const theirs = own(rowRuns(local, remote));
    const far = share(yours, "same") < 0.5 || share(theirs, "same") < 0.5;
    return { yours: sentences(yours, far), remote: sentences(theirs, far) };
}

// UX: never mark the words of a sentence that is mostly new; the marks then
// cover nearly every word and hide nothing but the few that stayed. Tint it.

/**
 * sentences splits runs into sentences. A sentence ends after `.`, `!`, or
 * `?` and the space after it, or at a line break; removed text belongs to the
 * sentence it stands in. With `plain`, or when a sentence is more than half
 * new, a changed sentence drops its word marks.
 */
function sentences(runs: Run[], plain: boolean): Sentence[] {
    const out: Run[][] = [];
    let cur: Run[] = [];
    let end = true;
    let prev = "";
    for (const r of runs) {
        for (const ch of r.text) {
            const space = /\s/u.test(ch);
            if (end && !space) {
                if (cur.length > 0) out.push(cur);
                cur = [];
                end = false;
            }
            if (
                r.kind !== "del" &&
                space &&
                (ch === "\n" || /[.!?]/u.test(prev))
            ) {
                end = true;
            }
            if (r.kind !== "del") prev = ch;
            push(cur, r.kind, ch, r.style);
        }
    }
    if (cur.length > 0) out.push(cur);
    return out.map((s) => {
        const changed = s.some((r) => r.kind !== "same");
        if (!changed || (!plain && share(s, "add") <= 0.5)) {
            return { runs: s, changed };
        }
        const flat: Run[] = [];
        for (const r of own(s)) {
            for (const ch of r.text) push(flat, "same", ch, r.style);
        }
        return { runs: flat, changed };
    });
}

/** own drops the removed runs, leaving the text the side holds. */
function own(runs: Run[]): Run[] {
    return runs.filter((r) => r.kind !== "del");
}

/** share returns how much of the side's own text is of `kind`, 0 to 1. */
function share(runs: Run[], kind: Run["kind"]): number {
    let all = 0;
    let of = 0;
    for (const r of own(runs)) {
        all += r.text.length;
        if (r.kind === kind) of += r.text.length;
    }
    return all === 0 ? 0 : of / all;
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

/** RemoteNote is what the Confluence row shows beside its text. */
export interface RemoteNote {
    /** The row name, such as "Confluence v44". */
    who: string;
    /** Who changed the block: authors and versions; "" when unknown. */
    note: string;
    /** Every edit on its own line, for the tooltip; "" when unknown. */
    title: string;
}

/**
 * remoteNote reads the Confluence row's name and note from the remote marker
 * label: one edit shows its author, version, and day; several show each
 * author once and the span of versions, with each edit in the tooltip.
 */
export function remoteNote(label: string): RemoteNote {
    const { version, edits } = parseRemoteLabel(label);
    const who = version === null ? "Confluence" : `Confluence v${version}`;
    const title = edits
        .map((e) =>
            [`v${e.version}`, e.author, e.date].filter(Boolean).join(" "),
        )
        .join("\n");
    const first = edits[0];
    const last = edits[edits.length - 1];
    if (first === undefined || last === undefined) {
        return { who, note: "", title: "" };
    }
    if (edits.length === 1) {
        const note = [first.author, `v${first.version}`, first.date]
            .filter(Boolean)
            .join(" · ");
        return { who, note, title };
    }
    const names = [...new Set(edits.map((e) => e.author))].join(", ");
    return {
        who,
        note: `${names} · v${first.version}–v${last.version}`,
        title,
    };
}

/**
 * compareURL returns the link to Confluence's own compare of the base and
 * remote versions of the note's page, or null when the note's frontmatter
 * names no page id or site, or the conflict has no base version.
 */
export function compareURL(
    text: string,
    baseLabel: string | null,
    remoteLabel: string,
): string | null {
    const from = /\(v(\d+)\)/.exec(baseLabel ?? "")?.[1];
    const to = parseRemoteLabel(remoteLabel).version;
    const fm = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
    const id = field(fm, "docket_page_id");
    const site = field(fm, "docket_domain");
    if (from === undefined || to === null || id === "" || site === "") {
        return null;
    }
    return (
        `https://${site}/wiki/pages/diffpagesbyversion.action` +
        `?pageId=${encodeURIComponent(id)}&selectedPageVersions=${from}` +
        `&selectedPageVersions=${to}`
    );
}

/** field returns the plain value of frontmatter key `key`, quotes dropped. */
function field(fm: string, key: string): string {
    const m = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(fm);
    return (m?.[1] ?? "").trim().replace(/^"(.*)"$/, "$1");
}
