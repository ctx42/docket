// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The conflict card: in Live Preview each conflict block a pull left in a note
// is drawn as a card instead of its git markers. The card shows the base
// ("Before"), the user's side, and Confluence's side, each marked word by word
// against the base, and resolves the block in one click. DOM glue only: which
// blocks show and the text a pick writes come from conflict-state.ts and core.

import type { Extension } from "@codemirror/state";
import {
    Decoration,
    type DecorationSet,
    EditorView,
    WidgetType,
} from "@codemirror/view";
import { type Pick, resolveConflict } from "@docket/core";
import { editorLivePreviewField, setIcon } from "obsidian";
import {
    type Card,
    type ConflictView,
    conflictState,
    editByHand,
    toggleBefore,
} from "./conflict-state.ts";
import {
    compareURL,
    remoteNote,
    rowRuns,
    type Sentence,
    sideRows,
} from "./conflict-text.ts";

/**
 * ConflictCard draws one conflict block. It finds its block again by number
 * on a click, as the text may have moved since it was drawn.
 *
 * UX: never offer "Use both" when the two sides do not merge cleanly, and
 * never tell the sides apart by red against green.
 */
class ConflictCard extends WidgetType {
    constructor(
        private readonly card: Card,
        private readonly total: number,
        private readonly before: boolean,
    ) {
        super();
    }

    override eq(other: ConflictCard): boolean {
        const a = this.card;
        const b = other.card;
        return (
            a.n === b.n &&
            a.local === b.local &&
            a.base === b.base &&
            a.remote === b.remote &&
            a.remoteLabel === b.remoteLabel &&
            a.baseLabel === b.baseLabel &&
            this.total === other.total &&
            this.before === other.before
        );
    }

    toDOM(view: EditorView): HTMLElement {
        const c = this.card;
        const root = createDiv({ cls: "docket-conflict" });
        const text = view.state.doc.toString();
        const head = cardHead(root, c, this.total);
        if (c.base !== null) {
            const tog = head.createDiv({ cls: "docket-conflict-toggle" });
            tog.createSpan({ text: "Before" });
            const sw = tog.createDiv({
                cls: `checkbox-container${this.before ? " is-enabled" : ""}`,
            });
            sw.setAttr("aria-label", "Show the text before both edits");
            tog.addEventListener("click", () =>
                view.dispatch({ effects: toggleBefore.of(null) }),
            );
        }
        this.arrow(head, view, "chevron-up", c.n - 1, "Previous conflict");
        this.arrow(head, view, "chevron-down", c.n + 1, "Next conflict");
        cardRows(root, c, this.before, text);

        const foot = root.createDiv({ cls: "docket-conflict-foot" });
        this.button(foot, view, "Keep yours", "check", "local", false);
        this.button(foot, view, "Take Confluence", null, "remote", false);
        if (resolveConflict(text, c, "both") !== null) {
            this.button(foot, view, "Use both", "git-merge", "both", true);
            foot.createSpan({
                cls: "docket-conflict-hint",
                text: "The two edits do not touch.",
            });
        } else {
            const hand = foot.createEl("button", {
                cls: "docket-conflict-hand",
            });
            setIcon(hand.createSpan(), "pencil");
            hand.createSpan({ text: "Edit by hand" });
            hand.addEventListener("click", () => {
                const at = find(view, c.n);
                if (at === undefined) return;
                view.dispatch({
                    effects: editByHand.of(at.from),
                    selection: { anchor: at.from + at.localLabel.length + 9 },
                });
                view.focus();
            });
        }
        return root;
    }

    override ignoreEvent(): boolean {
        return true;
    }

    /** arrow adds an icon that scrolls to conflict `to`; faint when there is none. */
    private arrow(
        head: HTMLElement,
        view: EditorView,
        icon: string,
        to: number,
        label: string,
    ): void {
        const el = head.createDiv({
            cls: "clickable-icon docket-conflict-step",
        });
        setIcon(el, icon);
        el.setAttr("aria-label", label);
        if (to < 1 || to > this.total) {
            el.addClass("is-disabled");
            return;
        }
        el.addEventListener("click", () => {
            const at = parseAt(view, to);
            if (at === undefined) return;
            view.dispatch({
                effects: EditorView.scrollIntoView(at, { y: "center" }),
            });
        });
    }

    /** button adds a button that resolves the block with `pick`. */
    private button(
        foot: HTMLElement,
        view: EditorView,
        label: string,
        icon: string | null,
        pick: Pick,
        cta: boolean,
    ): void {
        const el = foot.createEl("button", { cls: cta ? "mod-cta" : "" });
        if (icon !== null) setIcon(el.createSpan(), icon);
        el.createSpan({ text: label });
        el.addEventListener("click", () => {
            const at = find(view, this.card.n);
            if (at === undefined) return;
            const r = resolveConflict(view.state.doc.toString(), at, pick);
            if (r === null) return;
            view.dispatch({ changes: r });
        });
    }
}

/**
 * readingCard draws a conflict block in Reading view: the same header and
 * rows as the editor card, Before always shown, and a hint in place of the
 * buttons, as Reading view cannot change the note.
 */
