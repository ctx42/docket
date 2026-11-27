// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// A deterministic check of a requirements document for mechanical defects:
// whitespace, punctuation spacing, stray HTML, requirement id markup, and the
// casing and linking of terms a shared glossary defines. Hits are candidates
// for a reviewer: none is applied, and every rule stays conservative, so
// code, front matter, fences, comment callouts, and headings are skipped.
// Every pattern runs in linear time: no pattern nests unbounded repeats.

import type { Term } from "../glossary/glossary.ts";

/** RULES are every rule, in the order hits on one column sort. */
export const RULES = [
    "double-space",
    "trailing-space",
    "space-before-punct",
    "stray-html",
    "id-format",
    "id-suffix",
    "id-duplicate",
    "term-case",
    "link-first-use",
    "link-repeat",
    "link-glossary-target",
] as const;

/** Rule names one check. */
export type Rule = (typeof RULES)[number];

/** Hit is one candidate defect. */
export interface Hit {
    rule: Rule;
    /** line is 1-based in the whole file, front matter included. */
    line: number;
    /** col is the 1-based column in code points. */
    col: number;
    /** anchor is the line's requirement id, else the last heading, or "". */
    anchor: string;
    /** text is the offending text as the file holds it. */
    text: string;
    /** message says what is wrong and what the fix is. */
    message: string;
}

/** LintInput is a document and the glossary it is checked against. */
export interface LintInput {
    /** path is the document's corpus path; links resolve against it. */
    path: string;
    text: string;
    terms: readonly Term[];
    /** isGlossary reports whether a corpus path is a glossary document. */
    isGlossary(path: string): boolean;
    /** rules limits the run; all rules when absent. */
    rules?: readonly Rule[];
}

/** Kind classifies a line. */
export type Kind =
    | "front"
    | "fence"
    | "comment"
    | "heading"
    | "table"
    | "blank"
    | "text";

/** Line is one scanned line. */
export interface Line {
    /** no is the 1-based line number. */
    no: number;
    raw: string;
    kind: Kind;
    /** prose is raw with code spans and comments blanked. */
    prose: string;
    /** solid is raw with code spans and comments as NUL characters. */
    solid: string;
    anchor: string;
    /** level is a heading's level, 0 for other lines. */
    level: number;
    /** id is the requirement id the line starts with, or "". */
    id: string;
}

/** Link is one inline link of a line. */
export interface Link {
    start: number;
    /** end is exclusive. */
    end: number;
    text: string;
    textStart: number;
    target: string;
}

/** CANON_ID is a requirement id in the standard's markup. */
const CANON_ID = /^\*\*([A-Z][A-Z0-9]*-\d+[a-z]?):\*\* +\S/;
/** LOOSE_ID is a line that starts like a requirement id. */
const LOOSE_ID = /^\**[ \t]*([A-Z][A-Z0-9]*-\d+[a-z]?)[ \t]*\**[ \t]*:\**/;
/** HTML_TAG matches a formatting tag Markdown should express. */
const HTML_TAG =
    /<\/?(?:u|b|i|s|em|strong|span|font|del|ins|mark|sup|sub|small|big|center|div|p|br)\b[^<>]*>/gi;
/**
 * LINK_RE matches a link: its text, where only escaped brackets may stand,
 * its target holding one level of parentheses, and an optional quoted
 * title. A match after an odd run of backslashes is escaped (see escaped).
 */
