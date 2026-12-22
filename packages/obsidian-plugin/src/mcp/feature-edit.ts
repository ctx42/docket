// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Editing the doc server's feature keys from the settings tab: the text a
// field shows, the note with one key set or removed, whether the server would
// accept the value, and what Detect proposes. The checks run the server's own
// config loader, so the tab refuses what would stop the server. No Obsidian
// imports, so it is unit-tested.

import { posix } from "node:path";

import { type DocFs, loadConfig, relPath } from "@docket/docserver";
import { checkGapDir, slashPath } from "@docket/docserver-node";

import { DEFAULT_CONFIG_PATH } from "./config.ts";
import {
    detectKeys,
    type FeatureKey,
    keyValue,
    removeKeyLines,
    setKeyLines,
} from "./feature-keys.ts";

/** FEATURE_KEYS lists the feature keys in the order the settings show them. */
export const FEATURE_KEYS: readonly FeatureKey[] = [
    "initiatives",
    "glossary",
    "gaps",
    "precedence",
];

/** FeatureValue is a key's value; undefined leaves the key out of the note. */
export type FeatureValue = string | string[] | undefined;

/** Change is one key Detect would set, both values as a field shows them. */
export interface Change {
    key: FeatureKey;
    from: string;
    to: string;
}

/** Proposal is what Detect found: the changes, and the keys it left alone. */
export interface Proposal {
    changes: Change[];
    skipped: { key: FeatureKey; reason: string }[];
}

/** parseField returns the value a field's text sets for key. */
export function parseField(key: FeatureKey, raw: string): FeatureValue {
    if (key !== "precedence") return raw.trim() || undefined;
    const items = raw
        .split(",")
        .map((v) => v.trim())
        .filter((v) => v !== "");
    return items.length === 0 ? undefined : items;
}

/** fieldText is the text a field shows for value, "" when it is not set. */
export function fieldText(value: FeatureValue): string {
    return Array.isArray(value) ? value.join(", ") : (value ?? "");
}

/**
 * editKey returns the config note text with key set to value, or without the
 * key when value is undefined; text itself when the note already says so.
 */
export function editKey(
    text: string,
    key: FeatureKey,
    value: FeatureValue,
): string {
    if (value === undefined) return removeKeyLines(text, key);
    return sameValue(keyValue(text, key), value)
        ? text
        : setKeyLines(text, key, value);
}

/**
 * checkFeature reports why the server would refuse the note text once key is
 * set to value (vault at disk path base), or undefined when it would not. A
 * fault another feature key already has is left out: it is not this edit's.
 */
export async function checkFeature(
    fs: DocFs,
    base: string,
    text: string,
    key: FeatureKey,
    value: FeatureValue,
): Promise<string | undefined> {
    if (value === undefined) return undefined;
    const root = slashPath(base);
    const load = (note: string) => loadNote(fs, root, note);
    try {
        const next = editKey(text, key, value);
        if (!sameValue(keyValue(next, key), value)) {
            return `"${fieldText(value)}" cannot be written to the note`;
        }
        const entries = typeof value === "string" ? [value] : value;
        for (const entry of entries) {
            relPath(key, entry);
            if ((await isFolder(fs, root, entry)) === undefined)
                return `"${entry}" does not exist in the vault`;
        }
        const cfg = await load(only(next, key));
        await checkGapDir(fs, cfg.gaps);
        if (key === "initiatives") {
            const dir = fieldText(value);
            if (!(await isFolder(fs, root, dir)))
                return `"${dir}" is not a folder`;
            if (cfg.initiatives === "")
                return `"${dir}" is not inside any source`;
        }
        // The server checks these two against each other.
        const other =
            key === "initiatives"
                ? "precedence"
                : key === "precedence"
                  ? "initiatives"
                  : undefined;
        if (other !== undefined && (await loads(load, only(next, other))))
            await load(only(next, key, other));
        return undefined;
    } catch (err) {
        return (err as Error).message
            .replace(/^(?:parse|validate) config: /, "")
            .replaceAll(`${root}/`, "");
    }
}

/**
 * propose returns what Detect would change in the config note text, from the
 * vault's Markdown files (vault-relative paths). A gap folder already set
 * stays, as its proposal is only the usual name. A value the server would
 * refuse is skipped with the reason.
 */
export async function propose(
    fs: DocFs,
    base: string,
    text: string,
    files: readonly string[],
): Promise<Proposal> {
    const raw = keyValue(text, "sources") ?? [];
    const found = detectKeys(files, typeof raw === "string" ? [raw] : raw);
    const out: Proposal = { changes: [], skipped: [] };
    const values: [FeatureKey, string | string[]][] = [];
    for (const key of FEATURE_KEYS) {
        const hit = found[key];
        const from = fieldText(keyValue(text, key));
        if (key === "gaps" && from !== "") continue;
        if (!("value" in hit)) {
            const reason =
                hit.candidates.length === 0
                    ? "nothing found"
                    : `more than one match: ${hit.candidates.join(", ")}`;
            out.skipped.push({ key, reason });
            continue;
        }
        const to = fieldText(hit.value);
        if (to !== "" && to !== from) values.push([key, hit.value]);
    }
    // Checked with every found value in place, as Apply writes them together.
    const next = values.reduce((t, [key, v]) => editKey(t, key, v), text);
    for (const [key, value] of values) {
        const reason = await checkFeature(fs, base, next, key, value);
        if (reason !== undefined) out.skipped.push({ key, reason });
        else
            out.changes.push({
                key,
                from: fieldText(keyValue(text, key)),
                to: fieldText(value),
            });
    }
    return out;
}

/** sameValue reports whether two values are the same path or list. */
function sameValue(a: FeatureValue, b: FeatureValue): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** only drops every feature key but keep from the note text. */
function only(text: string, ...keep: FeatureKey[]): string {
    return FEATURE_KEYS.filter((k) => !keep.includes(k)).reduce(
        removeKeyLines,
        text,
    );
}

/** loadNote loads text as if it were the config note of the vault at root. */
function loadNote(fs: DocFs, root: string, text: string) {
    const view = Object.create(fs) as DocFs;
    view.readText = () => Promise.resolve(text);
    return loadConfig(view, posix.join(root, DEFAULT_CONFIG_PATH));
}

/** loads reports whether load accepts the note text. */
async function loads(
    load: (text: string) => Promise<unknown>,
    text: string,
): Promise<boolean> {
    try {
        await load(text);
        return true;
    } catch {
        return false;
    }
}

/** isFolder reports whether path is a folder; undefined when it is missing. */
async function isFolder(
    fs: DocFs,
    root: string,
    path: string,
): Promise<boolean | undefined> {
    try {
        return (await fs.stat(posix.join(root, path))).isDir;
    } catch {
        return undefined;
    }
}
