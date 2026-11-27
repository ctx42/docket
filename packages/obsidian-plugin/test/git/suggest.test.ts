// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import type { GitChange } from "@docket/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    findingDelta,
    gatherSuggestion,
    initiativeLabel,
    messageBox,
    numberRanges,
    type SuggestFile,
    suggestMessage,
    withDeadline,
} from "../../src/git/suggest.ts";

const INIT = "sync/drafts";
const NAMES = ["ab12-wishlist", "ab7-gift"];
const KEYS = { gaps: "gap", kb: "kb", glossary: "sync/doc/glossary" };

/** suggest builds the message for files with the test layout. */
function suggest(files: SuggestFile[]): string {
    return suggestMessage({
        files,
        initiatives: INIT,
        names: NAMES,
        keys: KEYS,
    });
}

/** review renders review-file lines: [number, checked]. */
function review(items: [number, boolean][]): string {
    return items
        .map(([n, x]) => `- [${x ? "x" : " "}] #${n} [minor] Text.`)
        .join("\n");
}

describe("initiativeLabel", () => {
    it("turns a ticket folder into key and name", () => {
        // --- When ---
        const have = [
            initiativeLabel("ab12-wishlist"),
            initiativeLabel("ab7-gift-cards"),
        ];

        // --- Then ---
        expect(have).toEqual(["AB-12 Wishlist", "AB-7 Gift cards"]);
    });

    it("keeps another folder name as it is", () => {
        // --- When ---
        const have = initiativeLabel("wishlist");

        // --- Then ---
        expect(have).toBe("wishlist");
    });
});

describe("numberRanges", () => {
    it("joins runs of numbers into ranges", () => {
        // --- When ---
        const have = numberRanges([203, 198, 199, 200, 201, 205, 206]);

        // --- Then ---
        expect(have).toBe("#198–#201, #203, #205–#206");
    });

    it("returns nothing for no numbers", () => {
        // --- When ---
        const have = numberRanges([]);

        // --- Then ---
        expect(have).toBe("");
    });
});

describe("findingDelta", () => {
    it("finds resolved and added findings", () => {
        // --- Given ---
        const base = review([
            [1, true],
            [2, false],
            [3, false],
        ]);
        const text = review([
            [1, true],
            [2, true],
            [3, false],
            [4, false],
            [5, true],
        ]);

        // --- When ---
        const have = findingDelta(base, text);

        // --- Then ---
        expect(have).toEqual({ resolved: [2, 5], added: [4] });
    });

    it("reads a new file as all added", () => {
        // --- When ---
        const have = findingDelta("", review([[1, false]]));

        // --- Then ---
        expect(have).toEqual({ resolved: [], added: [1] });
    });
});

