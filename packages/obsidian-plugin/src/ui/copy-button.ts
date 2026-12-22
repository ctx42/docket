// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The copy icon of a problem row (the Last run tree, its error banner, the
// push review) and the disk path its text starts with. DOM shell.

import { type App, FileSystemAdapter, setIcon } from "obsidian";
import { copyText } from "./menus.ts";

/**
 * copyButton appends the icon that copies a row's text for a bug report;
 * `text` is read on click. UX: in the panel, CSS keeps it hidden until the row
 * is hovered, with visibility so the row does not shift; the click does not
 * reach the row.
 */
export function copyButton(
    parent: HTMLElement,
    label: string,
    text: string | (() => string),
): void {
    const btn = parent.createDiv({ cls: "docket-run-acts" }).createDiv({
        cls: "clickable-icon docket-icon-btn",
        attr: { "aria-label": label },
    });
    setIcon(btn, "copy");
    btn.onclick = (e) => {
        e.stopPropagation();
        copyText(typeof text === "string" ? text : text(), "text");
    };
}

/** fullPath turns a vault path into its path on disk, when the vault has one. */
export function fullPath(app: App, path: string): string {
    const adapter = app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return path;
    return `${adapter.getBasePath().replace(/\/+$/, "")}/${path}`;
}
