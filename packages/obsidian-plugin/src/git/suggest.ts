// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The commit message the Git tab suggests for the ticked changes: the
// initiatives they belong to (a path segment naming a folder of the
// project's `initiatives` folder, such as `ab12-wishlist`), what changed in
// each (the draft, its review, decision log, questions), the review
// findings resolved and added, and the other project folders touched.
// Pure but for gatherSuggestion's injected readers, so it carries no
// Obsidian import.

import type { GitChange } from "@docket/core";
import { keyValue } from "../mcp/feature-keys.ts";

/** SuggestFile is one ticked path; a review file may carry both texts. */
export interface SuggestFile {
    path: string;
    /** base is the file's HEAD text, "" when new. */
    base?: string | undefined;
    /** text is the file's text on disk. */
    text?: string | undefined;
}

/** Keys are the project-config.md folders named in a message. */
export interface Keys {
    gaps?: string;
    kb?: string;
    glossary?: string;
}

/** SuggestInput is what a message is built from. */
export interface SuggestInput {
    files: readonly SuggestFile[];
    /** initiatives is the vault path of the initiatives folder, or "". */
    initiatives: string;
    /** names are the folder names inside the initiatives folder. */
    names: readonly string[];
    keys: Keys;
    /** root is the vault path of the repository, "" for the vault's own. */
    root?: string;
}

/** MAX_SUBJECTS is how many initiatives a message names before counting. */
const MAX_SUBJECTS = 3;

/** MAX_RANGES_CHARS is the longest list of finding numbers written out. */
const MAX_RANGES_CHARS = 30;

/** MAX_OTHERS is how many other folders a message names before counting. */
const MAX_OTHERS = 3;

/** KINDS are the parts of an initiative, in message order. */
const KINDS = [
    [".review.md", "review"],
    [".decisions.md", "decision log"],
    [".questions.md", "questions"],
    [".retro.md", "retro"],
] as const;

/** ORDER sorts the kinds of an initiative's parts. */
const ORDER = ["SRD", ...KINDS.map((k) => k[1]), "files"];

/** KEY_LABELS name the project folders a message lists. */
const KEY_LABELS: readonly [keyof Keys, string][] = [
    ["gaps", "gaps"],
    ["kb", "knowledge base"],
    ["glossary", "glossary"],
];

/**
 * suggestMessage returns "<initiatives>: <parts>" for the files, or
 * "Update <folders>" when no initiative changed, or "" for no files.
 */
export function suggestMessage(input: SuggestInput): string {
    const groups = new Map<
        string,
        { kinds: Set<string>; files: SuggestFile[] }
    >();
    const others: string[] = [];
    for (const f of input.files) {
        const folder = initiativeOf(f.path, input.names);
        if (folder === null) {
            const label = otherLabel(f.path, input.keys, input.root ?? "");
            if (!others.includes(label)) others.push(label);
            continue;
        }
        let g = groups.get(folder);
        if (g === undefined) {
            g = { kinds: new Set(), files: [] };
            groups.set(folder, g);
        }
        g.kinds.add(kindOf(f.path, input.initiatives));
        g.files.push(f);
    }
    if (groups.size === 0)
        return others.length === 0
            ? ""
            : `Update ${capList(others, MAX_OTHERS)}`;
    const kinds = new Set<string>();
    for (const g of groups.values()) for (const k of g.kinds) kinds.add(k);
    const one = groups.size === 1 ? [...groups.values()][0] : undefined;
    const parts = ORDER.filter((k) => kinds.has(k)).map((k) =>
        k === "review" && one !== undefined ? reviewPart(one.files) : k,
    );
    const subject = capList(
        [...groups.keys()].map(initiativeLabel),
        MAX_SUBJECTS,
    );
    if (others.length > 0) parts.push(capList(others, MAX_OTHERS));
    return `${subject}: ${parts.join(", ")}`;
}

