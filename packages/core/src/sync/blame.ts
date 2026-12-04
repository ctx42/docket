// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Blame for one conflict block: which Confluence versions since the last pull
// changed it. Confluence keeps one author per version, not per paragraph, so
// the pull renders each version since the note's base and asks here which of
// them touched the block's lines. Pure, on rendered Markdown lines.

import { likeness, PAIR_MIN } from "./merge.ts";

/**
 * blameClash returns the indices into `chain` of the versions that changed
 * a conflict block. `chain` holds the rendered lines of each version in order,
 * the base first and the current remote last; `base` and `remote` are the
 * block's lines in the first and last of them. A version changed the block
 * when a line of the block pairs, by word likeness, with other text in it than
 * in the version before, so a version that edits other paragraphs, or only
 * moves the block, is not named. An empty result means no version could be
 * told apart.
 */
export function blameClash(
    chain: string[][],
    base: string[],
    remote: string[],
): number[] {
    const keys = [...new Set([...base, ...remote])].filter(
        (k) => k.trim() !== "",
    );
    const out: number[] = [];
    let prev = signature(chain[0] ?? [], keys);
    for (let i = 1; i < chain.length; i++) {
        const sig = signature(chain[i] ?? [], keys);
        if (sig.some((s, k) => s !== prev[k])) out.push(i);
        prev = sig;
    }
    return out;
}

/**
 * signature returns, for each key line, the line of `lines` most like it
 * (an equal line first), or "" when none reaches {@link PAIR_MIN}.
 */
function signature(lines: string[], keys: string[]): string[] {
    return keys.map((k) => {
        if (lines.includes(k)) return k;
        let best = "";
        let score = PAIR_MIN;
        for (const l of lines) {
            if (l.trim() === "") continue;
            const s = likeness(k, l);
            if (s >= score && (best === "" || s > score)) {
                best = l;
                score = s;
            }
        }
        return best;
    });
}
