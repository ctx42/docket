// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// An image edited on disk after a pull or push: the preflight sees the note as
// changed, and the push uploads the file as a new version of its attachment
// and points the page at it. Driven end to end through Puller, pushPreflight
// and Pusher with StubHttpClient + MemFS.

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { buildConfig, type Config } from "../../src/config/config.ts";
import { ConfluenceClient } from "../../src/confluence/client.ts";
import { obsidianFlavor } from "../../src/flavor/flavor.ts";
import type { Node } from "../../src/models/adf.ts";
import { NoopReporter } from "../../src/ports/progress.ts";
import { buildLinkIndex } from "../../src/sync/linkindex.ts";
import { Puller } from "../../src/sync/pull.ts";
import {
    type PreflightDeps,
    Pusher,
    pushPreflight,
} from "../../src/sync/push.ts";
import { StubHttpClient } from "../support/http-stub.ts";
import { MemFS } from "../support/memfs.ts";

const H = "https://ex.atlassian.net";
const pageURL = `${H}/wiki/api/v2/pages/123?body-format=atlas_doc_format`;
const attachmentsURL = `${H}/wiki/api/v2/pages/123/attachments`;
const versionsURL = `${H}/wiki/api/v2/pages?id=123&limit=250`;
const versionURL = `${H}/wiki/rest/api/content/123/child/attachment/77/data`;
const putURL = `${H}/wiki/api/v2/pages/123`;
const pic = "/vault/_docket-media/F1-L1.png";
const cacheDir = "/data/cache";

const config: Config = buildConfig(
    { pages: { "p.md": "/wiki/spaces/X/pages/123/Title" } },
    { site: "ex", account: "a@ex.com", token: "secret", syncRoot: "/vault" },
);

/** pageDoc is a page holding one image (fileId F1, localId L1). */
function pageDoc(single: Record<string, unknown> = { layout: "center" }): Node {
    return {
        type: "doc",
        version: 1,
        content: [
            {
                type: "paragraph",
                attrs: { localId: "p1" },
                content: [{ type: "text", text: "Intro." }],
            },
            {
                type: "mediaSingle",
                attrs: single,
                content: [
                    {
                        type: "media",
                        attrs: {
                            type: "file",
                            id: "F1",
                            collection: "contentId-123",
                            localId: "L1",
                            alt: "pic.png",
                        },
                    },
                ],
            },
        ],
    } as Node;
}

function pageBody(version: number, doc: Node): string {
    return JSON.stringify({
        id: "123",
        title: "Title",
        spaceId: "9",
        parentId: "7",
        version: { number: version },
        body: { atlas_doc_format: { value: JSON.stringify(doc) } },
    });
}

/** The attachment list: F1 is attachment 77, uploaded as the 3 bytes "IMG". */
const attachmentsBody = JSON.stringify({
    results: [
        {
            id: "att77",
            fileId: "F1",
            title: "pic.png",
            mediaType: "image/png",
            fileSize: 3,
            downloadLink: "/download/x",
        },
    ],
    _links: {},
});

function clientOf(stub: StubHttpClient): ConfluenceClient {
    return new ConfluenceClient(stub, {
        host: config.host,
        account: config.account,
        token: config.token,
    });
}

/** stubOf serves page 123 at version with doc, its attachment and versions. */
function stubOf(version: number, doc: Node = pageDoc()): StubHttpClient {
    return new StubHttpClient()
        .on("GET", pageURL, { body: pageBody(version, doc) })
        .on("GET", attachmentsURL, { body: attachmentsBody })
        .on("GET", `${H}/wiki/download/x`, { body: "IMG" })
        .on("GET", versionsURL, {
            body: JSON.stringify({
                results: [{ id: "123", version: { number: version } }],
                _links: {},
            }),
        });
}

async function pull(
    fs: MemFS,
    stub: StubHttpClient,
    known?: Map<string, number>,
): Promise<void> {
    const out = await new Puller({
        client: clientOf(stub),
        fs,
        config,
        reporter: new NoopReporter(),
        cacheDir,
        assetsDir: "/vault/_docket-media",
        links: buildLinkIndex(config.syncRoot, config.pages, []),
        flavor: obsidianFlavor,
        ...(known ? { knownVersions: known } : {}),
    }).pullPages();
    expect(out.errors).toEqual([]);
}

async function preflightClass(fs: MemFS, stub: StubHttpClient) {
    const deps: PreflightDeps = {
        client: clientOf(stub),
        fs,
        yaml: { parse: (t) => parseYaml(t) },
        config,
        cacheDir,
        assetsDir: "/vault/_docket-media",
        flavor: obsidianFlavor,
        links: null,
    };
    const [entry] = await pushPreflight(deps, ["/vault/p.md"]);
    return entry?.cls;
}

