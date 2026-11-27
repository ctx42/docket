// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import { newTerm, type Term } from "../../src/glossary/glossary.ts";
import {
    anchorKey,
    escaped,
    findLinks,
    type Hit,
    lint,
    maskCode,
    resolveLink,
    scanLines,
    termForms,
    tickClosers,
} from "../../src/lint/lint.ts";

const GLOSSARY = "docs/glossary/glossary.md";
const DOC = "initiatives/wishlist.md";
const LINK = "../docs/glossary/glossary.md";

/** term returns a glossary term defined by heading in the test glossary. */
function term(heading: string): Term {
    const info = { id: GLOSSARY, path: GLOSSARY, rank: 0, title: "" };
    return newTerm(info, heading);
}

const TERMS = [
    term("Gift Card (GC)"),
    term("Order"),
    term("Order Line [Line Item] (OL)"),
    term("Wish List"),
];

/** run lints text as the test SRD with the test glossary. */
function run(text: string, rules?: Hit["rule"][]): Hit[] {
    return lint({
        path: DOC,
        text,
        terms: TERMS,
        isGlossary: (p) => p === GLOSSARY,
        ...(rules === undefined ? {} : { rules }),
    });
}

/** brief keeps the fields a test compares. */
function brief(hits: Hit[]) {
    return hits.map((h) => ({
        rule: h.rule,
        line: h.line,
        col: h.col,
        anchor: h.anchor,
        text: h.text,
    }));
}

describe("maskCode", () => {
    it("blanks code spans, keeping positions", () => {
        // --- When ---
        const have = maskCode("a `b  c` d");

        // --- Then ---
        expect(have).toBe("a        d");
    });

    it("blanks double-backtick spans holding a backtick", () => {
        // --- When ---
        const have = maskCode("x ``a ` b`` y");

        // --- Then ---
        expect(have).toBe(`x${" ".repeat(11)}y`);
    });

    it("blanks Obsidian comments", () => {
        // --- When ---
        const have = maskCode("a %%note%% b");

        // --- Then ---
        expect(have).toBe("a          b");
    });

    it("keeps an unclosed backtick", () => {
        // --- When ---
        const have = maskCode("a ` b");

        // --- Then ---
        expect(have).toBe("a ` b");
    });
});

describe("maskCode fill", () => {
    it("fills code spans with the given character", () => {
        // --- When ---
        const have = maskCode("a `b` c", "#");

        // --- Then ---
        expect(have).toBe("a ### c");
    });
});

describe("tickClosers", () => {
    it("pairs each backtick run with the next run of its length", () => {
        // --- When ---
        const have = tickClosers("`a``b`c```d``");

        // --- Then ---
        expect([...have].sort((a, b) => a[0] - b[0])).toEqual([
            [0, 5],
            [2, 11],
            [5, -1],
            [7, -1],
            [11, -1],
        ]);
    });
});

describe("escaped", () => {
    it("counts the backslashes before a position", () => {
        // --- When ---
        const have = [0, 3, 7].map((i) => escaped("[a\\[b\\\\[", i));

        // --- Then ---
        expect(have).toEqual([false, true, false]);
    });
});