describe("suggestMessage", () => {
    it("names one initiative and what changed in it", () => {
        // --- Given ---
        const files: SuggestFile[] = [
            { path: "sync/drafts/ab12-wishlist/wishlist-srd.md" },
            {
                path: "work/ab12-wishlist/wishlist-srd.review.md",
                base: review([
                    [1, false],
                    [2, false],
                ]),
                text: review([
                    [1, true],
                    [2, true],
                    [3, false],
                ]),
            },
            { path: "work/ab12-wishlist/wishlist-srd.decisions.md" },
        ];

        // --- When ---
        const have = suggest(files);

        // --- Then ---
        expect(have).toBe(
            "AB-12 Wishlist: SRD, review (resolve #1–#2; add #3), decision log",
        );
    });

    it("adds the other folders the change touches", () => {
        // --- Given ---
        const files: SuggestFile[] = [
            { path: "work/ab12-wishlist/wishlist-srd.review.md" },
            { path: "gap/gap-0001-x.md" },
            { path: "kb/shipping.md" },
            { path: "sync/doc/glossary/main.md" },
        ];

        // --- When ---
        const have = suggest(files);

        // --- Then ---
        expect(have).toBe(
            "AB-12 Wishlist: review, gaps, knowledge base, glossary",
        );
    });

    it("lists several initiatives without finding numbers", () => {
        // --- Given ---
        const files: SuggestFile[] = [
            {
                path: "work/ab12-wishlist/wishlist-srd.review.md",
                base: "",
                text: review([[1, false]]),
            },
            { path: "sync/drafts/ab7-gift/gift-srd.md" },
        ];

        // --- When ---
        const have = suggest(files);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist, AB-7 Gift: SRD, review");
    });

    it("names only other folders when no initiative changed", () => {
        // --- When ---
        const have = suggest([
            { path: "kb/shipping.md" },
            { path: "kb/_inbox.md" },
            { path: "notes/todo.md" },
            { path: "README.md" },
        ]);

        // --- Then ---
        expect(have).toBe("Update knowledge base, notes, README.md");
    });

    it("suggests nothing for no files", () => {
        // --- When ---
        const have = suggest([]);

        // --- Then ---
        expect(have).toBe("");
    });

    it("counts findings when their ranges run long", () => {
        // --- Given ---
        const odd = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
        const files: SuggestFile[] = [
            {
                path: "work/ab12-wishlist/w.review.md",
                base: review(odd.map((n) => [n, false])),
                text: review(odd.map((n) => [n, true])),
            },
        ];

        // --- When ---
        const have = suggest(files);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist: review (resolve 10 findings)");
    });

    it("names three initiatives and counts the rest", () => {
        // --- Given ---
        const names = ["ab1-a", "ab2-b", "ab3-c", "ab4-d", "ab5-e"];
        const files = names.map((n) => ({ path: `sync/drafts/${n}/x.md` }));

        // --- When ---
        const have = suggestMessage({
            files,
            initiatives: INIT,
            names,
            keys: KEYS,
        });

        // --- Then ---
        expect(have).toBe("AB-1 A, AB-2 B, AB-3 C and 2 more: SRD");
    });

    it("names other folders from the repository root", () => {
        // --- When ---
        const have = suggestMessage({
            files: [{ path: "sync/doc/manual.md" }, { path: "sync/top.md" }],
            initiatives: INIT,
            names: NAMES,
            keys: KEYS,
            root: "sync",
        });

        // --- Then ---
        expect(have).toBe("Update doc, top.md");
    });

    it("names the folders of a knowledge base's own repository", () => {
        // --- When ---
        const have = suggestMessage({
            files: [{ path: "kb/net/vpn.md" }, { path: "kb/hw/pump.md" }],
            initiatives: INIT,
            names: NAMES,
            keys: KEYS,
            root: "kb",
        });

        // --- Then ---
        expect(have).toBe("Update net, hw");
    });

    it("names three other folders and counts the rest", () => {
        // --- When ---
        const have = suggest(
            ["a", "b", "c", "d", "e"].map((d) => ({ path: `${d}/x.md` })),
        );

        // --- Then ---
        expect(have).toBe("Update a, b, c and 2 more");
    });

    it("counts other files of an initiative folder", () => {
        // --- When ---
        const have = suggest([
            { path: "sync/drafts/ab12-wishlist/_assets/a.png" },
            { path: "work/ab12-wishlist/wishlist-srd.questions.md" },
        ]);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist: questions, files");
    });
});

/** change is a modified GitChange at path. */
function change(path: string, kind: GitChange["kind"] = "M"): GitChange {
    return { path, from: "", kind, staged: false, untracking: false };
}

