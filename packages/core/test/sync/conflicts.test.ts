// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
    diffWords,
    parseConflicts,
    parseRemoteLabel,
    remoteLabel,
    resolveConflict,
} from "../../src/sync/conflicts.ts";

const NOTE = [
    "intro",
    "<<<<<<< local (your edits)",
    "mine one",
    "mine two",
    "||||||| base (v3)",
    "base one",
    "=======",
    "theirs",
    ">>>>>>> remote (Confluence v4)",
    "outro",
].join("\n");

describe("parseConflicts", () => {
    it("reads a block with its base section", () => {
        const have = parseConflicts(NOTE);

        expect(have).toEqual([
            {
                from: "intro\n".length,
                to: NOTE.length - "\noutro".length,
                local: "mine one\nmine two",
                base: "base one",
                remote: "theirs",
                localLabel: "local (your edits)",
                baseLabel: "base (v3)",
                remoteLabel: "remote (Confluence v4)",
            },
        ]);
        const c = have[0];
        expect(NOTE.slice(c?.from, c?.to).startsWith("<<<<<<<")).toBe(true);
        expect(NOTE.slice(c?.from, c?.to).endsWith("(Confluence v4)")).toBe(
            true,
        );
    });

    it("reads a block without a base section and empty sides", () => {
        const text = "<<<<<<< local\n=======\nb\n>>>>>>> remote";

        const have = parseConflicts(text);

        expect(have).toEqual([
            {
                from: 0,
                to: text.length,
                local: "",
                base: null,
                remote: "b",
                localLabel: "local",
                baseLabel: null,
                remoteLabel: "remote",
            },
        ]);
    });

    it("reads every block in order", () => {
        const have = parseConflicts(`${NOTE}
${NOTE}`);

        expect(have.map((c) => c.local)).toEqual([
            "mine one\nmine two",
            "mine one\nmine two",
        ]);
        expect(have[1]?.from).toBe(NOTE.length + 1 + "intro\n".length);
    });

    it("skips a block that never closes", () => {
        expect(parseConflicts("<<<<<<< local\na\n=======\nb\n")).toEqual([]);
    });

    it("finds nothing in a setext heading", () => {
        expect(parseConflicts("Title\n=======\ntext")).toEqual([]);
    });
});

describe("resolveConflict", () => {
    const at = (text: string) => {
        const c = parseConflicts(text)[0];
        if (c === undefined) throw new Error("no conflict");
        return c;
    };
    const apply = (text: string, pick: "local" | "remote" | "both") => {
        const r = resolveConflict(text, at(text), pick);
        if (r === null) return null;
        return text.slice(0, r.from) + r.insert + text.slice(r.to);
    };

    it("keeps the local side", () => {
        expect(apply(NOTE, "local")).toBe("intro\nmine one\nmine two\noutro");
    });

    it("takes the remote side", () => {
        expect(apply(NOTE, "remote")).toBe("intro\ntheirs\noutro");
    });

    it("drops the line of a side that is empty", () => {
        const text = "a\n<<<<<<< l\n||||||| b\nx\n=======\ny\n>>>>>>> r\nz";

        expect(apply(text, "local")).toBe("a\nz");
    });

    it("uses both sides when their edits do not touch", () => {
        const text = [
            "<<<<<<< l",
            "The red fox runs far away.",
            "||||||| b",
            "The fox runs far away.",
            "=======",
            "The fox runs far away now.",
            ">>>>>>> r",
        ].join("\n");

        expect(apply(text, "both")).toBe("The red fox runs far away now.");
    });

    it("cannot use both sides when they change the same words", () => {
        const text =
            "<<<<<<< l\n7 days\n||||||| b\n8 days\n=======\n14 days\n>>>>>>> r";

        expect(resolveConflict(text, at(text), "both")).toBeNull();
    });

    it("cannot use both sides without a base", () => {
        const text = "<<<<<<< l\na b\n=======\na c\n>>>>>>> r";

        expect(resolveConflict(text, at(text), "both")).toBeNull();
    });
});

describe("diffWords", () => {
    it("marks removed and added words", () => {
        expect(
            diffWords("ACT-31: see the date.", "ACT-32: see the [date](g.md)."),
        ).toEqual([
            { kind: "same", text: "ACT-" },
            { kind: "del", text: "31" },
            { kind: "add", text: "32" },
            { kind: "same", text: ": see the " },
            { kind: "add", text: "[" },
            { kind: "same", text: "date" },
            { kind: "add", text: "](g.md)" },
            { kind: "same", text: "." },
        ]);
    });

    it("returns one same part for equal text", () => {
        expect(diffWords("a b", "a b")).toEqual([
            { kind: "same", text: "a b" },
        ]);
    });

    it("returns nothing for two empty texts", () => {
        expect(diffWords("", "")).toEqual([]);
    });
});

describe("remoteLabel", () => {
    it("names only the version when no edit is known", () => {
        expect(remoteLabel(44, [])).toBe("remote (Confluence v44)");
    });

    it("names each edit's version, author, and date", () => {
        const have = remoteLabel(44, [
            { version: 43, author: "Jan Kowalski", date: "2026-12-02" },
            { version: 44, author: "Anna (QA) · x", date: "" },
        ]);

        expect(have).toBe(
            "remote (Confluence v44 · v43 Jan Kowalski 2026-12-02 · v44 Anna QA x)",
        );
    });
});

describe("parseRemoteLabel", () => {
    it("reads back what remoteLabel wrote", () => {
        const edits = [
            { version: 42, author: "Anna Nowak", date: "2026-12-01" },
            { version: 43, author: "Jan Kowalski", date: "" },
        ];

        expect(parseRemoteLabel(remoteLabel(44, edits))).toEqual({
            version: 44,
            edits,
        });
    });

    it("reads a label without edits", () => {
        expect(parseRemoteLabel("remote (Confluence v44)")).toEqual({
            version: 44,
            edits: [],
        });
    });

    it("reads no version from a foreign label", () => {
        expect(parseRemoteLabel("theirs")).toEqual({
            version: null,
            edits: [],
        });
    });
});
