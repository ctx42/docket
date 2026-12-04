// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Reading view of conflict blocks: each block a pull left in a note shows as a
// read-only card in place of its git markers. Which lines a section shows as a
// card and which as Markdown comes from conflict-sections.ts.

import {
    type App,
    type MarkdownPostProcessor,
    MarkdownRenderChild,
    MarkdownRenderer,
} from "obsidian";
import { readingCard } from "./conflict-card.ts";
import { sectionPlan } from "./conflict-sections.ts";

/**
 * conflictReadingPostProcessor draws conflict blocks as read-only cards in
 * Reading view. A section Obsidian cannot place in the note (an embed, an
 * export) keeps its rendering.
 */
export function conflictReadingPostProcessor(app: App): MarkdownPostProcessor {
    return (el, ctx) => {
        const info = ctx.getSectionInfo(el);
        if (info === null) return;
        let plan: ReturnType<typeof sectionPlan>;
        try {
            plan = sectionPlan(info.text, info.lineStart, info.lineEnd);
        } catch (err) {
            console.error("docket: conflict reading view failed", err);
            return;
        }
        if (plan === null) return;
        el.empty();
        if (plan.length === 0) {
            el.addClass("docket-conflict-hidden");
            return;
        }
        const child = new MarkdownRenderChild(el);
        ctx.addChild(child);
        for (const p of plan) {
            if (p.kind === "card") {
                readingCard(el, p.card, p.total, info.text);
                continue;
            }
            void MarkdownRenderer.render(
                app,
                p.text,
                el.createDiv(),
                ctx.sourcePath,
                child,
            );
        }
    };
}
