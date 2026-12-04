// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { sectionPlan } from "../../src/render/conflict-sections.ts";

// Lines: 0 intro, 1 blank, 2-8 block one, 9 blank, 10 middle, 11 blank,
// 12-14 marker lines of block two glued to text, 15 outro.
const DOC = [
    "intro",
    "",
    "<<<<<<< local (your edits)",
    "mine",
    "||||||| base (v1)",
    "old",
    "=======",
    "theirs",
    ">>>>>>> remote (Confluence v2)",
    "",
    "middle",
    "",
    "before <<<",
    "<<<<<<< local (your edits)",
    "a",
    "=======",
    "b",
    ">>>>>>> remote (Confluence v2)",
    "after",
].join("\n");

describe("sectionPlan", () => {
    it("leaves a section outside every block alone", () => {
        expect(sectionPlan(DOC, 0, 0)).toBeNull();
        expect(sectionPlan(DOC, 10, 10)).toBeNull();
    });

    it("leaves a note without conflicts alone", () => {
        expect(sectionPlan("a\n=======\nb", 0, 2)).toBeNull();
    });

    it("draws the card in the section where a block starts", () => {
        const have = sectionPlan(DOC, 2, 6);

        expect(have).toHaveLength(1);
        expect(have?.[0]).toMatchObject({
            kind: "card",
            card: { n: 1, local: "mine", base: "old", remote: "theirs" },
        });
    });

    it("hides a section inside a block whose card is drawn earlier", () => {
        expect(sectionPlan(DOC, 7, 8)).toEqual([]);
    });

    it("keeps the text around a block that shares its section", () => {
        const have = sectionPlan(DOC, 12, 18);

        expect(have?.map((p) => p.kind)).toEqual(["md", "card", "md"]);
        expect(have?.[0]).toEqual({ kind: "md", text: "before <<<" });
        expect(have?.[1]).toMatchObject({ card: { n: 2, local: "a" } });
        expect(have?.[2]).toEqual({ kind: "md", text: "after" });
    });

    it("keeps the text after the end of a block that started earlier", () => {
        expect(sectionPlan(DOC, 16, 18)).toEqual([
            { kind: "md", text: "after" },
        ]);
    });
});