function pusherFor(fs: MemFS, stub: StubHttpClient): Pusher {
    return new Pusher({
        client: clientOf(stub),
        fs,
        yaml: { parse: (t) => parseYaml(t) },
        config,
        reporter: new NoopReporter(),
        cacheDir,
        assetsDir: "/vault/_docket-media",
        mintLocalId: () => "LX",
        links: null,
        flavor: obsidianFlavor,
    });
}

/** pngHeader returns the first bytes of a PNG file of the given size. */
function pngHeader(width: number, height: number): Uint8Array {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    b.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    const v = new DataView(b.buffer);
    v.setUint32(16, width);
    v.setUint32(20, height);
    return b;
}

/** sentImage returns the mediaSingle node of the stub's single PUT. */
function sentImage(stub: StubHttpClient): Node {
    const puts = stub.requests.filter((r) => r.method === "PUT");
    expect(puts).toHaveLength(1);
    const payload = JSON.parse(String(puts[0]?.body));
    const doc = JSON.parse(payload.body.value) as Node;
    const single = doc.content?.find((n) => n.type === "mediaSingle");
    if (single === undefined) throw new Error("no mediaSingle in the PUT");
    return single;
}

describe("an image edited after a pull", () => {
    it("leaves a note whose image is untouched unchanged", async () => {
        const fs = new MemFS();
        await pull(fs, stubOf(1));
        await fs.write(pic, "IMG"); // rewritten with the same bytes

        expect(await preflightClass(fs, stubOf(1))).toBe("unchanged");
    });

    it("pushes the image as a new version of its attachment", async () => {
        const fs = new MemFS();
        await pull(fs, stubOf(1));
        await fs.write(pic, pngHeader(1500, 600));
        expect(await preflightClass(fs, stubOf(1))).toBe("modified");
        const stub = stubOf(1)
            .on("POST", versionURL, {
                body: JSON.stringify({
                    id: "77",
                    extensions: { fileId: "F2" },
                }),
            })
            .on("PUT", putURL, { status: 200 });

        const out = await pusherFor(fs, stub).pushOne("/vault/p.md");

        expect(out.changed).toBe(true);
        expect(out.version).toBe(2);
        const upload = stub.requests.find((r) => r.method === "POST");
        expect(upload?.url).toBe(versionURL);
        expect(new TextDecoder().decode(upload?.body as Uint8Array)).toContain(
            'filename="pic.png"',
        );
        const single = sentImage(stub);
        expect(single.attrs).toEqual({
            layout: "center",
            width: 760,
            widthType: "pixel",
        });
        expect(single.content?.[0]?.attrs).toMatchObject({
            id: "F2",
            localId: "L1",
            width: 1500,
            height: 600,
        });
        expect(await fs.readText("/vault/p.md")).toContain("![[F2-L1.png]]");
        expect(await fs.read("/vault/_docket-media/F2-L1.png")).toEqual(
            pngHeader(1500, 600),
        );
        expect(await fs.exists(pic)).toBe(false);
        expect(await preflightClass(fs, stubOf(2))).toBe("unchanged");
    });

    it("keeps a width set on Confluence", async () => {
        const fs = new MemFS();
        const doc = pageDoc({
            layout: "center",
            width: 500,
            widthType: "pixel",
        });
        await pull(fs, stubOf(1, doc));
        await fs.write(pic, pngHeader(1500, 600));
        const stub = stubOf(1, doc)
            .on("POST", versionURL, {
                body: JSON.stringify({
                    id: "77",
                    extensions: { fileId: "F1" },
                }),
            })
            .on("PUT", putURL, { status: 200 });

        await pusherFor(fs, stub).pushOne("/vault/p.md");

        expect(sentImage(stub).attrs).toEqual({
            layout: "center",
            width: 500,
            widthType: "pixel",
        });
        expect(await fs.readText("/vault/p.md")).toContain("![[F1-L1.png]]");
        expect(await preflightClass(fs, stubOf(2, doc))).toBe("unchanged");
    });

    it("finds an image edited before docket kept a record of it", async () => {
        const fs = new MemFS();
        await pull(fs, stubOf(1));
        await fs.remove(`${cacheDir}/p.images.json`);
        await fs.write(pic, pngHeader(1500, 600));
        expect(await preflightClass(fs, stubOf(1))).toBe("unchanged");

        await pull(fs, stubOf(1), new Map([["123", 1]]));

        expect(await preflightClass(fs, stubOf(1))).toBe("modified");
    });
});
