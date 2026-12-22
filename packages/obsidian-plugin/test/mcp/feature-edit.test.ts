// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeDocFs } from "@docket/docserver-node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    checkFeature,
    editKey,
    fieldText,
    parseField,
    propose,
} from "../../src/mcp/feature-edit.ts";
import type { FeatureKey } from "../../src/mcp/feature-keys.ts";

describe("parseField", () => {
    it.each([
        ["trims a path", "gaps", " gap ", "gap"],
        ["an empty path is unset", "gaps", "  ", undefined],
        ["splits a list", "precedence", "kb, docs/api,", ["kb", "docs/api"]],
        ["an empty list is unset", "precedence", " , ", undefined],
    ] as const)("%s", (_name, key, raw, want) => {
        expect(parseField(key, raw)).toEqual(want);
    });
});

describe("fieldText", () => {
    it.each([
        ["a path", "gap", "gap"],
        ["a list", ["kb", "docs"], "kb, docs"],
        ["an unset key", undefined, ""],
        ["an empty list", [], ""],
    ])("%s", (_name, value, want) => {
        expect(fieldText(value)).toBe(want);
    });
});

describe("editKey", () => {
    const NOTE =
        "---\nmcp-server: docs # name\nprecedence:\n  - a\n  - b\ngaps: 'old' # why\n---\n\n# Body\n";

    it("sets a key", () => {
        const have = editKey(NOTE, "gaps", "gap");

        expect(have).toBe(NOTE.replace("gaps: 'old' # why", "gaps: gap"));
    });

    it("keeps the note as it is when the value is the same", () => {
        expect(editKey(NOTE, "gaps", "old")).toBe(NOTE);
        expect(editKey(NOTE, "precedence", ["a", "b"])).toBe(NOTE);
        expect(editKey(NOTE, "glossary", undefined)).toBe(NOTE);
    });

    it("removes a scalar key's line", () => {
        const have = editKey(NOTE, "gaps", undefined);

        expect(have).toBe(NOTE.replace("gaps: 'old' # why\n", ""));
    });

    it("removes a list key with its items", () => {
        const have = editKey(NOTE, "precedence", undefined);

        expect(have).toBe(NOTE.replace("precedence:\n  - a\n  - b\n", ""));
    });

    it("keeps CRLF line ends", () => {
        const note = "---\r\na: 1\r\ngaps: x\r\nb: 2\r\n---\r\n";

        const have = editKey(note, "gaps", undefined);

        expect(have).toBe("---\r\na: 1\r\nb: 2\r\n---\r\n");
    });
});