/** capList joins the first max items and counts the rest. */
function capList(items: readonly string[], max: number): string {
    const more = items.length - max;
    return more > 0
        ? `${items.slice(0, max).join(", ")} and ${more} more`
        : items.join(", ");
}

/** initiativeOf is the first path segment naming an initiative, or null. */
function initiativeOf(path: string, names: readonly string[]): string | null {
    return path.split("/").find((s) => names.includes(s)) ?? null;
}

/** kindOf names what part of an initiative a path is. */
function kindOf(path: string, initiatives: string): string {
    for (const [suffix, kind] of KINDS) if (path.endsWith(suffix)) return kind;
    const inside = initiatives !== "" && path.startsWith(`${initiatives}/`);
    if (inside && path.endsWith(".md") && !path.includes("/_")) return "SRD";
    return "files";
}

/**
 * otherLabel names a path outside every initiative by its project folder,
 * else by its first segment below the repository root. A project folder
 * holding the whole repository, such as a knowledge base's own clone, names
 * nothing.
 */
function otherLabel(path: string, keys: Keys, root: string): string {
    for (const [key, label] of KEY_LABELS) {
        const dir = keys[key];
        if (dir === undefined || dir === "") continue;
        if (root !== "" && (root === dir || root.startsWith(`${dir}/`)))
            continue;
        if (path === dir || path.startsWith(`${dir}/`)) return label;
    }
    const rel =
        root !== "" && path.startsWith(`${root}/`)
            ? path.slice(root.length + 1)
            : path;
    return rel.split("/")[0] as string;
}

/** reviewPart is "review", with the findings its files resolve and add. */
function reviewPart(files: readonly SuggestFile[]): string {
    const resolved: number[] = [];
    const added: number[] = [];
    for (const f of files) {
        if (!f.path.endsWith(".review.md") || f.text === undefined) continue;
        const d = findingDelta(f.base ?? "", f.text);
        resolved.push(...d.resolved);
        added.push(...d.added);
    }
    const bits: string[] = [];
    if (resolved.length > 0) bits.push(`resolve ${shortRanges(resolved)}`);
    if (added.length > 0) bits.push(`add ${shortRanges(added)}`);
    return bits.length === 0 ? "review" : `review (${bits.join("; ")})`;
}

/** shortRanges is numberRanges, or a count when the ranges run long. */
function shortRanges(ns: readonly number[]): string {
    const r = numberRanges(ns);
    const n = new Set(ns).size;
    return r.length <= MAX_RANGES_CHARS
        ? r
        : `${n} ${n === 1 ? "finding" : "findings"}`;
}

/** FINDING matches a review finding's checkbox line. */
const FINDING = /^- \[([ xX])\] #(\d+)\b/gm;

/** findings maps each finding number of a review text to its checked state. */
function findings(text: string): Map<number, boolean> {
    const out = new Map<number, boolean>();
    for (const m of text.matchAll(FINDING)) out.set(Number(m[2]), m[1] !== " ");
    return out;
}

/**
 * findingDelta compares two texts of a review file: the findings checked
 * now but not before (resolved, including ones added already checked), and
 * the open findings that are new.
 */
export function findingDelta(
    base: string,
    text: string,
): { resolved: number[]; added: number[] } {
    const was = findings(base);
    const now = findings(text);
    const resolved: number[] = [];
    const added: number[] = [];
    for (const [n, checked] of now) {
        if (checked && was.get(n) !== true) resolved.push(n);
        else if (!checked && !was.has(n)) added.push(n);
    }
    return {
        resolved: resolved.sort((a, b) => a - b),
        added: added.sort((a, b) => a - b),
    };
}

/** numberRanges writes finding numbers as "#1–#3, #5", sorted. */
export function numberRanges(ns: readonly number[]): string {
    const sorted = [...new Set(ns)].sort((a, b) => a - b);
    const out: string[] = [];
    for (let i = 0; i < sorted.length; ) {
        let j = i;
        while (
            j + 1 < sorted.length &&
            sorted[j + 1] === (sorted[j] as number) + 1
        )
            j++;
        out.push(j === i ? `#${sorted[i]}` : `#${sorted[i]}–#${sorted[j]}`);
        i = j + 1;
    }
    return out.join(", ");
}

