// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Ported from the create-execution cases of pkg/docket/create_test.go
// (Test_pushCreate): ensuring the ancestor-folder chain, reuse and refusal on a
// per-space title collision, page create, the rollbacks that keep a failed
// create from leaving an orphan folder, and the id stamp that survives a failed
// local refresh. Driven through the ports with the sequential QueueHttpClient
// (mirroring Go's httpkit server) + MemFS.

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { buildConfig, type Config } from "../../src/config/config.ts";
import { ConfluenceClient } from "../../src/confluence/client.ts";
import { obsidianFlavor } from "../../src/flavor/flavor.ts";
import { NoopReporter } from "../../src/ports/progress.ts";
import type { Yaml } from "../../src/ports/yaml.ts";
import type { CreateInput } from "../../src/sync/create.ts";
import { LinkIndex } from "../../src/sync/linkindex.ts";
import { Pusher, type PusherDeps } from "../../src/sync/push.ts";
import { QueueHttpClient } from "../support/http-queue.ts";
import { MemFS } from "../support/memfs.ts";

const H = "https://ex.atlassian.net";
const yaml: Yaml = { parse: (t) => parseYaml(t) };
const CACHE = "/data/cache";

/** folderPageMD is a title-only new page; its placement comes from the plan. */
const folderPageMD = '---\ntitle: "Page"\n---\n\n# H\n\nbody\n';
/** newPageMD is a new page under a space root, with a real body. */
const newPageMD =
    '---\ntitle: "New Page"\ndocket_space_id: "9"\ndocket_parent_id: "77"\n---\n\n' +
    "# Heading\n\nA paragraph.\n";

const config = (raw: Record<string, unknown> = {}): Config =>
    buildConfig(raw, {
        site: "ex",
        account: "a@ex.com",
        token: "secret",
        syncRoot: "/vault",
    });

function pusherFor(
    q: QueueHttpClient,
    fs: MemFS,
    cacheDir = CACHE,
    over: Partial<PusherDeps> = {},
): Pusher {
    const cfg = config();
    return new Pusher({
        client: new ConfluenceClient(q, {
            host: H,
            account: "a@ex.com",
            token: "secret",
        }),
        fs,
        yaml,
        config: cfg,
        reporter: new NoopReporter(),
        cacheDir,
        assetsDir: "/vault/_docket-media",
        mintLocalId: () => "L0",
        links: null,
        flavor: obsidianFlavor,
        force: false,
        ...over,
    });
}

/** input builds a CreateInput with sensible create defaults. */
function input(over: Partial<CreateInput> & { dest: string }): CreateInput {
    return {
        title: "Page",
        spaceId: "9",
        parentId: "100",
        folders: [],
        ...over,
    };
}

const TAKEN =
    '{"errors":[{"title":"A folder exists with the same title in this space"}]}';
const FOUND_ALPHA =
    '{"results":[{"id":"FX","type":"folder","title":"Alpha","status":"current"}],"_links":{}}';

