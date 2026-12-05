// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
    compareURL,
    remoteNote,
    rowRuns,
} from "../../src/render/conflict-text.ts";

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

    it("keeps a link whose target holds parentheses whole", () => {
        const have = rowRuns(null, "value, [the date](g.md#Date-(LMD)), or");

        expect(have).toEqual([
            { kind: "same", text: "value, ", style: "" },
            { kind: "same", text: "the date", style: "l" },
            { kind: "same", text: ", or", style: "" },
        ]);
    });

    it("keeps markers that never close as text", () => {
        const have = rowRuns(null, "a ** b [c");

        expect(have).toEqual([{ kind: "same", text: "a ** b [c", style: "" }]);
    });
});

describe("remoteNote", () => {
    it("names the version only when the label names no edit", () => {
        expect(remoteNote("remote (Confluence v44)")).toEqual({
            who: "Confluence v44",
            note: "",
            title: "",
        });
    });

    it("names the author, version, and day of one edit", () => {
        const have = remoteNote(
            "remote (Confluence v44 · v43 Jan Kowalski 2026-12-02)",
        );

        expect(have).toEqual({
            who: "Confluence v44",
            note: "Jan Kowalski · v43 · 2026-12-02",
            title: "v43 Jan Kowalski 2026-12-02",
        });
    });

    it("names each author once and the span of versions", () => {
        const have = remoteNote(
            "remote (Confluence v44 · v41 Anna Nowak 2026-11-30 · " +
                "v42 Jan Kowalski 2026-12-01 · v44 Anna Nowak 2026-12-02)",
        );

        expect(have.note).toBe("Anna Nowak, Jan Kowalski · v41–v44");
        expect(have.title).toBe(
            "v41 Anna Nowak 2026-11-30\nv42 Jan Kowalski 2026-12-01\n" +
                "v44 Anna Nowak 2026-12-02",
        );
    });

    it("falls back to Confluence for a foreign label", () => {
        expect(remoteNote("theirs").who).toBe("Confluence");
    });
});

describe("compareURL", () => {
    const NOTE = [
        "---",
        'docket_page_id: "2073296898"',
        "docket_domain: acme.atlassian.net",
        "---",
        "body",
    ].join("\n");

    it("links Confluence's compare of the base and remote versions", () => {
        const have = compareURL(
            NOTE,
            "base (v43)",
            "remote (Confluence v44 · v44 Jan Kowalski 2026-12-02)",
        );

        expect(have).toBe(
            "https://acme.atlassian.net/wiki/pages/diffpagesbyversion.action" +
                "?pageId=2073296898&selectedPageVersions=43" +
                "&selectedPageVersions=44",
        );
    });

    it("gives no link without a base version", () => {
        expect(compareURL(NOTE, null, "remote (Confluence v44)")).toBeNull();
        expect(
            compareURL(NOTE, "base (not cached)", "remote (Confluence v44)"),
        ).toBeNull();
    });

    it("gives no link for a note without page id or domain", () => {
        expect(
            compareURL("body", "base (v43)", "remote (Confluence v44)"),
        ).toBeNull();
    });
});
