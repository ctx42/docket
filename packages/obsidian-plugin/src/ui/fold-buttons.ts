// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The expand-all / collapse-all pair of a folder tree row (the Last run tree,
// the Git tab's change tree). DOM shell.

import { setIcon } from "obsidian";

/**
 * foldButtons appends the hover pair that opens or closes a folder and all
 * under it; `set` gets true to open. UX: never show the pair at rest or hide
 * it with display, which shifts the row; CSS keeps it hidden until the row is
 * hovered.
 */
export function foldButtons(
    parent: HTMLElement,
    expand: string,
    collapse: string,
    set: (open: boolean) => void,
): void {
    const acts = parent.createDiv({ cls: "docket-run-acts" });
    const button = (icon: string, label: string, open: boolean): void => {
        const btn = acts.createDiv({
            cls: "clickable-icon docket-icon-btn",
            attr: { "aria-label": label },
        });
        setIcon(btn, icon);
        btn.onclick = (e) => {
            e.stopPropagation();
            set(open);
        };
    };
    button("chevrons-up-down", expand, true);
    button("chevrons-down-up", collapse, false);
}
