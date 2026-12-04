// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import type { GitChange } from "@docket/core";
import { describe, expect, it } from "vitest";
import {
    type ChangeFolder,
    changePaths,
    changeTree,
    tickState,
} from "../../src/git/change-tree.ts";
import { RunFolds } from "../../src/ui/run-tree.ts";

/** change builds a modified, unstaged change at path. */
function change(path: string, kind: GitChange["kind"] = "M"): GitChange {
    return { path, from: "", kind, staged: false, untracking: false };
}

/** inSync makes a path relative to the sync folder "sync". */
function inSync(path: string): string {
    return path.slice("sync/".length);
}

/** shape is a folder as nested names: files by name, folders by name. */
function shape(f: ChangeFolder): unknown {
    return {
        name: f.name,
        total: f.total,
        folders: f.folders.map(shape),
        files: f.files.map((x) => x.name),
    };
}

describe("changeTree", () => {
    it("files changes under their folders, folders before files", () => {
        const changes = [
            change("sync/doc/user_docs/manual/alarms/b.md"),
            change("sync/doc/user_docs/manual/alarms/a.md"),
            change("sync/doc/user_docs/manual/data.md"),
            change("sync/_docket-media/x.png", "A"),
            change("sync/top.md"),
        ];

        const have = changeTree(changes, inSync);

        expect(shape(have)).toEqual({
            name: "",
            total: 5,
            folders: [
                {
                    name: "_docket-media",
                    total: 1,
                    folders: [],
                    files: ["x.png"],
                },
                {
                    name: "doc/user_docs/manual",
                    total: 3,
                    folders: [
                        {
                            name: "alarms",
                            total: 2,
                            folders: [],
                            files: ["a.md", "b.md"],
                        },
                    ],
                    files: ["data.md"],
                },
            ],
            files: ["top.md"],
        });
    });

    it("keeps each folder's repository path", () => {
        const changes = [change("sync/a/b/c/x.md"), change("sync/a/b/y.md")];

        const have = changeTree(changes, inSync);

        const ab = have.folders[0];
        expect(ab?.path).toBe("a/b");
        expect(ab?.folders[0]?.path).toBe("a/b/c");
    });

    it("orders names the way the file explorer does, numbers by value", () => {
        const changes = [
            change("sync/d10/a.md"),
            change("sync/d2/a.md"),
            change("sync/f10.md"),
            change("sync/f2.md"),
        ];

        const have = changeTree(changes, inSync);

        expect(have.folders.map((f) => f.name)).toEqual(["d2", "d10"]);
        expect(have.files.map((f) => f.name)).toEqual(["f2.md", "f10.md"]);
    });

    it("files a rename under its new path", () => {
        const moved = {
            ...change("sync/new/a.md", "R"),
            from: "sync/old/a.md",
        };

        const have = changeTree([moved], inSync);

        expect(have.folders.map((f) => f.name)).toEqual(["new"]);
        expect(have.folders[0]?.files[0]?.change).toBe(moved);
    });

    it("works with the RunFolds open and closed state", () => {
        const changes = [change("sync/a/x.md"), change("sync/a/b/y.md")];
        const tree = changeTree(changes, inSync);
        const folds = new RunFolds();
        const a = tree.folders[0];
        if (a === undefined) throw new Error("no folder a");

        folds.setAll(tree, true);

        expect(folds.isOpen(a, false)).toBe(true);
        expect(a.folders[0] && folds.isOpen(a.folders[0], false)).toBe(true);
    });
});

describe("tickState", () => {
    const changes = [
        change("sync/a/x.md"),
        change("sync/a/b/y.md"),
        change("sync/z.md"),
    ];
    const tree = changeTree(changes, inSync);
    const a = tree.folders[0] as ChangeFolder;

    it("is all when nothing under the folder is unticked", () => {
        expect(tickState(a, new Set(["sync/z.md"]))).toBe("all");
    });

    it("is some when part of the folder is unticked", () => {
        expect(tickState(a, new Set(["sync/a/b/y.md"]))).toBe("some");
    });

    it("is none when every file under the folder is unticked", () => {
        const unchecked = new Set(["sync/a/x.md", "sync/a/b/y.md"]);

        expect(tickState(a, unchecked)).toBe("none");
    });
});

describe("changePaths", () => {
    it("lists the vault path of every change under a folder", () => {
        const changes = [
            change("sync/a/x.md"),
            change("sync/a/b/y.md"),
            change("sync/z.md"),
        ];
        const tree = changeTree(changes, inSync);

        const have = changePaths(tree.folders[0] as ChangeFolder);

        expect(have.sort()).toEqual(["sync/a/b/y.md", "sync/a/x.md"]);
    });
});
