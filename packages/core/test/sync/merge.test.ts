// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { hasConflictMarkers, mergeThreeWay } from "../../src/sync/merge.ts";

const labels = {
    local: "local (your edits)",
    remote: "remote (Confluence v2)",
    base: "base (v1)",
};
const merge = (base: string, local: string, remote: string) =>
    mergeThreeWay(base, local, remote, labels);

describe("mergeThreeWay", () => {
    it("takes remote when local is unchanged", () => {
        const r = merge("a\nb\nc", "a\nb\nc", "a\nB\nc");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\nB\nc");
    });

    it("keeps local when remote is unchanged", () => {
        const r = merge("a\nb\nc", "a\nX\nc", "a\nb\nc");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\nX\nc");
    });

    it("takes the shared change when both sides changed identically", () => {
        const r = merge("a\nb\nc", "a\nZ\nc", "a\nZ\nc");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\nZ\nc");
    });

    it("merges non-overlapping changes on adjacent lines cleanly", () => {
        // local edits line 2, remote edits line 3 — different base lines.
        const r = merge("a\nb\nc", "a\nX\nc", "a\nb\nY");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\nX\nY");
    });

    it("merges edits in far-apart regions cleanly", () => {
        const base = "h1\np1\np2\np3\nfoot";
        const local = "h1\nP1-edited\np2\np3\nfoot";
        const remote = "h1\np1\np2\nP3-edited\nfoot";
        const r = merge(base, local, remote);
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("h1\nP1-edited\np2\nP3-edited\nfoot");
    });

    it("conflicts when both sides change the same line differently", () => {
        const r = merge("a\nb\nc", "a\nX\nc", "a\nY\nc");
        expect(r.conflict).toBe(true);
        expect(r.text).toBe(
            [
                "a",
                "<<<<<<< local (your edits)",
                "X",
                "||||||| base (v1)",
                "b",
                "=======",
                "Y",
                ">>>>>>> remote (Confluence v2)",
                "c",
            ].join("\n"),
        );
    });

    it("conflicts when both sides insert different lines at the same spot", () => {
        const r = merge("a\nb", "a\nN\nb", "a\nM\nb");
        expect(r.conflict).toBe(true);
        expect(r.text).toBe(
            [
                "a",
                "<<<<<<< local (your edits)",
                "N",
                "||||||| base (v1)",
                "=======",
                "M",
                ">>>>>>> remote (Confluence v2)",
                "b",
            ].join("\n"),
        );
    });

    it("merges a one-sided insertion", () => {
        const r = merge("a\nb", "a\nb", "a\nnew\nb");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\nnew\nb");
    });

    it("merges a one-sided append", () => {
        const r = merge("a", "a", "a\ntail");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("a\ntail");
    });

    it("merges one-sided appends from both ends cleanly", () => {
        const r = merge("mid", "head\nmid", "mid\ntail");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("head\nmid\ntail");
    });

    it("empty base makes any difference one whole-body conflict", () => {
        const r = merge("", "local body", "remote body");
        expect(r.conflict).toBe(true);
        expect(r.text).toBe(
            [
                "<<<<<<< local (your edits)",
                "local body",
                "||||||| base (v1)",
                "=======",
                "remote body",
                ">>>>>>> remote (Confluence v2)",
            ].join("\n"),
        );
    });

    it("empty base with identical sides does not conflict", () => {
        const r = merge("", "same", "same");
        expect(r.conflict).toBe(false);
        expect(r.text).toBe("same");
    });
});

describe("mergeThreeWay (overlapping hunks)", () => {
    const cases: Array<{ name: string; local: string; remote: string }> = [
        {
            name: "a remote hunk starting inside a local one",
            local: "a\nX\nY\nd\ne",
            remote: "a\nb\nP\nQ\ne",
        },
        {
            name: "a local hunk starting inside a remote one",
            local: "a\nb\nP\nQ\ne",
            remote: "a\nX\nY\nd\ne",
        },
        {
            name: "same-start hunks of differing length",
            local: "a\nX\nc\nd\ne",
            remote: "a\nX\nX2\nc\nd\ne",
        },
    ];

    for (const tc of cases) {
        it(`conflicts over ${tc.name}`, () => {
            const have = merge("a\nb\nc\nd\ne", tc.local, tc.remote);

            expect(have.conflict).toBe(true);
            expect(hasConflictMarkers(have.text)).toBe(true);
            expect(have.text.startsWith("a\n<<<<<<< ")).toBe(true);
            expect(have.text.endsWith("\ne")).toBe(true);
        });
    }
});

