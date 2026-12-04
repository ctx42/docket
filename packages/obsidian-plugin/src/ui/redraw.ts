// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import type { ViewState } from "obsidian";

/**
 * RedrawLeaf is the part of a WorkspaceLeaf that redrawLeaf uses.
 * rebuildView is Obsidian's own rebuild; the public typings lack it, so it
 * is optional and redrawLeaf has a fallback.
 */
export interface RedrawLeaf {
    view: unknown;
    getViewState(): ViewState;
    setViewState(state: ViewState, eState?: unknown): Promise<void>;
    getEphemeralState(): unknown;
    setEphemeralState(state: unknown): void;
    rebuildView?: () => Promise<void>;
}

/**
 * redrawLeaf renders a tab again, as closing and reopening it would, so
 * every embedded image loads again from disk. A view holding text (a note,
 * an Excalidraw drawing) is saved first, so no unsaved edit is lost; when
 * the save fails, the tab is left as it is. The scroll position and the
 * selection are kept.
 */
export async function redrawLeaf(leaf: RedrawLeaf): Promise<void> {
    await saveText(leaf.view);
    const state = leaf.getViewState();
    const eState = leaf.getEphemeralState();
    if (leaf.rebuildView !== undefined) {
        await leaf.rebuildView();
    } else {
        await leaf.setViewState({ type: "empty" });
        await leaf.setViewState(state, eState);
    }
    leaf.setEphemeralState(eState);
}

/** TextView is the part of Obsidian's TextFileView that saveText uses. */
interface TextView {
    getViewData(): string;
    save(): Promise<void>;
}

/**
 * saveText saves a view that holds text: Obsidian's TextFileView, which
 * MarkdownView and the Excalidraw view extend. Other views (an image, a
 * PDF) hold nothing to save.
 */
async function saveText(view: unknown): Promise<void> {
    if (isTextView(view)) await view.save();
}

/** isTextView reports whether view has a TextFileView's save and data. */
function isTextView(view: unknown): view is TextView {
    if (typeof view !== "object" || view === null) return false;
    const v = view as Partial<Record<keyof TextView, unknown>>;
    return typeof v.getViewData === "function" && typeof v.save === "function";
}
