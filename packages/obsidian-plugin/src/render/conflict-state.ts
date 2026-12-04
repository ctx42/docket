// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The editor state behind the conflict cards (conflict-card.ts): the conflict
// blocks a pull left in the note, which of them show as cards, and whether the
// cards show the base. Pure CodeMirror state, so tests drive it without a DOM.

import { StateEffect, StateField } from "@codemirror/state";
import { type Conflict, parseConflicts } from "@docket/core";

/** Card is a conflict block shown as a card, numbered from 1 in the note. */
export interface Card extends Conflict {
    n: number;
}

/** ConflictView is what the cards of a note show. */
export interface ConflictView {
    /** The blocks shown as cards, in note order. */
    cards: Card[];
    /** The number of conflict blocks in the note, hand-edited ones included. */
    total: number;
    /** Start offsets of every conflict block, hand-edited ones included. */
    starts: number[];
    /** Whether the cards show the base ("Before") row. */
    before: boolean;
    /** Start offsets of the blocks the user chose to edit by hand. */
    raw: number[];
}

/** editByHand hides the card of the block starting at the given offset. */
export const editByHand = StateEffect.define<number>();

/** toggleBefore shows or hides the base row of every card. */
export const toggleBefore = StateEffect.define<null>();

/** conflictState tracks the conflict blocks of the note and their cards. */
export const conflictState = StateField.define<ConflictView>({
    create(state) {
        return view(state.doc.toString(), [], true);
    },
    update(value, tr) {
        let raw = value.raw;
        let before = value.before;
        let changed = tr.docChanged;
        if (tr.docChanged) {
            raw = raw.map((p) => tr.changes.mapPos(p, 1));
        }
        for (const e of tr.effects) {
            if (e.is(editByHand)) {
                raw = [...raw, e.value];
                changed = true;
            } else if (e.is(toggleBefore)) {
                before = !before;
                changed = true;
            }
        }
        if (!changed) return value;
        return view(tr.state.doc.toString(), raw, before);
    },
});

/** view reads the blocks of `text` and keeps the hand-edited ones that remain. */
function view(text: string, raw: number[], before: boolean): ConflictView {
    const all = text.includes("<<<<<<<") ? parseConflicts(text) : [];
    const starts = new Set(all.map((c) => c.from));
    const kept = raw.filter((p) => starts.has(p));
    const cards = all
        .map((c, i) => ({ ...c, n: i + 1 }))
        .filter((c) => !kept.includes(c.from));
    return {
        cards,
        total: all.length,
        starts: all.map((c) => c.from),
        before,
        raw: kept,
    };
}
