// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { rowRuns } from "../../src/render/conflict-text.ts";

describe("rowRuns", () => {
    it("shows inline Markdown as styled text", () => {
        const have = rowRuns(
            null,
            "**ACT-1:** see [the date](a.md#d) and `x` *now*",
        );

        expect(have).toEqual([
            { kind: "same", text: "ACT-1:", style: "b" },
            { kind: "same", text: " see ", style: "" },
            { kind: "same", text: "the date", style: "l" },
            { kind: "same", text: " and ", style: "" },
            { kind: "same", text: "x", style: "c" },
            { kind: "same", text: " ", style: "" },
            { kind: "same", text: "now", style: "i" },
        ]);
    });

    it("marks words changed against the base", () => {
        const have = rowRuns("**ACT-31:** text", "**ACT-32:** text");

        expect(have).toEqual([
            { kind: "same", text: "ACT-", style: "b" },
            { kind: "del", text: "31", style: "b" },
            { kind: "add", text: "32", style: "b" },
            { kind: "same", text: ":", style: "b" },
            { kind: "same", text: " text", style: "" },
        ]);
    });

    it("marks text that became a link as added", () => {
        const have = rowRuns(
            "value, latest measurement date, or",
            "value, [latest measurement date](m.md#date), or",
        );

        expect(have).toEqual([
            { kind: "same", text: "value, ", style: "" },
            { kind: "add", text: "latest measurement date", style: "l" },
            { kind: "same", text: ", or", style: "" },
        ]);
    });

    it("shows wiki links by their alias", () => {
        const have = rowRuns(null, "see [[page#h|the page]] and [[other]]");

        expect(have).toEqual([
            { kind: "same", text: "see ", style: "" },
            { kind: "same", text: "the page", style: "l" },
            { kind: "same", text: " and ", style: "" },
            { kind: "same", text: "other", style: "l" },
        ]);
    });

    it("keeps markers that never close as text", () => {
        const have = rowRuns(null, "a ** b [c");

        expect(have).toEqual([{ kind: "same", text: "a ** b [c", style: "" }]);
    });
});
