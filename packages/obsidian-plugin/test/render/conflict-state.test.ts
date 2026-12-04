// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
    conflictState,
    editByHand,
    toggleBefore,
} from "../../src/render/conflict-state.ts";

const BLOCK = "<<<<<<< l\nmine\n||||||| b\nold\n=======\ntheirs\n>>>>>>> r";
const DOC = `a
${BLOCK}
b
${BLOCK}
c`;

/** shown returns the start offsets of the blocks that show as cards. */
function shown(state: EditorState): number[] {
    return state.field(conflictState).cards.map((c) => c.from);
}

describe("conflictState", () => {
    const start = EditorState.create({ doc: DOC, extensions: [conflictState] });
    const first = 2;
    const second = 2 + BLOCK.length + 3;

    it("shows a card for every conflict block", () => {
        expect(shown(start)).toEqual([first, second]);
        expect(start.field(conflictState).total).toBe(2);
    });

    it("shows no card in a note without conflicts", () => {
        const s = EditorState.create({
            doc: "Title\n=======\ntext",
            extensions: [conflictState],
        });

        expect(shown(s)).toEqual([]);
    });

    it("hides the card of a block the user edits by hand", () => {
        const s = start.update({ effects: editByHand.of(first) }).state;

        expect(shown(s)).toEqual([second]);
        expect(s.field(conflictState).total).toBe(2);
        expect(s.field(conflictState).starts).toEqual([first, second]);
    });

    it("keeps a hand-edited block hidden while text moves it", () => {
        const s = start
            .update({ effects: editByHand.of(second) })
            .state.update({ changes: { from: 0, insert: "new\n" } }).state;

        expect(shown(s)).toEqual([first + 4]);
    });

    it("counts a block once it is resolved", () => {
        const s = start.update({
            changes: { from: first, to: first + BLOCK.length, insert: "mine" },
        }).state;

        expect(shown(s)).toEqual([second - BLOCK.length + 4]);
        expect(s.field(conflictState).total).toBe(1);
    });

    it("shows the base by default and toggles it", () => {
        expect(start.field(conflictState).before).toBe(true);

        const s = start.update({ effects: toggleBefore.of(null) }).state;

        expect(s.field(conflictState).before).toBe(false);
    });
});