describe("findLinks", () => {
    it("finds links with their text and target", () => {
        // --- When ---
        const have = findLinks("see [Order](a.md#Order) and [x](<b c.md>)");

        // --- Then ---
        expect(have).toEqual([
            {
                start: 4,
                end: 23,
                text: "Order",
                textStart: 5,
                target: "a.md#Order",
            },
            { start: 28, end: 41, text: "x", textStart: 29, target: "b c.md" },
        ]);
    });

    it("skips images", () => {
        // --- When ---
        const have = findLinks("![Order](a.png)");

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reads escaped brackets in the text as text", () => {
        // --- When ---
        const have = findLinks("see [the \\[order\\] page](x.md) now");

        // --- Then ---
        expect(have.map((l) => [l.text, l.target])).toEqual([
            ["the \\[order\\] page", "x.md"],
        ]);
    });

    it("skips a link whose opening bracket is escaped", () => {
        // --- When ---
        const have = findLinks("see \\[Order](a.md) now");

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("finds a link after an escaped backslash", () => {
        // --- When ---
        const have = findLinks("a \\\\[x](y.md) b");

        // --- Then ---
        expect(have.map((l) => l.target)).toEqual(["y.md"]);
    });

    it("reads a link after an escaped image mark as a link", () => {
        // --- When ---
        const have = findLinks("a \\![x](y.md) b");

        // --- Then ---
        expect(have).toEqual([
            { start: 4, end: 13, text: "x", textStart: 5, target: "y.md" },
        ]);
    });

    it("keeps one level of parentheses in a target", () => {
        // --- When ---
        const have = findLinks("[GC](g.md#Gift-Card-(GC)) end");

        // --- Then ---
        expect(have.map((l) => l.target)).toEqual(["g.md#Gift-Card-(GC)"]);
    });
});

describe("resolveLink", () => {
    it("resolves a relative target against the document", () => {
        // --- When ---
        const have = resolveLink(DOC, `${LINK}#Gift-Card-(GC)`);

        // --- Then ---
        expect(have).toEqual({ path: GLOSSARY, anchor: "Gift-Card-(GC)" });
    });

    it("decodes the path and the anchor", () => {
        // --- When ---
        const have = resolveLink(DOC, "my%20page.md#A-%5BB%5D");

        // --- Then ---
        expect(have).toEqual({
            path: "initiatives/my page.md",
            anchor: "A-[B]",
        });
    });

    it("returns undefined for a URL", () => {
        // --- When ---
        const have = resolveLink(DOC, "https://example.com/a.md");

        // --- Then ---
        expect(have).toBeUndefined();
    });

    it("returns undefined for a target leaving the corpus", () => {
        // --- When ---
        const have = resolveLink(DOC, "../../x.md");

        // --- Then ---
        expect(have).toBeUndefined();
    });

    it("resolves a same-document anchor", () => {
        // --- When ---
        const have = resolveLink(DOC, "#Scope");

        // --- Then ---
        expect(have).toEqual({ path: DOC, anchor: "Scope" });
    });
});

describe("termForms", () => {
    it("returns the name, its aliases, and their plurals", () => {
        // --- When ---
        const have = termForms(term("Order Line [Line Item] (OL)"));

        // --- Then ---
        expect(have).toEqual([
            "order line",
            "order lines",
            "line item",
            "line items",
        ]);
    });

    it("forms the plural of a name ending in y or s", () => {
        // --- When ---
        const have = [termForms(term("Category")), termForms(term("Status"))];

        // --- Then ---
        expect(have).toEqual([
            ["category", "categories"],
            ["status", "statuses"],
        ]);
    });
});

describe("anchorKey", () => {
    it("keeps only lowercase letters and digits", () => {
        // --- When ---
        const have = anchorKey("Order-Line-%5BLine-Item%5D-(OL)");

        // --- Then ---
        expect(have).toBe("orderlinelineitemol");
    });

    it("survives a malformed escape", () => {
        // --- When ---
        const have = anchorKey("A-%E0%A4%A");

        // --- Then ---
        expect(have).toBe("ae0a4a");
    });
});

describe("scanLines", () => {
    it("classifies every line", () => {
        // --- Given ---
        const text = [
            "---",
            "id: x",
            "---",
            "# Scope",
            "Text.",
            "",
            "| a | b |",
            "```adf",
            "type: toc",
            "```",
            "> [!comment] id:1 · @Ann",
            "> Reply here.",
            "",
            "> [!NOTE]",
            "> A note.",
        ].join("\n");

        // --- When ---
        const have = scanLines(text).map((l) => l.kind);

        // --- Then ---
        expect(have).toEqual([
            "front",
            "front",
            "front",
            "heading",
            "text",
            "blank",
            "table",
            "fence",
            "fence",
            "fence",
            "comment",
            "comment",
            "blank",
            "text",
            "text",
        ]);
    });

    it("names the requirement id, else the last heading, as anchor", () => {
        // --- Given ---
        const text = "## Requirements\n**WL-1:** The system MUST x.\nMore.";

        // --- When ---
        const have = scanLines(text).map((l) => l.anchor);

        // --- Then ---
        expect(have).toEqual(["Requirements", "WL-1", "Requirements"]);
    });

    it("treats a line holding only --- as text, not front matter, mid-document", () => {
        // --- When ---
        const have = scanLines("# A\n---\nx").map((l) => l.kind);

        // --- Then ---
        expect(have).toEqual(["heading", "text", "text"]);
    });
});

describe("lint spacing rules", () => {
    it("reports two spaces between words", () => {
        // --- When ---
        const have = run("# A\nThe  list.", ["double-space"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "double-space",
                line: 2,
                col: 4,
                anchor: "A",
                text: "The  list.",
            },
        ]);
    });

    it("ignores spaces in code, tables, indentation and comments", () => {
        // --- Given ---
        const text = [
            "    - nested item.",
            "a `x  y` b",
            "| a  | b |",
            "> [!comment] id:1",
            "> two  spaces",
        ].join("\n");

        // --- When ---
        const have = run(text, ["double-space"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reports trailing spaces", () => {
        // --- When ---
        const have = run("Text. \nok", ["trailing-space"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "trailing-space",
                line: 1,
                col: 6,
                anchor: "",
                text: "Text. ",
            },
        ]);
    });

    it("reports a space before punctuation", () => {
        // --- When ---
        const have = run("A list , and more .", ["space-before-punct"]);

        // --- Then ---
        expect(have.map((h) => [h.col, h.text])).toEqual([
            [7, "list ,"],
            [18, "more ."],
        ]);
    });

    it("keeps an ellipsis and a leading dot", () => {
        // --- When ---
        const have = run("Wait ... and use .NET here.", ["space-before-punct"]);

        // --- Then ---
        expect(have).toEqual([]);
    });
});

describe("lint stray-html", () => {
    it("reports formatting tags outside code", () => {
        // --- When ---
        const have = run("The <u>list</u> and `<b>`.", ["stray-html"]);

        // --- Then ---
        expect(have.map((h) => h.text)).toEqual(["<u>", "</u>"]);
    });

    it("allows <br> in a table but not in text", () => {
        // --- When ---
        const have = run("| a<br>b |\nx<br>y", ["stray-html"]);

        // --- Then ---
        expect(have.map((h) => [h.line, h.text])).toEqual([[2, "<br>"]]);
    });

    it("ignores placeholders that are no formatting tags", () => {
        // --- When ---
        const have = run("Send Bearer <token> now.", ["stray-html"]);

        // --- Then ---
        expect(have).toEqual([]);
    });
});

describe("lint id rules", () => {
    it("reports malformed id markup", () => {
        // --- Given ---
        const text = [
            "**WL-1:** ok.",
            "**WL-2**: colon outside.",
            "**WL-3 :** space.",
            "WL-4: no bold.",
            "**WL-5:**no space.",
            "**WL-6:**  two spaces is a spacing hit.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["id-format"]);

        // --- Then ---
        expect(have.map((h) => [h.line, h.anchor])).toEqual([
            [2, "WL-2"],
            [3, "WL-3"],
            [4, "WL-4"],
            [5, "WL-5"],
        ]);
    });

    it("reports letter suffixes once, naming every id", () => {
        // --- When ---
        const have = run("**WL-1a:** x.\n**WL-2:** y.\n**WL-2b:** z.", [
            "id-suffix",
        ]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "id-suffix",
                line: 1,
                col: 3,
                anchor: "WL-1a",
                text: "WL-1a",
            },
        ]);
        expect(have[0]?.message).toContain(
            "2 ids: WL-1a (line 1), WL-2b (line 3)",
        );
    });

    it("reports every repeat of an id", () => {
        // --- When ---
        const have = run("**WL-1:** a.\n**WL-1:** b.\n**WL-1:** c.", [
            "id-duplicate",
        ]);

        // --- Then ---
        expect(have.map((h) => h.line)).toEqual([2, 3]);
        expect(have[0]?.message).toContain("line 1");
    });
});

describe("lint term-case", () => {
    it("reports a term once, naming every capitalized line", () => {
        // --- Given ---
        const text =
            "# A\nThe Order ships.\nThe order waits.\nEach Order counts.";

        // --- When ---
        const have = run(text, ["term-case"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            { rule: "term-case", line: 2, col: 5, anchor: "A", text: "Order" },
        ]);
        expect(have[0]?.message).toContain("2 sites: lines 2, 4");
    });

    it("skips the lines before the first heading", () => {
        // --- Given ---
        const text = "| Goal | The Order ships. |\n# A\nText.";

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reports a capitalized term mid-sentence", () => {
        // --- When ---
        const have = run("The user opens the Wish List now.", ["term-case"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "term-case",
                line: 1,
                col: 20,
                anchor: "",
                text: "Wish List",
            },
        ]);
    });

    it("ignores a sentence start, a heading and a longer name", () => {
        // --- Given ---
        const text = [
            "# Wish List",
            "Wish List items stay.",
            "- Order totals.",
            "**WL-1:** Order lines stay. Gift Card rules too.",
            "The Wish List Export runs.",
            "The Summer Order runs.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("skips a term the document's glossary defines", () => {
        // --- When ---
        const have = run("# Glossary\n## Order\nDefined.\nThe Order ships.", [
            "term-case",
            "link-first-use",
        ]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("skips a term whose name holds an acronym", () => {
        // --- Given ---
        const terms = [term("ACME Store")];

        // --- When ---
        const have = lint({
            path: DOC,
            text: "Use the ACME Store here.",
            terms,
            isGlossary: () => false,
            rules: ["term-case", "link-first-use"],
        });

        // --- Then ---
        expect(have).toEqual([]);
    });
});

describe("lint link rules", () => {
    it("reports a first use that is not linked", () => {
        // --- Given ---
        const text = [
            "A wish list holds items.",
            `Each [wish list](${LINK}#Wish-List) is private.`,
        ].join("\n");

        // --- When ---
        const have = run(text, ["link-first-use", "link-repeat"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "link-first-use",
                line: 1,
                col: 3,
                anchor: "",
                text: "wish list",
            },
        ]);
        expect(have[0]?.message).toContain("line 2");
    });

    it("reports a term never linked", () => {
        // --- When ---
        const have = run("Pay with a gift card.", ["link-first-use"]);

        // --- Then ---
        expect(have.map((h) => h.text)).toEqual(["gift card"]);
        expect(have[0]?.message).toContain("never linked");
    });

    it("accepts a linked first use and reports later links", () => {
        // --- Given ---
        const text = [
            `An [order](${LINK}#Order) ships.`,
            "The order ships.",
            `Each [order](${LINK}#Order) counts.`,
        ].join("\n");

        // --- When ---
        const have = run(text, ["link-first-use", "link-repeat"]);

        // --- Then ---
        expect(brief(have)).toEqual([
            {
                rule: "link-repeat",
                line: 3,
                col: 6,
                anchor: "",
                text: `[order](${LINK}#Order)`,
            },
        ]);
    });

    it("matches the longest term first", () => {
        // --- Given ---
        const text = `Each [order line](${LINK}#Order-Line-%5BLine-Item%5D-(OL)) counts.`;

        // --- When ---
        const have = run(text, ["link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("counts a link to an entry as its use whatever the link text", () => {
        // --- When ---
        const have = run(`See [this](${LINK}#Order). Orders ship.`, [
            "link-first-use",
        ]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reports a link to the glossary page or to no entry", () => {
        // --- Given ---
        const text = `A [card](${LINK}) and [x](${LINK}#Nothing).`;

        // --- When ---
        const have = run(text, ["link-glossary-target"]);

        // --- Then ---
        expect(have.map((h) => h.text)).toEqual([
            `[card](${LINK})`,
            `[x](${LINK}#Nothing)`,
        ]);
    });

    it("ignores headings, code and comments", () => {
        // --- Given ---
        const text = [
            "# Wish list",
            "Use `order` here.",
            "> [!comment] id:1",
            "> the order",
        ].join("\n");

        // --- When ---
        const have = run(text, ["link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });
});

describe("lint", () => {
    it("runs every rule by default and sorts by position", () => {
        // --- When ---
        const have = run("The  Order ships .");

        // --- Then ---
        expect(have.map((h) => h.rule)).toEqual([
            "double-space",
            "term-case",
            "link-first-use",
            "space-before-punct",
        ]);
    });

    it("counts columns in code points", () => {
        // --- When ---
        const have = run("\u{1D538}\u{1D539}  x", ["double-space"]);

        // --- Then ---
        expect(have.map((h) => h.col)).toEqual([3]);
    });
});

describe("lint edge cases", () => {
    it("skips terms inside a link to a web page", () => {
        // --- Given ---
        const text = [
            "See [Order handling](https://example.com/x) now.",
            "And [order rules](<https://example.com/order>) too.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("finds trailing spaces in linear time", () => {
        // --- Given ---
        const text = `a${" ".repeat(200000)}b\nc `;
        const start = performance.now();

        // --- When ---
        const have = run(text, ["trailing-space"]);

        // --- Then ---
        expect(performance.now() - start).toBeLessThan(500);
        expect(have.map((h) => h.line)).toEqual([2]);
    });

    it("keeps the links of a bold label line", () => {
        // --- Given ---
        const text = [
            `**See [order](${LINK}#Order)**`,
            "The order ships.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reads a single-star bullet as no id", () => {
        // --- When ---
        const have = run("* ISO-9001: quality.", ["id-format"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("masks an HTML comment over several lines", () => {
        // --- Given ---
        const text = ["a <!-- start", "the  Order note", "end --> b  c"].join(
            "\n",
        );

        // --- When ---
        const have = run(text);

        // --- Then ---
        expect(have.map((h) => [h.rule, h.line])).toEqual([
            ["double-space", 3],
        ]);
    });
});

describe("lint false-hit guards", () => {
    it("skips a quoted term", () => {
        // --- When ---
        const have = run(
            'Use the term "Order" here and the \u{201c}Gift Card\u{201d} label.',
            ["term-case", "link-first-use"],
        );

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("skips terms inside a link to another page or entry", () => {
        // --- Given ---
        const text = [
            "See [Order handling](other.md) now.",
            `An [order status](${LINK}#Wish-List) here.`,
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have.map((h) => h.text)).toEqual([]);
    });

    it("skips terms inside a link with escaped brackets", () => {
        // --- Given ---
        const text = "# A\n\nSee [the \\[Order\\] page](other.md) now.";

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("skips images, autolinks and bare URLs", () => {
        // --- Given ---
        const text = [
            "![Order screen](_assets/order.png)",
            "Go to https://example.com/order/list now.",
            "See <https://example.com/order> too.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("skips parts of compound words", () => {
        // --- When ---
        const have = run("A pre-order and order_id and wish-list-x.", [
            "link-first-use",
        ]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("treats cell starts, breaks, callout titles and task boxes as sentence starts", () => {
        // --- Given ---
        const text = [
            "# A",
            "| Order | x |",
            "| x | First.<br>Order ships |",
            "| **Order** | y |",
            "> [!EXPAND] Order details",
            "- [ ] Order is shipped",
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reads bold label lines under a glossary heading as local terms", () => {
        // --- Given ---
        const text = [
            "# Glossary",
            "**Order**",
            "A local order.",
            "# Scope",
            "The Order ships.",
            "**Wish List Total**",
        ].join("\n");

        // --- When ---
        const have = run(text, ["term-case", "link-first-use"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("parses a long heading in linear time", () => {
        // --- Given ---
        const text = `# a${" ".repeat(20000)}b\n# C# `;
        const start = performance.now();

        // --- When ---
        const have = scanLines(text).map((l) => l.anchor);

        // --- Then ---
        expect(performance.now() - start).toBeLessThan(500);
        expect(have[1]).toBe("C#");
    });

    it("keeps a fence open until a fence as long as its opener", () => {
        // --- When ---
        const have = run("````\n```\nThe  x\n````\nok", ["double-space"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("reads front matter after a byte-order mark", () => {
        // --- When ---
        const have = run("\u{FEFF}---\ntitle:  x\n---\nok", ["double-space"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("keeps masking code after an unclosed %%", () => {
        // --- When ---
        const have = maskCode("100%% then `a  b` here");

        // --- Then ---
        expect(have).toBe("100%% then        here");
    });

    it("masks many unclosed HTML comment openers in linear time", () => {
        // --- Given ---
        const line = `${"<!-- ".repeat(50000)}\`a  b\``;
        const start = performance.now();

        // --- When ---
        const have = maskCode(line);

        // --- Then ---
        expect(performance.now() - start).toBeLessThan(500);
        expect(have.endsWith("      ")).toBe(true);
    });

    it("masks unclosed backtick runs of many lengths in linear time", () => {
        // --- Given ---
        const runs = Array.from({ length: 2000 }, (_, i) => "`".repeat(i + 2));
        const line = `${runs.join("a")}a\`b  c\``;
        const start = performance.now();

        // --- When ---
        const have = maskCode(line);

        // --- Then ---
        expect(performance.now() - start).toBeLessThan(500);
        expect(have.endsWith("      ")).toBe(true);
    });

    it("blanks HTML comments", () => {
        // --- When ---
        const have = maskCode("a <!-- x  y --> b");

        // --- Then ---
        expect(have).toBe(`a ${" ".repeat(13)} b`);
    });

    it("reads a plain id line only as part of a series", () => {
        // --- Given ---
        const text = [
            "UTF-8: encoding.",
            "UTF-8: encoding.",
            "SC-1: First scope item.",
            "SC-2: Second scope item.",
        ].join("\n");

        // --- When ---
        const have = run(text, ["id-format", "id-duplicate"]);

        // --- Then ---
        expect(have.map((h) => [h.rule, h.line])).toEqual([
            ["id-format", 3],
            ["id-format", 4],
        ]);
    });

    it("reports a repeated link with its whole markup", () => {
        // --- Given ---
        const text = `An [order](${LINK}#Order) and [order](${LINK}#Order).`;

        // --- When ---
        const have = run(text, ["link-repeat"]);

        // --- Then ---
        expect(have.map((h) => h.text)).toEqual([`[order](${LINK}#Order)`]);
    });

    it("names the defining document in a term-case hit", () => {
        // --- When ---
        const have = run("# A\nThe Order ships.", ["term-case"]);

        // --- Then ---
        expect(have[0]?.message).toContain(`defined in ${GLOSSARY}`);
    });

    it("reads a link with a title", () => {
        // --- When ---
        const have = findLinks('[x](y.md "Order rules") z');

        // --- Then ---
        expect(have.map((l) => [l.target, l.end])).toEqual([["y.md", 23]]);
    });

    it("ignores two spaces after a list marker", () => {
        // --- When ---
        const have = run("-  item\n1.  item", ["double-space"]);

        // --- Then ---
        expect(have).toEqual([]);
    });

    it("stays fast on huge lines", () => {
        // --- Given ---
        const lines = [
            "x  ".repeat(30000),
            "the order ".repeat(15000),
            "<b ".repeat(50000),
            "[".repeat(50000),
        ];
        const start = performance.now();

        // --- When ---
        for (const l of lines) run(l);

        // --- Then ---
        expect(performance.now() - start).toBeLessThan(5000);
    });
});