describe("gatherSuggestion", () => {
    const CONFIG = [
        "---",
        "initiatives: sync/drafts",
        "gaps: gap",
        "kb: kb",
        "glossary: sync/doc/glossary",
        "---",
    ].join("\n");

    it("reads the layout and the review texts it needs", async () => {
        // --- Given ---
        const read: string[] = [];
        const deps = {
            changes: [
                change("work/ab12-wishlist/wishlist-srd.review.md"),
                change("kb/x.md"),
            ],
            readConfig: async () => CONFIG,
            listFolders: (p: string) => (p === INIT ? NAMES : []),
            baseText: async (p: string) => {
                read.push(`base:${p}`);
                return review([[1, false]]);
            },
            readText: async (p: string) => {
                read.push(`text:${p}`);
                return review([[1, true]]);
            },
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe(
            "AB-12 Wishlist: review (resolve #1), knowledge base",
        );
        expect(read).toEqual([
            "base:work/ab12-wishlist/wishlist-srd.review.md",
            "text:work/ab12-wishlist/wishlist-srd.review.md",
        ]);
    });

    it("names other folders below the repository root", async () => {
        // --- Given ---
        const deps = {
            changes: [change("sync/doc/a.md")],
            readConfig: async () => CONFIG,
            listFolders: () => NAMES,
            baseText: async () => undefined,
            readText: async () => undefined,
            root: "sync",
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe("Update doc");
    });

    it("reads a renamed review file's old text from its old path", async () => {
        // --- Given ---
        const text = review([
            [1, true],
            [2, false],
        ]);
        const deps = {
            changes: [
                {
                    ...change("work/ab12-wishlist/new.review.md", "R"),
                    from: "work/ab12-wishlist/old.review.md",
                },
            ],
            readConfig: async () => CONFIG,
            listFolders: () => NAMES,
            baseText: async (p: string) =>
                p === "work/ab12-wishlist/old.review.md" ? text : "",
            readText: async () => text,
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist: review");
    });

    it("ignores hidden and underscore folders and a trailing slash", async () => {
        // --- Given ---
        const deps = {
            changes: [
                change("sync/drafts/_assets/a.png"),
                change("sync/drafts/ab12-wishlist/w.md"),
            ],
            readConfig: async () =>
                CONFIG.replace("sync/drafts", "sync/drafts/"),
            listFolders: (p: string) =>
                p === INIT ? ["_assets", ".cache", ...NAMES] : [],
            baseText: async () => undefined,
            readText: async () => undefined,
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist: SRD, sync");
    });

    it("works without a project config", async () => {
        // --- Given ---
        const deps = {
            changes: [change("kb/x.md")],
            readConfig: async () => undefined,
            listFolders: () => [],
            baseText: async () => undefined,
            readText: async () => undefined,
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe("Update kb");
    });

    it("reads no text for a deleted review file", async () => {
        // --- Given ---
        let reads = 0;
        const deps = {
            changes: [change("work/ab12-wishlist/w.review.md", "D")],
            readConfig: async () => CONFIG,
            listFolders: () => NAMES,
            baseText: async () => {
                reads++;
                return "";
            },
            readText: async () => {
                reads++;
                return "";
            },
        };

        // --- When ---
        const have = await gatherSuggestion(deps);

        // --- Then ---
        expect(have).toBe("AB-12 Wishlist: review");
        expect(reads).toBe(0);
    });
});

describe("messageBox", () => {
    it("shows the suggestion once it is ready", () => {
        // --- When ---
        const have = messageBox({
            draft: null,
            suggested: "Update net",
            pending: false,
            latest: "Old",
        });

        // --- Then ---
        expect(have).toEqual({ text: "Update net", stale: false });
    });

    it("marks the old suggestion stale while a new one is worked out", () => {
        // --- When ---
        const have = messageBox({
            draft: null,
            suggested: "Update net",
            pending: true,
            latest: "Old",
        });

        // --- Then ---
        expect(have).toEqual({ text: "Update net", stale: true });
    });

    it("keeps typed text, never stale", () => {
        // --- When ---
        const have = messageBox({
            draft: "Mine",
            suggested: "Update net",
            pending: true,
            latest: "Old",
        });

        // --- Then ---
        expect(have).toEqual({ text: "Mine", stale: false });
    });

    it("falls back to the latest message, then to nothing", () => {
        // --- When ---
        const hLatest = messageBox({
            draft: null,
            suggested: "",
            pending: false,
            latest: "Old",
        });
        const hNone = messageBox({
            draft: null,
            suggested: "",
            pending: false,
        });

        // --- Then ---
        expect(hLatest).toEqual({ text: "Old", stale: false });
        expect(hNone).toEqual({ text: "", stale: false });
    });
});

describe("withDeadline", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("gives the value when it comes in time", async () => {
        // --- When ---
        const have = await withDeadline(Promise.resolve("Update net"), 50, "");

        // --- Then ---
        expect(have).toBe("Update net");
    });

    it("gives the fallback once the time is up", async () => {
        // --- Given ---
        vi.useFakeTimers();
        const never = new Promise<string>(() => {});

        // --- When ---
        const p = withDeadline(never, 3000, "");
        vi.advanceTimersByTime(3000);
        const have = await p;

        // --- Then ---
        expect(have).toBe("");
    });

    it("gives the fallback when the promise fails", async () => {
        // --- When ---
        const have = await withDeadline(Promise.reject(new Error("x")), 50, "");

        // --- Then ---
        expect(have).toBe("");
    });
});