export function readingCard(
    parent: HTMLElement,
    card: Card,
    total: number,
    text: string,
): void {
    const root = parent.createDiv({ cls: "docket-conflict is-reading" });
    cardHead(root, card, total);
    cardRows(root, card, true, text);
    const foot = root.createDiv({ cls: "docket-conflict-foot" });
    setIcon(foot.createSpan({ cls: "docket-conflict-hint" }), "pencil");
    foot.createSpan({
        cls: "docket-conflict-hint",
        text: "Switch to editing (Ctrl+E) to resolve.",
    });
}

/** cardHead adds the header shared by both cards and returns it. */
function cardHead(root: HTMLElement, c: Card, total: number): HTMLElement {
    const head = root.createDiv({ cls: "docket-conflict-head" });
    setIcon(head.createSpan({ cls: "docket-conflict-icon" }), "alert-triangle");
    head.createSpan({
        cls: "docket-conflict-title",
        text: `Conflict ${c.n} of ${total}`,
    });
    const id = blockId(c.base ?? c.local) ?? blockId(c.remote);
    head.createSpan({
        cls: "docket-conflict-sub",
        text: `${id === null ? "" : `${id} · `}changed on both sides`,
    });
    head.createSpan({ cls: "docket-conflict-gap" });
    return head;
}

/**
 * cardRows adds the Before (when asked and known), Yours, and Confluence rows;
 * the Confluence row names who changed the block and links Confluence's
 * compare of the versions. `text` is the whole note.
 */
function cardRows(
    root: HTMLElement,
    c: Card,
    before: boolean,
    text: string,
): void {
    if (c.base !== null && before) {
        row(root, "is-base", "Before", baseNote(c.baseLabel), [
            { runs: rowRuns(null, c.base), changed: false },
        ]);
    }
    const sides = sideRows(c.base, c.local, c.remote);
    row(root, "is-yours", "Yours", "not pushed", sides.yours);
    const remote = remoteNote(c.remoteLabel);
    const side = row(root, "is-remote", remote.who, remote.note, sides.remote);
    if (remote.title !== "") side.setAttr("title", remote.title);
    const url = compareURL(text, c.baseLabel, c.remoteLabel);
    if (url !== null) {
        side.createEl("a", {
            cls: "docket-conflict-compare",
            text: "Compare",
            href: url,
            attr: {
                target: "_blank",
                rel: "noopener",
                title: "Compare the two versions in Confluence",
            },
        });
    }
}

/** find returns the card numbered `n` in the view's current text. */
function find(view: EditorView, n: number): Card | undefined {
    return view.state.field(conflictState).cards.find((c) => c.n === n);
}

/** parseAt returns where block `n` starts, hand-edited blocks included. */
function parseAt(view: EditorView, n: number): number | undefined {
    return view.state.field(conflictState).starts[n - 1];
}

/**
 * row adds one version row: who and when on the left, the marked text on the
 * right, each changed sentence tinted. It returns the left column.
 */
function row(
    root: HTMLElement,
    cls: string,
    who: string,
    note: string,
    text: Sentence[],
): HTMLElement {
    const el = root.createDiv({ cls: `docket-conflict-row ${cls}` });
    const side = el.createDiv({ cls: "docket-conflict-who" });
    side.createEl("b", { text: who });
    if (note !== "") side.createSpan({ text: note });
    const body = el.createDiv({ cls: "docket-conflict-text" });
    for (const s of text) {
        const into = s.changed
            ? body.createSpan({ cls: "docket-conflict-sentence" })
            : body;
        for (const r of s.runs) {
            if (r.kind === "same" && r.style === "") {
                into.appendText(r.text);
                continue;
            }
            const el = into.createEl(TAGS[r.style] ?? "span", {
                text: r.text,
            });
            if (r.style === "l") el.addClass("docket-conflict-link");
            if (r.kind !== "same") el.addClass(`is-${r.kind}`);
        }
    }
    if (text.every((s) => s.runs.every((r) => r.kind === "del"))) {
        body.createSpan({ cls: "docket-conflict-empty", text: "(removed)" });
    }
    return side;
}

/** TAGS is the element each inline style of a row is drawn with. */
const TAGS: Record<string, "strong" | "em" | "code" | "span"> = {
    b: "strong",
    i: "em",
    c: "code",
};

/** blockId returns a requirement id such as `ACT-31` that opens `text`, if any. */
function blockId(text: string): string | null {
    return /^\**([A-Z][A-Z0-9]*-\d+)\b/.exec(text)?.[1] ?? null;
}

/** baseNote names the base version from its marker label ("base (v43)"). */
function baseNote(label: string | null): string {
    const v = /\b(v\d+)\b/.exec(label ?? "")?.[1];
    return v === undefined ? "last pull" : `${v} · last pull`;
}

/** cards builds the card decorations of a state, in Live Preview only. */
function cards(live: boolean, view: ConflictView): DecorationSet {
    if (!live || view.cards.length === 0) return Decoration.none;
    return Decoration.set(
        view.cards.map((c) =>
            Decoration.replace({
                widget: new ConflictCard(c, view.total, view.before),
                block: true,
            }).range(c.from, c.to),
        ),
    );
}

/**
 * conflictCards draws each conflict block of a note as a card in Live
 * Preview; Source mode keeps the raw markers.
 */
export const conflictCards: Extension = [
    conflictState,
    EditorView.decorations.compute(
        [conflictState, editorLivePreviewField],
        (state) =>
            cards(
                state.field(editorLivePreviewField, false) ?? false,
                state.field(conflictState),
            ),
    ),
];
