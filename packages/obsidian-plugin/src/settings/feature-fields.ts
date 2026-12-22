// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The "Server features" part of the settings tab's MCP section: one field per
// feature key of project-config.md, saved when it is left, and Detect, whose
// findings are written only on Apply. DOM glue; the values, checks, and
// proposals are ../mcp/feature-edit.ts.

import { NodeDocFs } from "@docket/docserver-node";
import { type App, Notice, Setting, type TextComponent } from "obsidian";
import { DEFAULT_CONFIG_PATH } from "../mcp/config.ts";
import {
    checkFeature,
    editKey,
    FEATURE_KEYS,
    type FeatureValue,
    fieldText,
    type Proposal,
    parseField,
    propose,
} from "../mcp/feature-edit.ts";
import { type FeatureKey, keyValue } from "../mcp/feature-keys.ts";
import { vaultBasePath } from "./fields.ts";
import { errorMessage } from "./tab-model.ts";

/** LABELS are each key's field name and description. */
const LABELS: Record<FeatureKey, { name: string; desc: string }> = {
    initiatives: {
        name: "Drafts folder",
        desc: "Folder whose documents get no rank and never fill a gap (initiatives).",
    },
    glossary: {
        name: "Glossary",
        desc: "Markdown file or folder of glossary terms.",
    },
    gaps: {
        name: "Gap folder",
        desc: "Folder for documentation gaps, outside every source.",
    },
    precedence: {
        name: "Trust order",
        desc: "Folders inside the sources, most trusted first, comma-separated.",
    },
};

/**
 * Field is one drawn key: its input, and the text saved or being saved;
 * undefined after a refusal, so leaving the field tries again.
 */
interface Field {
    text: TextComponent;
    errorEl: HTMLElement;
    settled: string | undefined;
}

export class FeatureFields {
    private readonly fields = new Map<FeatureKey, Field>();
    private proposalEl: HTMLElement | null = null;
    /** queue runs the writes one after another, each on the last one's note. */
    private queue: Promise<void> = Promise.resolve();
    /** closed is set once the tab closed, when a field can show no error. */
    private closed = false;

    constructor(private readonly app: App) {}

    /** render draws the heading, the proposal's place, and the fields. */
    render(el: HTMLElement): void {
        this.closed = false;
        this.fields.clear();
        new Setting(el)
            .setName("Server features")
            .setHeading()
            .setDesc(
                "Paths the doc server uses for its glossary, gap, and trust tools, kept in project-config.md. Each field is saved when you leave it, and a running server restarts.",
            )
            .addButton((b) =>
                b
                    .setButtonText("Detect")
                    .setTooltip("Look for these paths in the vault")
                    .onClick(() => this.detect()),
            );
        this.proposalEl = el.createDiv();
        for (const key of FEATURE_KEYS) this.field(el, key);
        void this.load();
    }

    /** close saves a field still being edited when the tab closes. */
    close(): void {
        for (const key of this.fields.keys()) this.commit(key);
        this.closed = true;
    }

