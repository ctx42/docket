// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { type RedrawLeaf, redrawLeaf } from "../../src/ui/redraw.ts";

/** textView is a view holding text, like a note or a drawing. */
function textView(log: string[], fail = false): object {
    return {
        getViewData: () => "text",
        save: async () => {
            if (fail) throw new Error("disk full");
            log.push("save");
        },
    };
}

/** fakeLeaf records each call a redraw makes on a tab showing view. */
function fakeLeaf(log: string[], view: object, rebuild: boolean): RedrawLeaf {
    const state = { type: "markdown", state: { file: "a.md" } };
    const leaf: RedrawLeaf = {
        view,
        getViewState: () => state,
        setViewState: async (s, e) => {
            log.push(`set ${JSON.stringify(s)} ${JSON.stringify(e)}`);
        },
        getEphemeralState: () => ({ scroll: 12, cursor: 3 }),
        setEphemeralState: (e) => {
            log.push(`ephemeral ${JSON.stringify(e)}`);
        },
    };
    if (rebuild) {
        leaf.rebuildView = async () => {
            log.push("rebuild");
        };
    }
    return leaf;
}

describe("redrawLeaf", () => {
    it("saves a text view, rebuilds the tab, and restores its scroll", async () => {
        const log: string[] = [];
        const leaf = fakeLeaf(log, textView(log), true);

        await redrawLeaf(leaf);

        const want = ["save", "rebuild", 'ephemeral {"scroll":12,"cursor":3}'];
        expect(log).toEqual(want);
    });

    it("rebuilds a tab holding no text without a save", async () => {
        const log: string[] = [];
        const leaf = fakeLeaf(
            log,
            { save: async () => log.push("save") },
            true,
        );

        await redrawLeaf(leaf);

        const want = ["rebuild", 'ephemeral {"scroll":12,"cursor":3}'];
        expect(log).toEqual(want);
    });

    it("empties and reopens the tab when rebuildView is missing", async () => {
        const log: string[] = [];
        const leaf = fakeLeaf(log, textView(log), false);

        await redrawLeaf(leaf);

        expect(log).toEqual([
            "save",
            'set {"type":"empty"} undefined',
            'set {"type":"markdown","state":{"file":"a.md"}} {"scroll":12,"cursor":3}',
            'ephemeral {"scroll":12,"cursor":3}',
        ]);
    });

    it("leaves the tab as it is when the save fails", async () => {
        const log: string[] = [];
        const leaf = fakeLeaf(log, textView(log, true), true);

        const have = redrawLeaf(leaf);

        await expect(have).rejects.toThrow("disk full");
        expect(log).toEqual([]);
    });
});
