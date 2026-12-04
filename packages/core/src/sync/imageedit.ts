// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Images edited on disk. Pull and push keep a print (size, modified time, and
// content hash) of each image file of a page in the device cache, so a push
// can tell that the user replaced an image's file without changing the note.
// Such an image is uploaded as a new version of its attachment, and the page
// is pointed at the new version.

import type { Attachment, ConfluenceClient } from "../confluence/client.ts";
import { type MediaRef, mediaAssetKey, type Node } from "../models/adf.ts";
import type { FileSystem } from "../ports/fs.ts";
import { type ImageSize, imageSize, TEXT_WIDTH } from "../util/imagesize.ts";
import { posixBase, posixDir, posixJoin } from "../util/path.ts";
import { relPath } from "./assets.ts";
import { canonicalAssetName } from "./images.ts";

/**
 * ImagePrint is what docket knows about an image file. A print with only a
 * size is the size of the attachment on Confluence, recorded when the file on
 * disk already differed from it: the file counts as edited until it is pushed.
 */
export interface ImagePrint {
    size: number;
    /** The file's modified time when the print was taken. */
    mtime?: number;
    /** The {@link contentHash} of the file. */
    hash?: string;
}

/** ImagePrints maps an image file's base name to its print. */
export type ImagePrints = Record<string, ImagePrint>;

/** EditedImage is an image file that changed since docket last saw it. */
export interface EditedImage {
    /** The media node localId. */
    localId: string;
    /** The absolute path of the file. */
    path: string;
}

/** ImageVersion is a new version of an attachment, uploaded by a push. */
export interface ImageVersion {
    /** The fileId of the new version. */
    fileId: string;
    /** The pixel size of the new file, or null when it can't be read. */
    size: ImageSize | null;
    /** The absolute path of the file. */
    path: string;
}

/** printsPath is the cache file holding the prints of page `name`. */
function printsPath(cacheDir: string, name: string): string {
    const base = name.endsWith(".md") ? name.slice(0, -3) : name;
    return posixJoin(cacheDir, `${base}.images.json`);
}

/** readPrints returns the prints of page `name`, or none. */
export async function readPrints(
    fs: FileSystem,
    cacheDir: string,
    name: string,
): Promise<ImagePrints> {
    try {
        const v: unknown = JSON.parse(
            await fs.readText(printsPath(cacheDir, name)),
        );
        return typeof v === "object" && v !== null && !Array.isArray(v)
            ? (v as ImagePrints)
            : {};
    } catch {
        return {};
    }
}

/** writePrints stores `next`, unless it equals `old`. */
async function writePrints(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    old: ImagePrints,
    next: ImagePrints,
): Promise<void> {
    if (JSON.stringify(old) === JSON.stringify(next)) {
        return;
    }
    const path = printsPath(cacheDir, name);
    if (Object.keys(next).length === 0) {
        await fs.remove(path);
        return;
    }
    await fs.write(path, JSON.stringify(next, null, 2));
}