const LINK_RE =
    /(!?)\[((?:\\.|[^[\]\\])*)\]\((<[^<>]*>|(?:[^()\s]|\([^()]*\))*)(?:[ \t]+"[^"]*")?\)/g;
/** URL_RE matches an autolink or a bare web address. */
const URL_RE = /<[a-z][a-z0-9+.-]*:[^<>\s]*>|\bhttps?:\/\/[^\s<>()]+/gi;
/** BOLD_LABEL is a line holding only bold text. */
const BOLD_LABEL = /^[ \t]*\*\*([^*]+)\*\*[ \t]*$/;
/** WORD is a character that continues a word, joiners included. */
const WORD = /[\p{L}\p{N}_-]/u;
/** QUOTES maps an opening quotation mark to its closing ones. */
const QUOTES: Readonly<Record<string, string>> = {
    '"': '"',
    "'": "'",
    "\u{201c}": "\u{201d}",
    "\u{2018}": "\u{2019}",
    "\u{ab}": "\u{bb}",
    "\u{201e}": "\u{201c}\u{201d}",
};

/**
 * lint returns the hits of every selected rule, sorted by line, column,
 * and rule.
 */
export function lint(input: LintInput): Hit[] {
    const on = new Set<Rule>(input.rules ?? RULES);
    const lines = scanLines(input.text);
    const hits: Hit[] = [];
    const cols = new Map<Line, number[]>();
    const add = (
        rule: Rule,
        ln: Line,
        idx: number,
        text: string,
        message: string,
    ) => {
        if (!on.has(rule)) return;
        let col = cols.get(ln);
        if (col === undefined) {
            col = codePointColumns(ln.raw);
            cols.set(ln, col);
        }
        hits.push({
            rule,
            line: ln.no,
            col: (col[idx] ?? 0) + 1,
            anchor: ln.anchor,
            text,
            message,
        });
    };
    for (const ln of lines) {
        if (ln.kind === "text" || ln.kind === "table") spacing(ln, add);
        if (ln.kind === "text") ids(ln, add);
    }
    duplicates(lines, add);
    terms(input, lines, add);
    const order = (r: Rule) => RULES.indexOf(r);
    return hits.sort(
        (a, b) =>
            a.line - b.line || a.col - b.col || order(a.rule) - order(b.rule),
    );
}

/** codePointColumns maps each UTF-16 index of s to its code-point column. */
function codePointColumns(s: string): number[] {
    const out = new Array<number>(s.length + 1);
    let col = 0;
    for (let i = 0; i < s.length; i++) {
        out[i] = col;
        const c = s.charCodeAt(i);
        if (c < 0xd800 || c > 0xdbff) col++;
    }
    out[s.length] = col;
    return out;
}

/** Add records a hit at index idx of a line. */
type Add = (
    rule: Rule,
    ln: Line,
    idx: number,
    text: string,
    message: string,
) => void;

/**
 * scanLines classifies every line of text and names its anchor: a
 * requirement id on its own line, else the last heading. A plain id line
 * without bold counts only when its prefix runs a series of numbers.
 */
export function scanLines(text: string): Line[] {
    const raws = text
        .replace(/^\u{FEFF}/u, "")
        .split("\n")
        .map((r) => (r.endsWith("\r") ? r.slice(0, -1) : r));
    const out: Line[] = [];
    let front = raws[0] === "---";
    let fence = "";
    let comment = false;
    let html = false;
    raws.forEach((raw, i) => {
        const ln: Line = {
            no: i + 1,
            raw,
            kind: "text",
            prose: "",
            solid: "",
            anchor: "",
            level: 0,
            id: "",
        };
        out.push(ln);
        if (front) {
            ln.kind = "front";
            if (i > 0 && raw === "---") front = false;
            return;
        }
        const inner = raw.replace(/^(?:[ \t]*>)+[ \t]?/, "").trim();
        if (fence !== "") {
            ln.kind = "fence";
            if (closesFence(inner, fence)) fence = "";
            return;
        }
        const mark = /^(`{3,}|~{3,})/.exec(inner);
        if (mark !== null) {
            ln.kind = "fence";
            fence = mark[1] as string;
            return;
        }
        if (/^[ \t]*>/.test(raw)) {
            if (/^[ \t]*>[ \t]*\[!comment\]/i.test(raw)) comment = true;
            if (comment) {
                ln.kind = "comment";
                return;
            }
        } else {
            comment = false;
        }
        let view = raw;
        let shut = 0;
        if (html) {
            const j = raw.indexOf("-->");
            if (j === -1) {
                ln.kind = "comment";
                return;
            }
            shut = j + 3;
            view = " ".repeat(shut) + raw.slice(shut);
            html = false;
        }
        ln.prose = maskCode(view);
        ln.solid = "\x00".repeat(shut) + maskCode(view, "\x00").slice(shut);
        const open = ln.prose.indexOf("<!--");
        if (open !== -1) {
            const rest = ln.prose.length - open;
            ln.prose = ln.prose.slice(0, open) + " ".repeat(rest);
            ln.solid = ln.solid.slice(0, open) + "\x00".repeat(rest);
            html = true;
        }
        const h = /^(#{1,6})[ \t]+(.*)$/.exec(raw);
        if (h !== null || /^#{1,6}$/.test(raw)) {
            ln.kind = "heading";
            ln.level = /^#+/.exec(raw)?.[0].length ?? 0;
            ln.anchor = headingText(h?.[2] ?? "");
        } else if (raw.trim() === "") {
            ln.kind = "blank";
        } else if (raw.trimStart().startsWith("|")) {
            ln.kind = "table";
        }
    });
    markIds(out);
    let heading = "";
    for (const ln of out) {
        if (ln.kind === "heading") heading = ln.anchor;
        else ln.anchor = ln.id !== "" ? ln.id : heading;
    }
    return out;
}

/** closesFence reports whether a trimmed line closes the fence opened by open. */
function closesFence(inner: string, open: string): boolean {
    const ch = open[0] as string;
    let n = 0;
    while (inner[n] === ch) n++;
    return n >= open.length && inner.slice(n).trim() === "";
}

/** headingText is a heading's text without its closing #s. */
function headingText(s: string): string {
    const t = s.trimEnd();
    const m = /(?:^|[ \t])#+$/.exec(t);
    return (m === null ? t : t.slice(0, m.index)).trim();
}

/**
 * markIds sets the id of each text line that starts like a requirement id:
 * always when it starts with bold, else only when its prefix numbers at
 * least two different ids, so a stray "UTF-8:" is no id.
 */
function markIds(lines: readonly Line[]): void {
    const numbers = new Map<string, Set<string>>();
    const found: { ln: Line; id: string }[] = [];
    for (const ln of lines) {
        if (ln.kind !== "text") continue;
        const m = LOOSE_ID.exec(ln.raw);
        if (m === null) continue;
        const id = m[1] as string;
        const at = id.lastIndexOf("-");
        const prefix = id.slice(0, at);
        const set = numbers.get(prefix) ?? new Set<string>();
        set.add(id.slice(at + 1));
        numbers.set(prefix, set);
        found.push({ ln, id });
    }
    for (const { ln, id } of found) {
        const prefix = id.slice(0, id.lastIndexOf("-"));
        if (ln.raw.startsWith("**") || (numbers.get(prefix)?.size ?? 0) > 1)
            ln.id = id;
    }
}

/**
 * maskCode replaces code spans, Obsidian %%comments%%, and HTML comments
 * with fill, keeping every other character at its index; an unclosed
 * marker stays.
 */
export function maskCode(s: string, fill = " "): string {
    const buf = s.split("");
    const blank = (from: number, to: number) => buf.fill(fill, from, to);
    const closer = tickClosers(s);
    // A closer missing after one opener is missing after every later one.
    const unclosed = new Set<string>();
    let i = 0;
    while (i < s.length) {
        if (s[i] === "`") {
            let n = 0;
            while (s[i + n] === "`") n++;
            const j = closer.get(i) ?? -1;
            if (j === -1) {
                i += n;
                continue;
            }
            blank(i, j + n);
            i = j + n;
        } else if (s.startsWith("%%", i) || s.startsWith("<!--", i)) {
            const close = s[i] === "%" ? "%%" : "-->";
            const open = s[i] === "%" ? 2 : 4;
            const j = unclosed.has(close) ? -1 : s.indexOf(close, i + open);
            if (j === -1) {
                unclosed.add(close);
                i += open;
                continue;
            }
            blank(i, j + close.length);
            i = j + close.length;
        } else {
            i++;
        }
    }
    return buf.join("");
}

/**
 * tickClosers maps the start of each backtick run in s to the start of the
 * next run of the same length, its closer, or -1 when none follows.
 */
export function tickClosers(s: string): Map<number, number> {
    const runs: [number, number][] = [];
    for (let p = s.indexOf("`"); p !== -1; ) {
        let q = p;
        while (s[q] === "`") q++;
        runs.push([p, q - p]);
        p = s.indexOf("`", q);
    }
    const out = new Map<number, number>();
    const after = new Map<number, number>();
    for (let r = runs.length - 1; r >= 0; r--) {
        const [p, n] = runs[r] as [number, number];
        out.set(p, after.get(n) ?? -1);
        after.set(n, p);
    }
    return out;
}

/** escaped reports whether an odd run of backslashes ends before s[i]. */
export function escaped(s: string, i: number): boolean {
    let n = 0;
    while (i - n > 0 && s[i - n - 1] === "\\") n++;
    return n % 2 === 1;
}

/**
 * findLinks returns the links of s, images skipped. An escaped opening
 * bracket starts no link; after an escaped "!" the link is no image.
 */
export function findLinks(s: string): Link[] {
    const out: Link[] = [];
    for (const m of s.matchAll(LINK_RE)) {
        const bang = m[1] === "!";
        if (escaped(s, m.index) === !bang) continue;
        const start = bang ? m.index + 1 : m.index;
        let target = m[3] as string;
        if (target.startsWith("<")) target = target.slice(1, -1);
        out.push({
            start,
            end: m.index + m[0].length,
            text: m[2] as string,
            textStart: start + 1,
            target,
        });
    }
    return out;
}

/**
 * resolveLink returns the corpus path and the decoded anchor a link
 * target names from the document at from, or undefined for a URL or a
 * path that leaves the corpus.
 */
export function resolveLink(
    from: string,
    target: string,
): { path: string; anchor: string } | undefined {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return undefined;
    const at = target.indexOf("#");
    const file = decode(at === -1 ? target : target.slice(0, at));
    const anchor = at === -1 ? "" : decode(target.slice(at + 1));
    if (file === "") return { path: from, anchor };
    const parts = file.startsWith("/") ? [] : from.split("/").slice(0, -1);
    for (const seg of file.split("/")) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") {
            if (parts.length === 0) return undefined;
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    return { path: parts.join("/"), anchor };
}

/**
 * termForms returns a term's name and the aliases its heading gives in
 * square brackets, each lowercased and followed by its plural.
 */
export function termForms(t: Term): string[] {
    const aliases = [...t.name.matchAll(/\[([^\]]+)\]/g)].map(
        (m) => m[1] as string,
    );
    const main = t.name.replace(/\[[^\]]*\]/g, " ");
    const out: string[] = [];
    for (const name of [main, ...aliases]) {
        const f = name.trim().replace(/\s+/g, " ").toLowerCase();
        if (f === "" || out.includes(f)) continue;
        out.push(f, plural(f));
    }
    return out;
}