describe("against a vault", () => {
    const disk = new NodeDocFs();
    const NOTE =
        "---\nmcp-server: srd\nmcp-port: 7777\nsources:\n  - docs\n  - kb\n---\n";
    let vault: string;

    const add = (path: string) => {
        const at = join(vault, path);
        fs.mkdirSync(join(at, ".."), { recursive: true });
        fs.writeFileSync(at, "# Doc\n");
    };

    beforeEach(() => {
        vault = fs.mkdtempSync(join(tmpdir(), "vault-"));
        for (const path of [
            "docs/api/a.md",
            "docs/glossary/term.md",
            "docs/srd/pay/pay-srd.md",
            "kb/k.md",
            "gap/g.md",
            "other/o.md",
        ])
            add(path);
    });

    afterEach(() => {
        fs.rmSync(vault, { recursive: true, force: true });
    });

    describe("checkFeature", () => {
        const check = (
            key: FeatureKey,
            value: string | string[],
            note = NOTE,
        ) => checkFeature(disk, vault, note, key, value);

        it.each([
            ["drafts folder", "initiatives", "docs/srd"],
            ["glossary folder", "glossary", "docs/glossary"],
            ["glossary file", "glossary", "docs/glossary/term.md"],
            ["gap folder", "gaps", "gap"],
            ["trust order", "precedence", ["kb", "docs/api"]],
        ] as const)("accepts a %s", async (_name, key, value) => {
            const have = await check(
                key,
                typeof value === "string" ? value : [...value],
            );

            expect(have).toBeUndefined();
        });

        it("accepts removing a key", async () => {
            const have = await checkFeature(
                disk,
                vault,
                NOTE,
                "gaps",
                undefined,
            );

            expect(have).toBeUndefined();
        });

        it.each([
            [
                "a missing folder",
                "gaps",
                "nope",
                '"nope" does not exist in the vault',
            ],
            [
                "a missing list entry",
                "precedence",
                ["kb", "docs/nope"],
                '"docs/nope" does not exist in the vault',
            ],
            [
                "an absolute path",
                "gaps",
                "/etc",
                'gaps path "/etc" must be relative to the project root',
            ],
            [
                "a path out of the vault",
                "glossary",
                "../x",
                'glossary path "../x" escapes the project root',
            ],
            [
                "a file as the gap folder",
                "gaps",
                "gap/g.md",
                "gaps folder gap/g.md is not a directory",
            ],
            [
                "a file as the drafts folder",
                "initiatives",
                "docs/api/a.md",
                '"docs/api/a.md" is not a folder',
            ],
            [
                "a drafts folder outside the sources",
                "initiatives",
                "other",
                '"other" is not inside any source',
            ],
            [
                "a gap folder in a source",
                "gaps",
                "docs/api",
                'gaps folder "docs/api" is inside source "docs"',
            ],
            [
                "an entry listed twice",
                "precedence",
                ["kb", "kb"],
                'precedence entry "kb" is listed twice',
            ],
            [
                "text the note cannot hold",
                "gaps",
                "gap # old",
                '"gap # old" cannot be written to the note',
            ],
        ] as const)("error - %s", async (_name, key, value, want) => {
            const have = await check(
                key,
                typeof value === "string" ? value : [...value],
            );

            expect(have).toBe(want);
        });

        it("error - drafts folder holding a trusted folder", async () => {
            const note = editKey(NOTE, "precedence", ["docs/srd"]);

            const have = await check("initiatives", "docs/srd", note);

            expect(have).toBe(
                'precedence entry "docs/srd" is inside initiatives',
            );
        });

        it("ignores a fault another key already has", async () => {
            const note = editKey(
                editKey(NOTE, "glossary", "docs/gone"),
                "precedence",
                ["docs/gone"],
            );

            expect(await check("gaps", "gap", note)).toBeUndefined();
            expect(
                await check("initiatives", "docs/srd", note),
            ).toBeUndefined();
        });

        it("error - a config the server cannot read", async () => {
            const note = NOTE.replace("mcp-server: srd\n", "");

            const have = await check("gaps", "gap", note);

            expect(have).toBe("mcp-server is required");
        });
    });

    describe("propose", () => {
        const FILES = [
            "docs/api/a.md",
            "docs/glossary/term.md",
            "docs/srd/pay/pay-srd.md",
            "kb/k.md",
        ];

        it("lists each key that would change, with its current value", async () => {
            const note = editKey(NOTE, "glossary", "docs/api");

            const have = await propose(disk, vault, note, FILES);

            expect(have).toEqual({
                changes: [
                    { key: "initiatives", from: "", to: "docs/srd" },
                    {
                        key: "glossary",
                        from: "docs/api",
                        to: "docs/glossary",
                    },
                    { key: "gaps", from: "", to: "gap" },
                    {
                        key: "precedence",
                        from: "",
                        to: "kb, docs/api, docs/glossary",
                    },
                ],
                skipped: [],
            });
        });

        it("leaves out a key that has the found value", async () => {
            const note = editKey(NOTE, "glossary", "docs/glossary");

            const have = await propose(disk, vault, note, FILES);

            expect(have.changes.map((c) => c.key)).not.toContain("glossary");
        });

        it("keeps a gap folder that is set", async () => {
            add("holes/h.md");
            const note = editKey(NOTE, "gaps", "holes");

            const have = await propose(disk, vault, note, FILES);

            expect(have.changes.map((c) => c.key)).not.toContain("gaps");
        });

        it("skips a found value the server would refuse", async () => {
            fs.rmSync(join(vault, "gap"), { recursive: true });

            const have = await propose(disk, vault, NOTE, FILES);

            expect(have.changes.map((c) => c.key)).not.toContain("gaps");
            expect(have.skipped).toEqual([
                { key: "gaps", reason: '"gap" does not exist in the vault' },
            ]);
        });

        it("skips a key with no single match, naming the candidates", async () => {
            const files = [...FILES, "kb/glossary.md"];

            const have = await propose(disk, vault, NOTE, files);

            expect(have.skipped).toEqual([
                {
                    key: "glossary",
                    reason: "more than one match: docs/glossary, kb/glossary.md",
                },
            ]);
        });

        it("skips a key with no match", async () => {
            const files = ["docs/api/a.md", "docs/srd/pay/pay-srd.md"];

            const have = await propose(disk, vault, NOTE, files);

            expect(have.skipped).toEqual([
                { key: "glossary", reason: "nothing found" },
            ]);
        });
    });
});