describe("Pusher.pushCreate — folder chain", () => {
    it("creates ancestor folders then the page under the deepest", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/beta/p.md";
        await fs.write(dest, folderPageMD);
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // Alpha POST
            .rsp(200, '{"id":"F2"}') // Beta POST
            .rsp(200, '{"id":"555","version":{"number":1}}'); // page

        const { version } = await pusherFor(q, fs).pushCreate(
            dest,
            input({
                dest,
                folders: [
                    { dir: "/vault/team/alpha", title: "Alpha" },
                    { dir: "/vault/team/alpha/beta", title: "Beta" },
                ],
            }),
            folderIds,
        );

        expect(version).toBe(1);
        expect(q.requests[0]?.url).toBe(`${H}/wiki/api/v2/folders`);
        expect(q.bodyOf(0)).toContain('"title":"Alpha"');
        expect(q.bodyOf(0)).toContain('"parentId":"100"');
        expect(q.bodyOf(1)).toContain('"title":"Beta"');
        expect(q.bodyOf(1)).toContain('"parentId":"F1"');
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/pages`);
        expect(q.bodyOf(2)).toContain('"parentId":"F2"');
        expect(q.count).toBe(3);
        expect(folderIds.get("/vault/team/alpha")).toBe("F1");
        expect(folderIds.get("/vault/team/alpha/beta")).toBe("F2");
    });

    it("reuses a folder that already exists under the parent", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/p.md";
        await fs.write(dest, folderPageMD);
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(400, TAKEN) // Alpha POST collides
            .rsp(200, FOUND_ALPHA) // lookup under parent
            .rsp(200, '{"id":"555","version":{"number":1}}'); // page

        const { version, reused } = await pusherFor(q, fs).pushCreate(
            dest,
            input({
                dest,
                folders: [{ dir: "/vault/team/alpha", title: "Alpha" }],
            }),
            folderIds,
        );

        expect(version).toBe(1);
        expect(reused).toEqual(["Alpha"]);
        expect(q.count).toBe(3);
        expect(q.requests[1]?.url).toBe(
            `${H}/wiki/api/v2/folders/100/direct-children`,
        );
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/pages`);
        expect(q.bodyOf(2)).toContain('"parentId":"FX"');
        expect(folderIds.get("/vault/team/alpha")).toBe("FX");
    });

    it("reuses a folder under a page parent via endpoint fallback", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/p.md";
        await fs.write(dest, folderPageMD);
        const q = new QueueHttpClient()
            .rsp(400, TAKEN) // Alpha POST collides
            .rsp(404) // folder lookup: not a folder
            .rsp(200, FOUND_ALPHA) // page lookup: found
            .rsp(200, '{"id":"555","version":{"number":1}}'); // page

        await pusherFor(q, fs).pushCreate(
            dest,
            input({
                dest,
                folders: [{ dir: "/vault/team/alpha", title: "Alpha" }],
            }),
            new Map(),
        );

        expect(q.count).toBe(4);
        expect(q.requests[1]?.url).toBe(
            `${H}/wiki/api/v2/folders/100/direct-children`,
        );
        expect(q.requests[2]?.url).toBe(
            `${H}/wiki/api/v2/pages/100/direct-children`,
        );
        expect(q.bodyOf(3)).toContain('"parentId":"FX"');
    });

    it("refuses a cross-parent folder title collision and rolls back", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/beta/p.md";
        await fs.write(dest, folderPageMD);
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // Alpha POST
            .rsp(400, TAKEN) // Beta POST collides
            .rsp(200, '{"results":[],"_links":{}}') // lookup under F1: absent
            .rsp(204); // rollback DELETE F1

        await expect(
            pusherFor(q, fs).pushCreate(
                dest,
                input({
                    dest,
                    folders: [
                        { dir: "/vault/team/alpha", title: "Alpha" },
                        { dir: "/vault/team/alpha/beta", title: "Beta" },
                    ],
                }),
                folderIds,
            ),
        ).rejects.toThrow('folder "Beta" already exists elsewhere');

        expect(q.count).toBe(4);
        expect(q.requests[3]?.method).toBe("DELETE");
        expect(q.requests[3]?.url).toBe(`${H}/wiki/api/v2/folders/F1`);
        expect(folderIds.has("/vault/team/alpha")).toBe(false);
    });

    it("reuses a folder created earlier in the run", async () => {
        const fs = new MemFS();
        const one = "/vault/team/alpha/one.md";
        const two = "/vault/team/alpha/two.md";
        await fs.write(one, folderPageMD);
        await fs.write(two, folderPageMD);
        const folder = { dir: "/vault/team/alpha", title: "Alpha" };
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // folder once
            .rsp(200, '{"id":"501","version":{"number":1}}') // one
            .rsp(200, '{"id":"502","version":{"number":1}}'); // two
        const pusher = pusherFor(q, fs);

        await pusher.pushCreate(
            one,
            input({ dest: one, title: "One", folders: [folder] }),
            folderIds,
        );
        await pusher.pushCreate(
            two,
            input({ dest: two, title: "Two", folders: [folder] }),
            folderIds,
        );

        expect(q.count).toBe(3);
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/pages`);
        expect(q.bodyOf(2)).toContain('"parentId":"F1"');
    });

    it("recreates a folder after a failed page rolled it back", async () => {
        const fs = new MemFS();
        const one = "/vault/team/alpha/one.md";
        const two = "/vault/team/alpha/two.md";
        await fs.write(one, folderPageMD);
        await fs.write(two, folderPageMD);
        const folder = { dir: "/vault/team/alpha", title: "Alpha" };
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // Alpha POST (one)
            .rsp(500) // one page POST fails
            .rsp(204) // rollback DELETE F1
            .rsp(200, '{"id":"F2"}') // Alpha POST again (two)
            .rsp(200, '{"id":"502","version":{"number":1}}'); // two page
        const pusher = pusherFor(q, fs);

        await expect(
            pusher.pushCreate(
                one,
                input({ dest: one, title: "One", folders: [folder] }),
                folderIds,
            ),
        ).rejects.toThrow();
        await pusher.pushCreate(
            two,
            input({ dest: two, title: "Two", folders: [folder] }),
            folderIds,
        );

        expect(q.count).toBe(5);
        expect(q.requests[2]?.method).toBe("DELETE");
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/folders/F1`);
        expect(q.requests[3]?.url).toBe(`${H}/wiki/api/v2/folders`);
        expect(folderIds.get(folder.dir)).toBe("F2");
    });

    it("rolls back created folders when a later folder fails", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/beta/p.md";
        await fs.write(dest, folderPageMD);
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // Alpha POST
            .rsp(500) // Beta POST fails
            .rsp(204); // rollback DELETE F1

        await expect(
            pusherFor(q, fs).pushCreate(
                dest,
                input({
                    dest,
                    folders: [
                        { dir: "/vault/team/alpha", title: "Alpha" },
                        { dir: "/vault/team/alpha/beta", title: "Beta" },
                    ],
                }),
                folderIds,
            ),
        ).rejects.toThrow("create folder");

        expect(q.count).toBe(3);
        expect(q.requests[2]?.method).toBe("DELETE");
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/folders/F1`);
        expect(folderIds.size).toBe(0);
    });
});

describe("Pusher.pushCreate — page create and refresh", () => {
    it("creates the page without restrictions and refreshes locally", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );

        const { version } = await pusherFor(q, fs).pushCreate(
            dest,
            input({ dest, title: "New Page", parentId: "77" }),
            new Map(),
        );

        expect(version).toBe(1);
        expect(q.requests[0]?.url).toBe(`${H}/wiki/api/v2/pages`);
        expect(q.bodyOf(0)).toContain("Heading");
        expect(q.bodyOf(0)).toContain("A paragraph.");
        expect(q.count).toBe(1);

        const refreshed = await fs.readText(dest);
        expect(refreshed).toContain('docket_mode: pull\nid: "555"\n');
        expect(refreshed).toContain('docket_page_id: "555"');
        expect(refreshed).toContain("docket_page_version: 1");
        expect(refreshed).toContain("docket_mode: pull");
        expect(await fs.exists(`${CACHE}/team/new.v1.json`)).toBe(true);
    });

    it("stamps the domain, root space key, and page URL a pull would", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );
        const cfg = config({ spaces: { team: "/wiki/spaces/TEAM/overview" } });

        await pusherFor(q, fs, CACHE, { config: cfg }).pushCreate(
            dest,
            input({ dest, title: "New Page", parentId: "77" }),
            new Map(),
        );

        const have = await fs.readText(dest);
        expect(have).toContain('docket_space_key: "TEAM"\n');
        expect(have).toContain('docket_domain: "ex.atlassian.net"\n');
        expect(have).toContain(
            'url: "https://ex.atlassian.net/wiki/spaces/TEAM/pages/555"\n',
        );
    });

    it("adds the created page to the link index and persists it", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );
        const cfg = config({ spaces: { team: "/wiki/spaces/TEAM/overview" } });
        const links = new LinkIndex("/vault");
        const linksPath = `${CACHE}/links.json`;

        const { warning } = await pusherFor(q, fs, CACHE, {
            config: cfg,
            links,
            linksPath,
        }).pushCreate(
            dest,
            input({ dest, title: "New Page", parentId: "77" }),
            new Map(),
        );

        const want = {
            id: "555",
            dest: "team/new.md",
            url: "/wiki/spaces/TEAM/pages/555",
            title: "New Page",
            spaceKey: "TEAM",
        };
        expect(warning).toBe("");
        expect(links.byDest.get(dest)).toEqual(want);
        expect(JSON.parse(await fs.readText(linksPath))).toEqual([
            {
                id: "555",
                dest: "team/new.md",
                url: "/wiki/spaces/TEAM/pages/555",
                title: "New Page",
                space_key: "TEAM",
            },
        ]);
    });

    it("warns, without failing, when the link index cannot be written", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );
        const links = new LinkIndex("/vault");
        const linksPath = `${CACHE}/links.json`;
        const write = fs.write.bind(fs);
        fs.write = (path, data) =>
            path === linksPath
                ? Promise.reject(new Error("disk full"))
                : write(path, data);

        const { version, warning } = await pusherFor(q, fs, CACHE, {
            links,
            linksPath,
        }).pushCreate(
            dest,
            input({ dest, title: "New Page", parentId: "77" }),
            new Map(),
        );

        expect(version).toBe(1);
        expect(warning).toBe("link index not updated: disk full");
        expect(await fs.readText(dest)).toContain('docket_page_id: "555"');
    });

    it("keeps the new entry in memory without a links path", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );
        const links = new LinkIndex("/vault");

        await pusherFor(q, fs, CACHE, { links }).pushCreate(
            dest,
            input({ dest, title: "New Page", parentId: "77" }),
            new Map(),
        );

        expect(links.byID.get("555")?.url).toBe(
            "/wiki/pages/viewpage.action?pageId=555",
        );
        expect(await fs.exists(`${CACHE}/links.json`)).toBe(false);
    });

    it("stamps the page id when the local refresh fails", async () => {
        // A FileSystem whose writes under the cache dir fail, mirroring Go's
        // "cache dir is a file" case: the note stamp still lands.
        class CacheFailFS extends MemFS {
            override write(
                path: string,
                data: Uint8Array | string,
            ): Promise<void> {
                if (path.startsWith(CACHE)) {
                    return Promise.reject(new Error("cache is a file"));
                }
                return super.write(path, data);
            }
        }
        const fs = new CacheFailFS();
        const dest = "/vault/team/new.md";
        await fs.write(dest, newPageMD);
        const q = new QueueHttpClient().rsp(
            200,
            '{"id":"555","version":{"number":1}}',
        );

        await expect(
            pusherFor(q, fs).pushCreate(
                dest,
                input({ dest, title: "New Page", parentId: "77" }),
                new Map(),
            ),
        ).rejects.toThrow();

        const refreshed = await fs.readText(dest);
        expect(refreshed).toContain('docket_mode: pull\nid: "555"\n');
        expect(refreshed).toContain('docket_page_id: "555"');
        expect(refreshed).toContain("docket_page_version: 1");
        expect(refreshed).toContain("docket_mode: pull");
    });
});

describe("Pusher.pushCreate — a page with images", () => {
    const ATT = '{"results":[{"id":"C1","extensions":{"fileId":"F1"}}]}';
    const picMD =
        '---\ntitle: "Pic Page"\n---\n\n# Heading\n\n![[pic.png]]\n\nAfter.\n';

    it("creates the page empty, then uploads the image and fills it", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/pic.md";
        await fs.write(dest, picMD);
        await fs.write("/vault/_docket-media/pic.png", "IMG");
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"555","version":{"number":1}}') // page POST
            .rsp(200, ATT) // attachment upload
            .rsp(200, '{"id":"555","version":{"number":2}}'); // page PUT

        const { version } = await pusherFor(q, fs).pushCreate(
            dest,
            input({ dest, title: "Pic Page" }),
            new Map(),
        );

        expect(version).toBe(2);
        expect(q.count).toBe(3);
        expect(q.requests[0]?.url).toBe(`${H}/wiki/api/v2/pages`);
        expect(q.bodyOf(0)).not.toContain("Heading");
        expect(q.requests[1]?.url).toBe(
            `${H}/wiki/rest/api/content/555/child/attachment`,
        );
        expect(q.requests[2]?.method).toBe("PUT");
        expect(q.requests[2]?.url).toBe(`${H}/wiki/api/v2/pages/555`);
        expect(q.bodyOf(2)).toContain('"number":2');
        expect(q.bodyOf(2)).toContain("Heading");
        expect(q.bodyOf(2)).toContain("mediaSingle");
        expect(q.bodyOf(2)).toContain("contentId-555");
        const note = await fs.readText(dest);
        expect(note).toContain('docket_page_id: "555"');
        expect(note).toContain("docket_page_version: 2");
        expect(note).toContain("![[F1-L0.png]]");
        expect(await fs.readText("/vault/_docket-media/F1-L0.png")).toBe("IMG");
        expect(await fs.exists("/vault/_docket-media/pic.png")).toBe(false);
    });

    it("creates a page with two images", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/two.md";
        await fs.write(
            dest,
            '---\ntitle: "Two"\n---\n\n![[a.png]]\n\nMiddle.\n\n![[b.png]]\n',
        );
        await fs.write("/vault/_docket-media/a.png", "A");
        await fs.write("/vault/_docket-media/b.png", "B");
        let n = 0;
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"555","version":{"number":1}}') // page POST
            .rsp(200, '{"results":[{"id":"C1","extensions":{"fileId":"F1"}}]}')
            .rsp(200, '{"results":[{"id":"C2","extensions":{"fileId":"F2"}}]}')
            .rsp(200, '{"id":"555","version":{"number":2}}'); // page PUT

        const { version } = await pusherFor(q, fs, CACHE, {
            mintLocalId: () => `L${n++}`,
        }).pushCreate(dest, input({ dest, title: "Two" }), new Map());

        expect(version).toBe(2);
        const put = q.bodyOf(3);
        expect(put.indexOf("F1")).toBeGreaterThan(-1);
        expect(put.indexOf("F1")).toBeLessThan(put.indexOf("F2"));
        const note = await fs.readText(dest);
        expect(note).toContain("![[F1-L0.png]]\n\nMiddle.\n\n![[F2-L1.png]]");
    });

    it("sizes a wide image to the text width", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/pic.md";
        await fs.write(dest, picMD);
        await fs.write("/vault/_docket-media/pic.png", pngHeader(1500, 600));
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"555","version":{"number":1}}') // page POST
            .rsp(200, ATT) // attachment upload
            .rsp(200, '{"id":"555","version":{"number":2}}'); // page PUT

        await pusherFor(q, fs).pushCreate(
            dest,
            input({ dest, title: "Pic Page" }),
            new Map(),
        );

        const single = mediaSingleOf(q.bodyOf(2));
        expect(single.attrs).toEqual({
            layout: "center",
            width: 760,
            widthType: "pixel",
        });
        expect(single.content[0]?.attrs.width).toBe(1500);
        expect(single.content[0]?.attrs.height).toBe(600);
    });

    it("keeps a narrow image at its own width", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/pic.md";
        await fs.write(dest, picMD);
        await fs.write("/vault/_docket-media/pic.png", pngHeader(300, 200));
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"555","version":{"number":1}}') // page POST
            .rsp(200, ATT) // attachment upload
            .rsp(200, '{"id":"555","version":{"number":2}}'); // page PUT

        await pusherFor(q, fs).pushCreate(
            dest,
            input({ dest, title: "Pic Page" }),
            new Map(),
        );

        const single = mediaSingleOf(q.bodyOf(2));
        expect(single.attrs).toEqual({
            layout: "center",
            width: 300,
            widthType: "pixel",
        });
        expect(single.content[0]?.attrs.width).toBe(300);
        expect(single.content[0]?.attrs.height).toBe(200);
    });

    it("deletes the new page and its folder when filling it fails", async () => {
        const fs = new MemFS();
        const dest = "/vault/team/alpha/pic.md";
        await fs.write(dest, picMD);
        await fs.write("/vault/_docket-media/pic.png", "IMG");
        const folderIds = new Map<string, string>();
        const q = new QueueHttpClient()
            .rsp(200, '{"id":"F1"}') // Alpha POST
            .rsp(200, '{"id":"555","version":{"number":1}}') // page POST
            .rsp(200, ATT) // attachment upload
            .rsp(500) // page PUT fails
            .rsp(204) // DELETE page
            .rsp(204); // rollback DELETE F1

        await expect(
            pusherFor(q, fs).pushCreate(
                dest,
                input({
                    dest,
                    title: "Pic Page",
                    folders: [{ dir: "/vault/team/alpha", title: "Alpha" }],
                }),
                folderIds,
            ),
        ).rejects.toThrow("HTTP 500");

        expect(q.count).toBe(6);
        expect(q.requests[4]?.method).toBe("DELETE");
        expect(q.requests[4]?.url).toBe(`${H}/wiki/api/v2/pages/555`);
        expect(q.requests[5]?.method).toBe("DELETE");
        expect(q.requests[5]?.url).toBe(`${H}/wiki/api/v2/folders/F1`);
        expect(folderIds.size).toBe(0);
        expect(await fs.readText(dest)).toBe(picMD);
        expect(await fs.readText("/vault/_docket-media/pic.png")).toBe("IMG");
    });
});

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

interface MediaSingle {
    attrs: Record<string, unknown>;
    content: { attrs: { width?: number; height?: number } }[];
}

/** mediaSingleOf returns the first mediaSingle node of a page PUT body. */
function mediaSingleOf(body: string): MediaSingle {
    const sent = JSON.parse(body) as { body: { value: string } };
    const doc = JSON.parse(sent.body.value) as { content: MediaSingle[] };
    const found = doc.content.find(
        (n) => (n as unknown as { type: string }).type === "mediaSingle",
    );
    if (found === undefined) throw new Error("no mediaSingle in the body");
    return found;
}
