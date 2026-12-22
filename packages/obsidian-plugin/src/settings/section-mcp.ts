// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The settings tab's MCP server section: this device's switch for the doc
// server, the shared config path, and the URL read from that config — reread
// whenever a server start settles, since a start may write the config. DOM
// glue; the config read is ../mcp/config.ts.

import { NodeDocFs } from "@docket/docserver-node";
import { Setting, type TextComponent } from "obsidian";
import { DEFAULT_CONFIG_PATH, readMcpConfig } from "../mcp/config.ts";
import { rereadsConfig } from "../mcp/status.ts";
import { type Debounced, debounce } from "./debounce.ts";
import { FeatureFields } from "./feature-fields.ts";
import { type SettingsCtx, vaultBasePath } from "./fields.ts";

export class McpSection {
    private url: { setting: Setting; text: TextComponent } | null = null;
    /** reads numbers URL reads so only the latest one is shown. */
    private reads = 0;
    /** refreshSoon rereads the server config once typing pauses. */
    private readonly refreshSoon: Debounced<[]>;
    /** unwatch stops following the server's state; set while drawn. */
    private unwatch: (() => void) | null = null;
    /** features is the part that edits the config's feature keys. */
    private readonly features: FeatureFields;

    constructor(
        private readonly ctx: SettingsCtx,
        delayMs: number,
    ) {
        this.refreshSoon = debounce(() => {
            void this.refresh();
        }, delayMs);
        this.features = new FeatureFields(ctx.app);
    }

    /** render draws the section into `el`. */
    render(el: HTMLElement): void {
        const { plugin } = this.ctx;

        new Setting(el).setName("MCP server").setHeading();

        new Setting(el)
            .setName("Run the doc server")
            .setDesc(
                "Serve the documentation the vault root's project-config.md names to MCP clients such as Claude Code. Applies to this device.",
            )
            .addToggle((t) =>
                t
                    .setValue(plugin.mcpEnabled)
                    .onChange((v) => plugin.setMcpEnabled(v)),
            );

        const urlSetting = new Setting(el).setName("URL");
        urlSetting.addText((t) => {
            t.inputEl.readOnly = true;
            this.url = { setting: urlSetting, text: t };
        });
        void this.refresh();
        this.unwatch?.();
        let prev = plugin.mcp.state;
        this.unwatch = plugin.mcp.subscribe((next) => {
            if (rereadsConfig(prev, next)) void this.refresh();
            prev = next;
        });
        this.features.render(el);
    }

    /**
     * cancel saves a feature field left open, drops a pending config reread,
     * and stops following the server.
     */
    cancel(): void {
        this.features.close();
        this.refreshSoon.cancel();
        this.unwatch?.();
        this.unwatch = null;
    }

    /**
     * refresh reads the configured server config and shows the URL it serves
     * at, or why it cannot be read.
     */
    private async refresh(): Promise<void> {
        const ui = this.url;
        if (ui === null) return;
        const read = ++this.reads;
        const state = await readMcpConfig(
            new NodeDocFs(),
            vaultBasePath(this.ctx.app),
            DEFAULT_CONFIG_PATH,
        );
        if (read !== this.reads) return;
        ui.text.setValue(state.ok ? state.url : "");
        ui.setting.descEl.toggleClass("mod-warning", !state.ok);
        ui.setting.setDesc(
            state.ok
                ? "Add this URL to the MCP client's configuration."
                : state.error,
        );
    }
}