    private field(el: HTMLElement, key: FeatureKey): void {
        const row = new Setting(el)
            .setName(LABELS[key].name)
            .setDesc(LABELS[key].desc);
        const errorEl = row.infoEl.createDiv({ cls: "docket-field-error" });
        errorEl.hide();
        row.addText((text) => {
            this.fields.set(key, { text, errorEl, settled: "" });
            text.inputEl.addEventListener("blur", () => this.commit(key));
            text.inputEl.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter" && !ev.isComposing) this.commit(key);
            });
        });
    }

    /** load fills the fields from the config note. */
    private async load(): Promise<void> {
        const file = this.app.vault.getFileByPath(DEFAULT_CONFIG_PATH);
        if (file === null) return;
        const note = await this.app.vault.read(file);
        for (const [key, field] of this.fields) {
            // Text typed while the note was read stays.
            if (field.text.getValue() !== field.settled) continue;
            this.show(key, fieldText(keyValue(note, key)));
        }
    }

    /** show puts text into key's field as its saved value. */
    private show(key: FeatureKey, text: string): void {
        const field = this.fields.get(key);
        if (field === undefined) return;
        field.settled = text;
        field.text.setValue(text);
        this.fail(field, undefined);
    }

    /** fail shows error under the field, or clears it when undefined. */
    private fail(field: Field, error: string | undefined): void {
        field.text.inputEl.toggleClass("is-invalid", error !== undefined);
        field.errorEl.setText(error === undefined ? "" : `Not saved: ${error}`);
        field.errorEl.toggle(error !== undefined);
    }

    /** commit saves key's field when its text changed since the last time. */
    private commit(key: FeatureKey): void {
        const field = this.fields.get(key);
        if (field === undefined) return;
        const raw = field.text.getValue();
        if (raw === field.settled) return;
        field.settled = raw;
        this.queue = this.queue.then(async () => {
            const error = await this.write([[key, parseField(key, raw)]]);
            // A later edit of the field reports its own outcome.
            if (field.settled === raw) {
                this.fail(field, error);
                if (error !== undefined) field.settled = undefined;
            }
            if (error !== undefined && this.closed) {
                new Notice(`docket: ${LABELS[key].name} not saved: ${error}`);
            }
        });
    }

    /**
     * write sets the values in the config note at once, or returns why it
     * wrote none of them. The controller restarts a running server on it.
     */
    private async write(
        values: readonly [FeatureKey, FeatureValue][],
    ): Promise<string | undefined> {
        const { vault } = this.app;
        const file = vault.getFileByPath(DEFAULT_CONFIG_PATH);
        if (file === null)
            return `no ${DEFAULT_CONFIG_PATH}; turn on the server first`;
        const apply = (note: string) =>
            values.reduce((t, [key, v]) => editKey(t, key, v), note);
        try {
            const before = await vault.read(file);
            const next = apply(before);
            if (next === before) return undefined;
            const base = vaultBasePath(this.app);
            for (const [key, value] of values) {
                const error = await checkFeature(
                    new NodeDocFs(),
                    base,
                    next,
                    key,
                    value,
                );
                if (error !== undefined) return error;
            }
            await vault.process(file, apply);
            return undefined;
        } catch (err) {
            return errorMessage(err);
        }
    }

    /** detect shows what the vault's files suggest; it writes nothing. */
    private async detect(): Promise<void> {
        const { vault } = this.app;
        // Leaving a field to click Detect saves it first.
        await this.queue;
        const file = vault.getFileByPath(DEFAULT_CONFIG_PATH);
        if (file === null) {
            new Notice(
                `docket: no ${DEFAULT_CONFIG_PATH}; turn on the server first.`,
            );
            return;
        }
        try {
            const found = await propose(
                new NodeDocFs(),
                vaultBasePath(this.app),
                await vault.read(file),
                vault.getMarkdownFiles().map((m) => m.path),
            );
            this.proposal(found);
        } catch (err) {
            new Notice(`docket: detect failed: ${errorMessage(err)}`);
        }
    }

    /** proposal draws what Detect found, with Apply and Cancel. */
    private proposal({ changes, skipped }: Proposal): void {
        const box = this.proposalEl;
        if (box === null) return;
        const clear = () => {
            box.empty();
            box.removeClass("docket-proposal");
        };
        clear();
        box.addClass("docket-proposal");
        box.createDiv({
            cls: "docket-proposal-title",
            text:
                changes.length === 0
                    ? "Detect found nothing to change."
                    : "Detect found these values. Nothing is saved until you apply them.",
        });
        const list = box.createDiv({ cls: "docket-proposal-list" });
        for (const { key, from, to } of changes) {
            list.createSpan({ text: LABELS[key].name });
            const value = list.createSpan();
            value.createSpan({
                cls: "docket-muted",
                text: `${from || "not set"} → `,
            });
            value.createSpan({ text: to });
        }
        for (const { key, reason } of skipped) {
            list.createSpan({ cls: "docket-muted", text: LABELS[key].name });
            list.createSpan({ cls: "docket-muted", text: `left: ${reason}` });
        }
        const errorEl = box.createDiv({ cls: "docket-field-error" });
        errorEl.hide();
        const actions = new Setting(box).addButton((b) =>
            b
                .setButtonText(changes.length === 0 ? "Close" : "Cancel")
                .onClick(clear),
        );
        if (changes.length === 0) return;
        actions.addButton((b) =>
            b
                .setButtonText("Apply")
                .setCta()
                .onClick(async () => {
                    b.setDisabled(true);
                    await this.queue;
                    const error = await this.write(
                        changes.map(({ key, to }) => [
                            key,
                            parseField(key, to),
                        ]),
                    );
                    if (error !== undefined) {
                        errorEl.setText(`Not saved: ${error}`);
                        errorEl.show();
                        b.setDisabled(false);
                        return;
                    }
                    for (const { key, to } of changes) this.show(key, to);
                    clear();
                }),
        );
    }
}