/** plural returns the English plural of a lowercased name. */
function plural(f: string): string {
    if (/[^aeiou]y$/.test(f)) return `${f.slice(0, -1)}ies`;
    if (/(?:s|x|z|ch|sh)$/.test(f)) return `${f}es`;
    return `${f}s`;
}

/**
 * anchorKey reduces a heading or link anchor to its lowercase letters and
 * digits, percent escapes decoded when they are valid.
 */
export function anchorKey(s: string): string {
    return [...decode(s).toLowerCase()]
        .filter((c) => /[\p{L}\p{N}]/u.test(c))
        .join("");
}

/** decode percent-decodes s, returning it unchanged when malformed. */
function decode(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

/** spacing runs the whitespace, punctuation and HTML rules on a line. */
function spacing(ln: Line, add: Add): void {
    // Code becomes a non-space glyph, so it neither hides nor makes a gap.
    const p = ln.solid;
    const table = ln.kind === "table";
    const lead =
        /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?/.exec(p)?.[0].length ??
        0;
    if (!table) {
        for (const m of p.slice(lead).matchAll(/\S( {2,})(?=\S)/g)) {
            const at = lead + m.index + 1;
            add(
                "double-space",
                ln,
                at,
                around(ln.raw, at, at + (m[1] as string).length),
                "Two or more spaces where one belongs: keep one.",
            );
        }
        for (const m of p.matchAll(/(\S) +([.,;:!?])(?=\s|$)/g)) {
            const at = m.index + 1;
            add(
                "space-before-punct",
                ln,
                at,
                around(ln.raw, at, m.index + m[0].length),
                "A space before punctuation: delete it.",
            );
        }
    }
    let trail = ln.raw.length;
    while (trail > 0 && /[ \t]/.test(ln.raw[trail - 1] as string)) trail--;
    if (trail < ln.raw.length) {
        add(
            "trailing-space",
            ln,
            trail,
            around(ln.raw, trail, ln.raw.length),
            "Trailing whitespace: delete it.",
        );
    }
    for (const m of p.matchAll(HTML_TAG)) {
        if (table && /^<br\b/i.test(m[0])) continue;
        add(
            "stray-html",
            ln,
            m.index,
            m[0],
            "An HTML tag in Markdown text, such as leftover markup or a Confluence underline or color: delete it unless the mark is meant.",
        );
    }
}

/** around returns raw from the word before index from to the word after to. */
function around(raw: string, from: number, to: number): string {
    let a = from;
    while (a > 0 && from - a < 200 && !/\s/.test(raw[a - 1] as string)) a--;
    let b = to;
    while (b < raw.length && b - to < 200 && !/\s/.test(raw[b] as string)) b++;
    return raw.slice(a, b);
}

/** ids runs the id markup rule on a text line. */
function ids(ln: Line, add: Add): void {
    if (ln.id === "" || CANON_ID.test(ln.raw)) return;
    add(
        "id-format",
        ln,
        0,
        (LOOSE_ID.exec(ln.raw) as RegExpExecArray)[0],
        `Requirement id markup is off: write "**${ln.id}:** " before the text.`,
    );
}

/**
 * duplicates reports each repeat of a requirement id, and every id with a
 * letter suffix once, at the first.
 */
function duplicates(lines: readonly Line[], add: Add): void {
    const first = new Map<string, number>();
    const suffixed: Line[] = [];
    for (const ln of lines) {
        if (ln.id === "") continue;
        const id = ln.id;
        if (/[a-z]$/.test(id)) suffixed.push(ln);
        const seen = first.get(id);
        if (seen === undefined) {
            first.set(id, ln.no);
            continue;
        }
        add(
            "id-duplicate",
            ln,
            ln.raw.indexOf(id),
            id,
            `Requirement id ${id} is used again; first at line ${seen}.`,
        );
    }
    const s = suffixed[0];
    if (s === undefined) return;
    const list = suffixed.map((x) => `${x.id} (line ${x.no})`).join(", ");
    add(
        "id-suffix",
        s,
        s.raw.indexOf(s.id),
        s.id,
        `A letter after the id number on ${suffixed.length} ${suffixed.length === 1 ? "id" : "ids"}: ${list}. Use plain numbers, unless the document was accepted and these ids were inserted later.`,
    );
}

/** Use is one place a glossary entry is used or linked. */
interface Use {
    entry: number;
    ln: Line;
    idx: number;
    text: string;
    /** linked is whether the use is the text of a link to its entry. */
    linked: boolean;
}

/** terms runs the glossary rules. */
function terms(input: LintInput, lines: readonly Line[], add: Add): void {
    const entries = input.terms;
    const local = localNames(lines);
    const keyOf = new Map<string, number>();
    entries.forEach((t, i) => {
        const k = `${t.path}#${anchorKey(t.term)}`;
        if (!keyOf.has(k)) keyOf.set(k, i);
    });
    const forms = entries
        .flatMap((t, i) => {
            const fs = termForms(t);
            return fs.some((f) => local.has(f))
                ? []
                : fs.map((f) => ({ f, i }));
        })
        .sort((a, b) => b.f.length - a.f.length);
    const uses: Use[] = [];
    const links: Use[] = [];
    // The lines before the first heading are the metadata block.
    const body = lines.findIndex((l) => l.kind === "heading");
    for (const ln of body === -1 ? lines : lines.slice(body)) {
        if (ln.kind !== "text" && ln.kind !== "table") continue;
        const buf = ln.prose.split("");
        const blank = (from: number, to: number) => buf.fill(" ", from, to);
        for (const m of ln.prose.matchAll(LINK_RE))
            if (m[1] === "!" && !escaped(ln.prose, m.index))
                blank(m.index, m.index + m[0].length);
        const found = findLinks(buf.join(""));
        // A web address outside a link target is text no rule may read.
        for (const m of buf.join("").matchAll(URL_RE)) {
            const end = m.index + m[0].length;
            const inTarget = found.some(
                (l) => m.index >= l.textStart + l.text.length && end <= l.end,
            );
            if (!inTarget) blank(m.index, end);
        }
        const owner = new Map<Link, number | undefined>();
        for (const l of found) {
            const textEnd = l.textStart + l.text.length;
            blank(l.start, l.textStart);
            blank(textEnd, l.end);
            const r = resolveLink(input.path, l.target);
            if (r === undefined || !input.isGlossary(r.path)) {
                owner.set(l, undefined);
                continue;
            }
            const entry =
                r.anchor === ""
                    ? undefined
                    : keyOf.get(`${r.path}#${anchorKey(r.anchor)}`);
            owner.set(l, entry);
            if (entry === undefined) {
                add(
                    "link-glossary-target",
                    ln,
                    l.start,
                    ln.raw.slice(l.start, l.end),
                    r.anchor === ""
                        ? "A link to a glossary page, not to an entry: link the entry."
                        : "A glossary link whose anchor matches no entry: fix the anchor.",
                );
                continue;
            }
            links.push({
                entry,
                ln,
                idx: l.start,
                text: ln.raw.slice(l.start, l.end),
                linked: true,
            });
        }
        // A bold label line names a thing; its links still count.
        if (BOLD_LABEL.test(ln.raw)) continue;
        const view = buf.join("");
        const lower = lowerSameLength(view);
        const taken = new Uint8Array(view.length);
        for (const { f, i } of forms) {
            let at = lower.indexOf(f);
            while (at !== -1) {
                const end = at + f.length;
                if (
                    !WORD.test(lower[at - 1] ?? " ") &&
                    !WORD.test(lower[end] ?? " ") &&
                    !taken.subarray(at, end).includes(1)
                ) {
                    taken.fill(1, at, end);
                    const link = found.find(
                        (l) =>
                            at >= l.textStart &&
                            end <= l.textStart + l.text.length,
                    );
                    const linked = link !== undefined && owner.get(link) === i;
                    if (
                        (link === undefined || linked) &&
                        !quoted(view, at, end)
                    )
                        uses.push({
                            entry: i,
                            ln,
                            idx: at,
                            text: ln.raw.slice(at, end),
                            linked,
                        });
                }
                at = lower.indexOf(f, at + 1);
            }
        }
    }
    caseRule(entries, uses, add);
    linkRules(entries, uses, links, add);
}

/** quoted reports whether view[at:end] sits inside quotation marks. */
function quoted(view: string, at: number, end: number): boolean {
    const close = QUOTES[view[at - 1] ?? ""];
    return close?.includes(view[end] ?? "\x00") === true;
}

/**
 * localNames are the lowercased headings and bold label lines under a
 * glossary heading: the terms the document defines itself.
 */
function localNames(lines: readonly Line[]): Set<string> {
    const out = new Set<string>();
    let under = 0;
    const name = (s: string) =>
        s
            .replace(/\s*\([^()]*\)\s*$/, "")
            .trim()
            .toLowerCase();
    for (const ln of lines) {
        if (ln.kind === "heading") {
            if (under > 0 && ln.level <= under) under = 0;
            if (under > 0) out.add(name(ln.anchor));
            else if (/glossary/i.test(ln.anchor)) under = ln.level;
            continue;
        }
        const bold = under > 0 ? BOLD_LABEL.exec(ln.raw) : null;
        if (bold !== null) out.add(name(bold[1] as string));
    }
    return out;
}

/** lowerSameLength lowercases s one UTF-16 unit at a time, keeping indexes. */
function lowerSameLength(s: string): string {
    let out = "";
    for (const c of s) {
        const l = c.toLowerCase();
        out += l.length === c.length ? l : c;
    }
    return out;
}

/**
 * properName reports whether a term's name looks like a proper name: it
 * holds an acronym or a word with a capital after its first letter.
 */
function properName(t: Term): boolean {
    return /(?:^|[^\p{L}])\p{Lu}[\p{Lu}\d]+(?![\p{Ll}])|\p{Ll}\p{Lu}/u.test(
        t.name,
    );
}

/**
 * caseRule reports each defined term capitalized in running text once, at
 * its first such site, naming the lines of all of them.
 */
function caseRule(
    entries: readonly Term[],
    uses: readonly Use[],
    add: Add,
): void {
    const sites = new Map<number, Use[]>();
    for (const u of uses) {
        if (u.text === u.text.toLowerCase()) continue;
        if (u.text === u.text.toUpperCase()) continue;
        if (properName(entries[u.entry] as Term)) continue;
        // A word or two of context settles a sentence start.
        const before = u.ln.prose.slice(Math.max(0, u.idx - 200), u.idx);
        if (sentenceStart(before, u.idx <= 200)) continue;
        const prev = /([\p{L}\p{N}][\p{L}\p{N}'-]*)\s+$/u.exec(before);
        if (
            prev !== null &&
            /^\p{Lu}/u.test(prev[1] as string) &&
            !sentenceStart(before.slice(0, prev.index), u.idx <= 200)
        )
            continue;
        const next = /^\s+([\p{L}\p{N}])/u.exec(
            u.ln.prose.slice(u.idx + u.text.length, u.idx + u.text.length + 50),
        );
        if (next !== null && /\p{Lu}/u.test(next[1] as string)) continue;
        sites.set(u.entry, [...(sites.get(u.entry) ?? []), u]);
    }
    for (const [entry, us] of sites) {
        const first = us[0] as Use;
        const nos = [...new Set(us.map((u) => u.ln.no))];
        add(
            "term-case",
            first.ln,
            first.idx,
            first.text,
            `A glossary term capitalized in running text at ${us.length} ${us.length === 1 ? "site" : "sites"}: ${nos.length === 1 ? "line" : "lines"} ${nos.join(", ")}; defined in ${(entries[entry] as Term).path}. Write it lowercase, unless it is a proper name or names a user-interface component.`,
        );
    }
}

/**
 * sentenceStart reports whether text before a word leaves it starting a
 * sentence; whole says the text runs from the start of the line.
 */
function sentenceStart(before: string, whole: boolean): boolean {
    let t = before;
    if (whole) {
        t = t
            .replace(/^(?:[ \t]*>)*[ \t]*/, "")
            .replace(LOOSE_ID, "")
            .replace(/^[ \t]*(?:[-*+]|\d+[.)>])[ \t]+/, "");
    }
    t = t.replace(/[\s*_[(]+$/, "");
    if (whole && t.trim() === "") return true;
    return /(?:[.!?:|]|<br\s*\/?>|\[![^\]]*\][+-]?|\[[ xX]\])$/i.test(t);
}

/** linkRules reports first uses left unlinked and repeated links. */
function linkRules(
    entries: readonly Term[],
    uses: readonly Use[],
    links: readonly Use[],
    add: Add,
): void {
    const pos = (u: Use) => u.ln.no * 1e7 + u.idx;
    const byEntry = new Map<number, { us: Use[]; ls: Use[] }>();
    const group = (i: number) => {
        let g = byEntry.get(i);
        if (g === undefined) {
            g = { us: [], ls: [] };
            byEntry.set(i, g);
        }
        return g;
    };
    for (const u of uses) if (!u.linked) group(u.entry).us.push(u);
    for (const l of links) group(l.entry).ls.push(l);
    for (const [i, { us, ls }] of byEntry) {
        if (properName(entries[i] as Term)) continue;
        ls.sort((a, b) => pos(a) - pos(b));
        us.sort((a, b) => pos(a) - pos(b));
        const firstLink = ls[0];
        const firstUse = us[0];
        if (
            firstUse !== undefined &&
            (firstLink === undefined || pos(firstUse) < pos(firstLink))
        ) {
            add(
                "link-first-use",
                firstUse.ln,
                firstUse.idx,
                firstUse.text,
                firstLink === undefined
                    ? "The first use of a glossary term is never linked: link it to its glossary entry."
                    : `The first use of a glossary term is not linked; it is first linked at line ${firstLink.ln.no}: move the link here.`,
            );
        }
        for (const l of ls.slice(1)) {
            add(
                "link-repeat",
                l.ln,
                l.idx,
                l.text,
                `The glossary entry is linked again; first at line ${(firstLink as Use).ln.no}: remove this link, keep its text.`,
            );
        }
    }
}