/**
 * initiativeLabel turns a ticket folder name such as "ab12-gift-cards" into
 * "AB-12 Gift cards"; any other name stays as it is.
 */
export function initiativeLabel(folder: string): string {
    const m = /^([a-z]+)(\d+)-(.+)$/.exec(folder);
    if (m === null) return folder;
    const name = (m[3] as string).replaceAll("-", " ");
    return `${(m[1] as string).toUpperCase()}-${m[2]} ${name[0]?.toUpperCase()}${name.slice(1)}`;
}

/** BoxState is what the commit message box is drawn from. */
export interface BoxState {
    /** draft is the text the user typed, null when untouched. */
    draft: string | null;
    /** suggested is the last suggestion worked out, "" for none. */
    suggested: string;
    /** pending is true while a newer suggestion is worked out. */
    pending: boolean;
    /** latest is the repository's latest commit message. */
    latest?: string | undefined;
}

/**
 * messageBox returns the text the message box shows: the typed text, else
 * the suggestion, else the latest message. The text is stale while it is a
 * suggestion made for other ticked changes; a stale text must not commit.
 */
export function messageBox(s: BoxState): { text: string; stale: boolean } {
    if (s.draft !== null) return { text: s.draft, stale: false };
    const text = (s.suggested !== "" ? s.suggested : s.latest) ?? "";
    return { text, stale: s.pending };
}

/** SUGGEST_MS is how long a suggestion may take before it counts as none. */
export const SUGGEST_MS = 3000;

/**
 * withDeadline resolves p's value, or fallback when p fails or ms pass
 * first.
 */
export function withDeadline<T>(
    p: Promise<T>,
    ms: number,
    fallback: T,
): Promise<T> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        p.then(
            (v) => {
                clearTimeout(timer);
                resolve(v);
            },
            () => {
                clearTimeout(timer);
                resolve(fallback);
            },
        );
    });
}

/** SuggestDeps are the readers gatherSuggestion needs. */
export interface SuggestDeps {
    /** changes are the ticked changes, vault-relative. */
    changes: readonly GitChange[];
    /** readConfig returns project-config.md's text, undefined when absent. */
    readConfig(): Promise<string | undefined>;
    /** listFolders returns the names of the folders inside a vault folder. */
    listFolders(path: string): readonly string[];
    baseText(path: string): Promise<string | undefined>;
    readText(path: string): Promise<string | undefined>;
    /** root is the vault path of the repository, "" for the vault's own. */
    root?: string;
}

/**
 * gatherSuggestion reads the project layout and the texts of the changed
 * review files, then returns {@link suggestMessage}'s message.
 */
export async function gatherSuggestion(deps: SuggestDeps): Promise<string> {
    const config = (await deps.readConfig()) ?? "";
    const key = (k: string) => {
        const v = keyValue(config, k);
        return typeof v === "string" ? v.replace(/\/+$/, "") : "";
    };
    const initiatives = key("initiatives");
    // Asset and hidden folders, such as _assets, hold no initiative.
    const names = (
        initiatives === "" ? [] : deps.listFolders(initiatives)
    ).filter((n) => !n.startsWith("_") && !n.startsWith("."));
    const files: SuggestFile[] = [];
    for (const c of deps.changes) {
        const f: SuggestFile = { path: c.path };
        if (c.path.endsWith(".review.md") && c.kind !== "D") {
            // A renamed file's old text lives at its old path.
            const old = c.kind === "R" && c.from !== "" ? c.from : c.path;
            f.base = (await deps.baseText(old)) ?? "";
            f.text = await deps.readText(c.path);
        }
        files.push(f);
    }
    return suggestMessage({
        files,
        initiatives,
        names,
        keys: { gaps: key("gaps"), kb: key("kb"), glossary: key("glossary") },
        root: deps.root ?? "",
    });
}