describe("mergeThreeWay (paragraphs paired by content)", () => {
    // Confluence inserts ACT-2 and renumbers the old ACT-2 to ACT-3, while the
    // user links a word in that same old ACT-2.
    const base = [
        "**ACT-1:** The panel MUST list pins.",
        "",
        "**ACT-2:** The panel MUST show the measurement date per row.",
        "",
        "End.",
    ].join("\n");
    const local = [
        "**ACT-1:** The panel MUST list pins.",
        "",
        "**ACT-2:** The panel MUST show the [measurement date](g.md) per row.",
        "",
        "End.",
    ].join("\n");
    const remote = [
        "**ACT-1:** The panel MUST list pins.",
        "",
        "**ACT-2:** The panel MUST sort pins by name.",
        "",
        "**ACT-3:** The panel MUST show the measurement date per row.",
        "",
        "End.",
    ].join("\n");

    it("merges an edit into a paragraph the other side renumbered", () => {
        const have = merge(base, local, remote);

        expect(have.conflict).toBe(false);
        expect(have.text).toBe(
            [
                "**ACT-1:** The panel MUST list pins.",
                "",
                "**ACT-2:** The panel MUST sort pins by name.",
                "",
                "**ACT-3:** The panel MUST show the [measurement date](g.md) per row.",
                "",
                "End.",
            ].join("\n"),
        );
    });

    it("conflicts only on the paragraph both sides changed in the same words", () => {
        const mine = local.replace("per row", "per line");
        const theirs = remote.replace("per row", "per cell");

        const have = merge(base, mine, theirs);

        expect(have.conflict).toBe(true);
        expect(have.text).toBe(
            [
                "**ACT-1:** The panel MUST list pins.",
                "",
                "**ACT-2:** The panel MUST sort pins by name.",
                "",
                "<<<<<<< local (your edits)",
                "**ACT-2:** The panel MUST show the [measurement date](g.md) per line.",
                "||||||| base (v1)",
                "**ACT-2:** The panel MUST show the measurement date per row.",
                "=======",
                "**ACT-3:** The panel MUST show the measurement date per cell.",
                ">>>>>>> remote (Confluence v2)",
                "",
                "End.",
            ].join("\n"),
        );
    });

    it("conflicts when one side deletes a paragraph the other edits", () => {
        const mine = base.replace("per row", "per line");
        const theirs = [
            "**ACT-1:** The panel MUST list pins.",
            "",
            "End.",
        ].join("\n");

        const have = merge(base, mine, theirs);

        expect(have.conflict).toBe(true);
        expect(have.text).toBe(
            [
                "**ACT-1:** The panel MUST list pins.",
                "",
                "<<<<<<< local (your edits)",
                "**ACT-2:** The panel MUST show the measurement date per line.",
                "",
                "||||||| base (v1)",
                "**ACT-2:** The panel MUST show the measurement date per row.",
                "",
                "=======",
                ">>>>>>> remote (Confluence v2)",
                "End.",
            ].join("\n"),
        );
    });

    it("conflicts on edits to neighbouring words", () => {
        const have = merge("one two three", "one 2 three", "one two 3");

        expect(have.conflict).toBe(true);
    });
});

describe("hasConflictMarkers", () => {
    it("detects an unresolved marker block", () => {
        const text = "a\n<<<<<<< local\nX\n=======\nY\n>>>>>>> remote\nb";
        expect(hasConflictMarkers(text)).toBe(true);
    });

    it("ignores a bare separator (a Markdown setext heading underline)", () => {
        expect(hasConflictMarkers("Heading\n=======\ntext")).toBe(false);
    });

    it("is false for clean text", () => {
        expect(hasConflictMarkers("a\nb\nc")).toBe(false);
    });
});

describe("mergeThreeWay remote label", () => {
    it("labels each clash with the label made for it", () => {
        const base = "one apple\n\nkeep\n\ntwo pears";
        const local = "one plum\n\nkeep\n\ntwo figs";
        const remote = "one kiwi\n\nkeep\n\ntwo limes";

        const r = mergeThreeWay(base, local, remote, {
            ...labels,
            remote: (c) => `remote (${c.base.join()}→${c.remote.join()})`,
        });

        expect(r.text).toContain(">>>>>>> remote (one apple→one kiwi)");
        expect(r.text).toContain(">>>>>>> remote (two pears→two limes)");
    });
});
