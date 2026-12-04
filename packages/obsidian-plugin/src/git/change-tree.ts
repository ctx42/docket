// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The Git tab's change list as a folder tree: each change filed under its
// folder within the repository, the way the file explorer shows the vault and
// the Last run list shows a run. No obsidian dependency, so it unit-tests
// directly; git-tab.ts draws it.

import type { GitChange } from "@docket/core";
import { byName } from "../ui/run-tree.ts";

/** ChangeFile is one changed file in the tree. */
export interface ChangeFile {
    change: GitChange;
    /** The file name shown in the tree. */
    name: string;
}

/** ChangeFolder is one folder of the tree; chains of single folders are merged. */
export interface ChangeFolder {
    /** The folder's path within the repository; "" for the root. */
    path: string;
    /** The name shown in the tree: one folder, or a merged chain `a/b`. */
    name: string;
    folders: ChangeFolder[];
    /** The changed files, drawn after the sub-folders. */
    files: ChangeFile[];
    /** The number of changes in the folder and all folders under it. */
    total: number;
    /** Always false: a change list holds no problems; RunFolds reads it. */
    problem: boolean;
}

/** TickState is how many changes under a folder are ticked for the commit. */
export type TickState = "all" | "some" | "none";

/** Node is a folder while the tree is built, before chains are merged. */
interface Node {
    folders: Map<string, Node>;
    files: ChangeFile[];
}

/** finish turns a built node into a {@link ChangeFolder}, merging single-folder chains. */
function finish(node: Node, path: string, name: string): ChangeFolder {
    let n = node;
    let p = path;
    let label = name;
    while (p !== "" && n.files.length === 0 && n.folders.size === 1) {
        const first = [...n.folders][0];
        if (first === undefined) break;
        const [child, next] = first;
        n = next;
        p = `${p}/${child}`;
        label = `${label}/${child}`;
    }
    const folders = [...n.folders]
        .map(([k, v]) => finish(v, p === "" ? k : `${p}/${k}`, k))
        .sort((a, b) => byName(a.name, b.name));
    const files = [...n.files].sort((a, b) => byName(a.name, b.name));
    return {
        path: p,
        name: label,
        folders,
        files,
        total: files.length + folders.reduce((s, f) => s + f.total, 0),
        problem: false,
    };
}

/**
 * changeTree files changes under their folders. `rel` makes a change's
 * vault path relative to the repository root, so the tree starts there.
 */
export function changeTree(
    changes: readonly GitChange[],
    rel: (path: string) => string,
): ChangeFolder {
    const root: Node = { folders: new Map(), files: [] };
    for (const c of changes) {
        const parts = rel(c.path).split("/");
        const name = parts.pop() ?? c.path;
        let n = root;
        for (const dir of parts) {
            let next = n.folders.get(dir);
            if (next === undefined) {
                next = { folders: new Map(), files: [] };
                n.folders.set(dir, next);
            }
            n = next;
        }
        n.files.push({ change: c, name });
    }
    return finish(root, "", "");
}

/** changePaths lists the vault path of every change in `f` and under it. */
export function changePaths(f: ChangeFolder): string[] {
    return [
        ...f.files.map((x) => x.change.path),
        ...f.folders.flatMap(changePaths),
    ];
}

/** tickState reports how many changes under `f` are ticked, given the unticked paths. */
export function tickState(
    f: ChangeFolder,
    unchecked: ReadonlySet<string>,
): TickState {
    const paths = changePaths(f);
    const off = paths.filter((p) => unchecked.has(p)).length;
    if (off === 0) return "all";
    return off === paths.length ? "none" : "some";
}
