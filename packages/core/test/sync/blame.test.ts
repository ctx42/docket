// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { blameClash } from "../../src/sync/blame.ts";

describe("blameClash", () => {
    it("names the version that changed the block, not an unrelated one", () => {
        const chain = [
            ["alpha", "", "beta", "", "gamma"],
            ["alpha", "", "beta", "", "gamma four"],
            ["alpha", "", "beta remote", "", "gamma four"],
        ];

        expect(blameClash(chain, ["beta"], ["beta remote"])).toEqual([2]);
    });

    it("names a version that renumbered the block by inserting above it", () => {
        const chain = [
            ["ACT-31 display the latest measurement date"],
            [
                "ACT-31 apply a pinned element",
                "",
                "ACT-32 display the latest measurement date",
            ],
            [
                "ACT-31 apply a pinned element",
                "",
                "ACT-32 display the latest measurement date",
                "",
                "other",
            ],
        ];

        const have = blameClash(
            chain,
            ["ACT-31 display the latest measurement date"],
            [
                "ACT-31 apply a pinned element",
                "",
                "ACT-32 display the latest measurement date",
            ],
        );

        expect(have).toEqual([1]);
    });

    it("names every version that changed the block", () => {
        const chain = [
            ["the quick brown fox jumps"],
            ["the quick brown fox leaps"],
            ["the quick red fox leaps"],
        ];

        const have = blameClash(
            chain,
            ["the quick brown fox jumps"],
            ["the quick red fox leaps"],
        );

        expect(have).toEqual([1, 2]);
    });

    it("names no version when none changed the block's lines", () => {
        const chain = [["a"], ["a"], ["a"]];

        expect(blameClash(chain, ["a"], ["a"])).toEqual([]);
    });
});