/** contentHash is the 32-bit FNV-1a hash of `b`, as 8 hex digits. */
export function contentHash(b: Uint8Array): string {
    let h = 0x811c9dc5;
    for (const byte of b) {
        h = Math.imul(h ^ byte, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
}

/** assetPath is the absolute path of an asset given relative to `dest`. */
function assetPath(dest: string, rel: string): string {
    return posixJoin(posixDir(dest), rel);
}

/** printOf takes the print of the file at `path`, or null when it is gone. */
async function printOf(
    fs: FileSystem,
    path: string,
): Promise<ImagePrint | null> {
    try {
        const st = await fs.stat(path);
        const bytes = await fs.read(path);
        return {
            size: bytes.length,
            ...(st.mtimeMs !== undefined && { mtime: st.mtimeMs }),
            hash: contentHash(bytes),
        };
    } catch {
        return null;
    }
}

/**
 * recordImages keeps the prints of page `name` in step with its images after
 * a pull. An image that has a print keeps it. An image without one (just
 * downloaded, or pulled before docket kept prints) is compared by size with
 * its attachment on Confluence: the same size takes a full print, and another
 * size records the attachment's size, so the file counts as edited. The
 * attachments are fetched only when an image needs them; a failed fetch
 * leaves those images without a print. Prints of files the page no longer
 * shows are dropped. Inline file links are not tracked.
 */
export async function recordImages(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    dest: string,
    assets: Record<string, string>,
    refs: MediaRef[],
    attachments: () => Promise<Map<string, Attachment>>,
): Promise<void> {
    const old = await readPrints(fs, cacheDir, name);
    const next: ImagePrints = {};
    let atts: Map<string, Attachment> | null | undefined;
    for (const ref of refs) {
        const rel = assets[ref.localId];
        if (ref.inline || rel === undefined) {
            continue;
        }
        const path = assetPath(dest, rel);
        const key = posixBase(path);
        const kept = old[key];
        if (kept !== undefined) {
            next[key] = kept;
            continue;
        }
        const print = await printOf(fs, path);
        if (print === null) {
            continue;
        }
        if (atts === undefined) {
            atts = await attachments().catch(() => null);
        }
        if (atts === null) {
            continue;
        }
        const remote = atts.get(ref.fileId)?.fileSize ?? 0;
        next[key] =
            remote > 0 && remote !== print.size ? { size: remote } : print;
    }
    await writePrints(fs, cacheDir, name, old, next);
}

/**
 * rememberImages takes a new print of the images of `localIds` after a push
 * sent them, and drops the prints of files no longer among `assets`.
 */
export async function rememberImages(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    dest: string,
    assets: Record<string, string>,
    localIds: Iterable<string>,
): Promise<void> {
    const old = await readPrints(fs, cacheDir, name);
    const live = new Set(
        Object.values(assets).map((rel) => posixBase(assetPath(dest, rel))),
    );
    const next: ImagePrints = {};
    for (const [key, print] of Object.entries(old)) {
        if (live.has(key)) {
            next[key] = print;
        }
    }
    for (const id of localIds) {
        const rel = assets[id];
        if (rel === undefined) {
            continue;
        }
        const path = assetPath(dest, rel);
        const print = await printOf(fs, path);
        if (print !== null) {
            next[posixBase(path)] = print;
        }
    }
    await writePrints(fs, cacheDir, name, old, next);
}

/**
 * editedImages returns the images of the note at `dest` whose file differs from
 * its print. A file with the printed size and modified time is taken as
 * unchanged without reading it; a file of the same size but another time is
 * compared by hash. An image without a print, or whose file is gone, is not
 * reported.
 */
export async function editedImages(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    dest: string,
    assets: Record<string, string>,
): Promise<EditedImage[]> {
    const prints = await readPrints(fs, cacheDir, name);
    const out: EditedImage[] = [];
    for (const [localId, rel] of Object.entries(assets)) {
        const path = assetPath(dest, rel);
        const print = prints[posixBase(path)];
        if (print !== undefined && (await differs(fs, path, print))) {
            out.push({ localId, path });
        }
    }
    return out;
}

/** differs reports whether the file at `path` no longer matches `print`. */
async function differs(
    fs: FileSystem,
    path: string,
    print: ImagePrint,
): Promise<boolean> {
    let size: number;
    let mtime: number | undefined;
    try {
        const st = await fs.stat(path);
        size = st.size;
        mtime = st.mtimeMs;
    } catch {
        return false;
    }
    if (size !== print.size) {
        return true;
    }
    if (print.hash === undefined) {
        return false;
    }
    if (print.mtime !== undefined && mtime === print.mtime) {
        return false;
    }
    return contentHash(await fs.read(path)) !== print.hash;
}

/**
 * uploadImageVersions uploads each edited image as a new version of the
 * attachment its media node in `doc` points at. It throws when an image's
 * attachment is no longer on the page. Uploaded versions can't be taken back.
 */
export async function uploadImageVersions(
    client: ConfluenceClient,
    fs: FileSystem,
    pageId: string,
    doc: Node,
    edited: EditedImage[],
): Promise<Map<string, ImageVersion>> {
    const out = new Map<string, ImageVersion>();
    if (edited.length === 0) {
        return out;
    }
    const files = new Map<string, string>();
    collectMedia(doc, (n) =>
        files.set(mediaAssetKey(n), String(n.attrs?.["id"] ?? "")),
    );
    const atts = await client.fetchAttachments(pageId);
    for (const e of edited) {
        const att = atts.get(files.get(e.localId) ?? "");
        if (att === undefined) {
            throw new Error(
                "image " +
                    posixBase(e.path) +
                    ": its attachment is no longer on the page",
            );
        }
        const bytes = await fs.read(e.path);
        const up = await client.uploadAttachmentVersion(
            pageId,
            att.id,
            att.title !== "" ? att.title : posixBase(e.path),
            bytes,
        );
        out.set(e.localId, {
            fileId: up.fileId,
            size: imageSize(bytes),
            path: e.path,
        });
    }
    return out;
}

/**
 * applyImageVersions points each media node of `docJSON` that has a new version
 * at it: its id and pixel size. The image around it is shown at text width
 * when it has no width yet, and no wider than the new file when it has a pixel
 * width; another width set on Confluence is kept.
 */
export function applyImageVersions(
    docJSON: string,
    versions: Map<string, ImageVersion>,
): string {
    if (versions.size === 0) {
        return docJSON;
    }
    const doc = JSON.parse(docJSON) as Node;
    patchNode(doc, versions);
    return JSON.stringify(doc);
}

function patchNode(node: Node, versions: Map<string, ImageVersion>): void {
    for (const child of node.content ?? []) {
        if (child.type === "media") {
            const v = versions.get(mediaAssetKey(child));
            if (v !== undefined) {
                patchImage(node, child, v);
            }
        }
        patchNode(child, versions);
    }
}

function patchImage(parent: Node, media: Node, v: ImageVersion): void {
    const size = v.size;
    media.attrs = {
        ...media.attrs,
        id: v.fileId,
        ...(size !== null && { width: size.width, height: size.height }),
    };
    if (parent.type !== "mediaSingle" || size === null) {
        return;
    }
    const attrs = parent.attrs ?? {};
    const width = attrs["width"];
    if (attrs["widthType"] === "pixel" && typeof width === "number") {
        parent.attrs = { ...attrs, width: Math.min(width, size.width) };
    } else if (width === undefined) {
        parent.attrs = {
            ...attrs,
            width: Math.min(size.width, TEXT_WIDTH),
            widthType: "pixel",
        };
    }
}

function collectMedia(node: Node, f: (n: Node) => void): void {
    for (const child of node.content ?? []) {
        if (child.type === "media") {
            f(child);
        }
        collectMedia(child, f);
    }
}

/**
 * renameImageVersions moves each image whose new version has another fileId
 * to the name a pull would give it, and points its assets entry there.
 */
export async function renameImageVersions(
    fs: FileSystem,
    dest: string,
    assetsDir: string,
    assets: Record<string, string>,
    versions: Map<string, ImageVersion>,
): Promise<void> {
    for (const [localId, v] of versions) {
        const path = posixJoin(
            assetsDir,
            canonicalAssetName(v.fileId, localId, v.path),
        );
        if (path === v.path) {
            continue;
        }
        await fs.write(path, await fs.read(v.path));
        await fs.remove(v.path);
        assets[localId] = relPath(dest, path);
    }
}
