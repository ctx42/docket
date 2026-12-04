// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// Push orchestration, ported from `pkg/docket/push.go` (the edit-push half). A
// push reads an edited note's `docket_` frontmatter and body, reloads the cached
// baseline ADF of the recorded version, back-ports the edits with the Put lens,
// and — when the remote has moved since the note was pulled — rebases them onto
// the live document with a block-level three-way merge, so both lens laws still
// gate the result and a block edited on both sides is a refused conflict. The new
// ADF is PUT to Confluence and the cache and note refreshed to the pushed version.
// Everything is driven through the {@link ConfluenceClient}, {@link FileSystem},
// {@link Reporter}, and {@link Yaml} ports; the run is sequential. New-image
// upload lands in the second layer; page creation is M7.4.

import {
    annotationIds,
    collectDocAnnotationRuns,
    graftComments,
    relocateComments,
} from "../adf/lens/annotate.ts";
import { MergeConflictError, merge3Links } from "../adf/lens/merge.ts";
import type { NewImage } from "../adf/lens/reconstruct.ts";
import { stripCommentDecorations } from "../adf/render/comments.ts";
import { goQuote } from "../adf/render/frontmatter.ts";
import { hoistDocEdgeSpaces } from "../adf/render/markdown.ts";
import {
    cacheFile,
    cacheFileName,
    type Page,
    pageDoc,
    writePage,
} from "../cache/cache.ts";
import type { Config } from "../config/config.ts";
import type {
    ConfluenceClient,
    PageComments,
    PageData,
} from "../confluence/client.ts";
import type { Flavor } from "../flavor/flavor.ts";
import { type ADF, type Node, newADF } from "../models/adf.ts";
import {
    FM,
    fmGet,
    fmKeyPattern,
    MODE_IGNORE_PUSH,
    MODE_PULL,
} from "../models/frontmatter.ts";
import type { FileSystem } from "../ports/fs.ts";
import type { Reporter } from "../ports/progress.ts";
import type { Yaml } from "../ports/yaml.ts";
import { posixJoin } from "../util/path.ts";
import {
    checkDrift,
    describe,
    planResolves,
    type Resolution,
    readRecord,
    recordThreads,
    threadOf,
    toRenderComments,
    writeRecord,
} from "./comments.ts";
import {
    type CreateInput,
    classifyCreates,
    ensureFolders,
    rollbackFolders,
    rootSpaceKey,
} from "./create.ts";
import {
    checkDrafts,
    type Draft,
    type PendingReply,
    placeDrafts,
    readDrafts,
    threadGone,
} from "./drafts.ts";
import { mdFilesUnder } from "./fswalk.ts";
import {
    applyImageVersions,
    editedImages,
    rememberImages,
    renameImageVersions,
    uploadImageVersions,
} from "./imageedit.ts";
import {
    canonicalizeImages,
    deleteAttachments,
    type MintLocalId,
    newImageEdits,
    standInImages,
    type UploadedImage,
    uploadNewImages,
} from "./images.ts";
import {
    type DocLinks,
    type LinkIndex,
    linkMapper,
    pageName,
    pageURL,
} from "./linkindex.ts";
import { hasConflictMarkers } from "./merge.ts";
import { sendDrafts } from "./reply.ts";

/** PageImage is one entry of the `docket_page_images` frontmatter list. */
export interface PageImage {
    localId: string;
    file: string;
    alt: string;
}

/**
 * PushMeta is the frontmatter a push reads from an edited note: the shared
 * `title` and the `docket_`-prefixed keys, each falling back to its legacy
 * unprefixed name on a note not yet re-pulled (see {@link fmGet}).
 */
export interface PushMeta {
    title: string;
    pageId: string;
    pageVersion: number;
    spaceId: string;
    spaceKey: string;
    parentId: string;
    domain: string;
    /** The `docket_local` marker: a page created locally, not yet pushed. */
    local: boolean;
    /** True when the `docket_mode: pull` marker is present: a docket-managed note pulled from Confluence. */
    docket: boolean;
    /**
     * True when the `docket_mode: ignore-push` marker is present: the note is
     * excluded from push (never created, updated, or reported as movable), even
     * though it still lives under a managed root. Use it to keep an in-progress
     * or intentionally-local edit out of Confluence without moving the file.
     */
    ignorePush: boolean;
    mentions: Record<string, string>;
    pageImages: PageImage[];
}

/** PushOutcome is the log, counts, and per-page failures of a batch push. */
export interface PushOutcome {
    log: string;
    pushed: number;
    unchanged: number;
    total: number;
    errors: string[];
    /**
     * Non-fatal problems on pages that were still pushed — e.g. the remote was
     * updated but refreshing the local copy afterwards failed. Distinct from
     * `errors`, which are pages that did not push.
     */
    warnings: string[];
}

/**
 * splitFrontmatter separates the `---`-fenced YAML frontmatter of an edited note
 * from its body, returning the raw frontmatter text and the body with the
 * frontmatter and surrounding blank lines removed. It throws when the frontmatter
 * is missing or unterminated; parsing the YAML is the {@link Yaml} port's job.
 */
export function splitFrontmatter(md: string): {
    frontmatter: string;
    body: string;
    /** 1-based line in `md` where `body` begins, so a push error can name it. */
    bodyLine: number;
} {
    if (!md.startsWith("---\n")) {
        throw new Error("file has no frontmatter");
    }
    const rest = md.slice("---\n".length);
    const end = rest.indexOf("\n---");
    if (end < 0) {
        throw new Error("file has unterminated frontmatter");
    }
    const frontmatter = rest.slice(0, end + 1);
    const afterFence = rest.slice(end + "\n---".length);
    const body = afterFence.replace(/^\n+/, "").replace(/\n+$/, "");
    const consumed =
        "---\n".length + end + "\n---".length + skippedLeadingLen(afterFence);
    const bodyLine = countNewlines(md.slice(0, consumed)) + 1;
    return { frontmatter, body, bodyLine };
}

/** skippedLeadingLen is the length of the leading run of newlines stripped from s. */
function skippedLeadingLen(s: string): number {
    return s.length - s.replace(/^\n+/, "").length;
}

/** countNewlines counts the newline characters in s. */
function countNewlines(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        if (s.charAt(i) === "\n") {
            n++;
        }
    }
    return n;
}

/** parseMeta maps a parsed frontmatter object onto the typed {@link PushMeta}. */
export function parseMeta(obj: unknown): PushMeta {
    const o = asObj(obj);
    return {
        title: asStr(o["title"]),
        pageId: asStr(fmGet(o, "pageId")),
        pageVersion: asInt(fmGet(o, "pageVersion")),
        spaceId: asStr(fmGet(o, "spaceId")),
        spaceKey: asStr(fmGet(o, "spaceKey")),
        parentId: asStr(fmGet(o, "parentId")),
        domain: asStr(fmGet(o, "domain")),
        local: fmGet(o, "local") === true,
        docket: fmGet(o, "mode") === MODE_PULL,
        ignorePush: fmGet(o, "mode") === MODE_IGNORE_PUSH,
        mentions: asStrMap(fmGet(o, "mentions")),
        pageImages: asArr(fmGet(o, "pageImages")).map((v) => {
            const im = asObj(v);
            return {
                localId: asStr(im["local_id"]),
                file: asStr(im["file"]),
                alt: asStr(im["alt"]),
            };
        }),
    };
}

/**
 * readPageMeta reads and parses a note's frontmatter into {@link PushMeta},
 * resolving to `null` when the file is missing, has no frontmatter, or has invalid
 * YAML — the "unreadable" case gc and clean treat conservatively.
 */
export async function readPageMeta(
    fs: FileSystem,
    yaml: Yaml,
    path: string,
): Promise<PushMeta | null> {
    let text: string;
    try {
        text = await fs.readText(path);
    } catch {
        return null;
    }
    try {
        return parseMeta(yaml.parse(splitFrontmatter(text).frontmatter));
    } catch {
        return null;
    }
}

/**
 * MetaCache memoizes {@link readPageMeta} within a single push or status run.
 * The planning phase reads each candidate note's frontmatter more than once —
 * to discover the managed dests ({@link managedPushDests}), to classify creates
 * ({@link planCreates}), and to preflight ({@link pushPreflight}) — and no note
 * is mutated before planning ends, so a per-run cache keyed by path collapses
 * those to one read each. It is deliberately not shared across runs (frontmatter
 * changes between pushes) and is not used by the execution phase, which reads
 * each note fresh (it also needs the body). The parsed {@link PushMeta} is never
 * mutated by callers, so sharing one instance per path is safe.
 */
export class MetaCache {
    private readonly memo = new Map<string, Promise<PushMeta | null>>();

    read(fs: FileSystem, yaml: Yaml, path: string): Promise<PushMeta | null> {
        let pending = this.memo.get(path);
        if (pending === undefined) {
            pending = readPageMeta(fs, yaml, path);
            this.memo.set(path, pending);
        }
        return pending;
    }
}

/**
 * readMeta reads a note's frontmatter through `cache` when one is supplied,
 * otherwise directly — letting the planning functions dedupe reads within a run
 * while staying callable (in tests, and by the single-note commands) without a
 * cache.
 */
export function readMeta(
    cache: MetaCache | undefined,
    fs: FileSystem,
    yaml: Yaml,
    path: string,
): Promise<PushMeta | null> {
    return cache ? cache.read(fs, yaml, path) : readPageMeta(fs, yaml, path);
}

/**
 * metaAssets rebuilds the localId→image-path map from `docket_page_images`, so the
 * baseline render on push matches the render on pull.
 */
export function metaAssets(meta: PushMeta): Record<string, string> {
    const out: Record<string, string> = {};
    for (const img of meta.pageImages) {
        out[img.localId] = img.file;
    }
    return out;
}

/** PusherDeps are the ports and resolved paths a {@link Pusher} needs. */
export interface PusherDeps {
    client: ConfluenceClient;
    fs: FileSystem;
    yaml: Yaml;
    config: Config;
    reporter: Reporter;
    /** Device-local ADF cache dir (`.vN.json`/`.vN.md`). */
    cacheDir: string;
    /** Image assets dir, under the sync root, where pushed images are canonicalized. */
    assetsDir: string;
    /** Mints a fresh media-node localId for an uploaded image (injected for determinism). */
    mintLocalId: MintLocalId;
    /** The link index for this run, or null to disable link rewriting. */
    links: LinkIndex | null;
    /**
     * Where {@link links} is persisted. A created page is added to the index
     * and the index rewritten here, so links to it map before the next pull;
     * omitted, the new entry lives only for this run.
     */
    linksPath?: string;
    /** The Markdown flavor driving ADF↔Markdown conversion. */
    flavor: Flavor;
    /** Re-derive every editable block from its Markdown even when unedited (push --force). Defaults to `false`. */
    force?: boolean;
    /** Push even when the edit detaches an open inline comment (push --drop-comments). Defaults to `false`. */
    dropComments?: boolean;
    /**
     * The reply drafts the user held back, by note dest → draft keys
     * ({@link Draft.key}); they stay in the note unsent. Every other draft of a
     * pushed note is sent.
     */
    hold?: Map<string, Set<string>>;
}

/**
 * managedPushDests returns the note destinations a push considers: every
 * configured `pages:` key, plus every pushable `.md` file on disk under a
 * configured folder or space root — unique and sorted. Walking the roots (not
 * just the last pull's link index) is what surfaces a **new** note under a root
 * for creation, alongside the already-managed pages edited in place. A note
 * marked `docket_local` or `docket_mode: ignore-push` is excluded everywhere; a
 * root file with no frontmatter, or with neither a page id nor a title, is not a
 * managed page and is skipped.
 */
export async function managedPushDests(
    fs: FileSystem,
    yaml: Yaml,
    config: Config,
    cache?: MetaCache,
): Promise<string[]> {
    const seen = new Set<string>();
    const dests: string[] = [];
    const add = (dest: string): void => {
        if (!seen.has(dest)) {
            seen.add(dest);
            dests.push(dest);
        }
    };

    // Configured single pages, minus notes marked local or ignore-push.
    for (const dest of Object.keys(config.pages)) {
        const meta = await readMeta(cache, fs, yaml, dest);
        if (meta?.local === true || meta?.ignorePush === true) {
            continue;
        }
        add(dest);
    }

    // Pushable files under the folder and space roots.
    const roots = [
        ...Object.keys(config.folders),
        ...Object.keys(config.spaces),
    ];
    for (const dest of await pushableFiles(
        fs,
        yaml,
        await mdFilesUnder(fs, roots),
        cache,
    )) {
        add(dest);
    }

    dests.sort();
    return dests;
}

/**
 * pushableFiles keeps the notes among `dests` a push can act on: a managed page
 * (has a `docket_page_id`) or a create candidate (has a `title`). A note marked
 * `docket_local` or `docket_mode: ignore-push`, or one with no frontmatter at all,
 * is dropped.
 */
async function pushableFiles(
    fs: FileSystem,
    yaml: Yaml,
    dests: string[],
    cache?: MetaCache,
): Promise<string[]> {
    const out: string[] = [];
    for (const dest of dests) {
        const meta = await readMeta(cache, fs, yaml, dest);
        if (meta === null || meta.local || meta.ignorePush) {
            continue;
        }
        if (meta.pageId !== "" || meta.title !== "") {
            out.push(dest);
        }
    }
    return out;
}

/**
 * CreatePlan records, for one push run, which discovered new pages the user
 * confirmed. A `null` plan means the run creates nothing; a dest absent from
 * `decided` is an existing page pushed as an update, not a create.
 */
export interface CreatePlan {
    /** Each create candidate's dest → whether to create it. */
    decided: Map<string, boolean>;
    /** Each dest whose space/parent could not be derived → the refusal reason. */
    refused: Map<string, string>;
    /** Each candidate's dest → its resolved identity (space, parent, folders). */
    inputs: Map<string, CreateInput>;
}

/**
 * planWants reports whether the plan creates the page at `dest` (`create`), and
 * whether `dest` is a create candidate at all (`isCand`). A `null` plan never
 * creates and has no candidates.
 */
export function planWants(
    plan: CreatePlan | null,
    dest: string,
): { create: boolean; isCand: boolean } {
    if (plan === null || !plan.decided.has(dest)) {
        return { create: false, isCand: false };
    }
    return { create: plan.decided.get(dest) === true, isCand: true };
}

/** planRefusal returns why the create at `dest` was refused, or `""` when it was not. */
export function planRefusal(plan: CreatePlan | null, dest: string): string {
    return plan?.refused.get(dest) ?? "";
}

/**
 * planCreates classifies the note destinations into new-page candidates and
 * refusals (disk-only, from the configured folder and space roots), asks the
 * injected `confirm` which candidates to create (the prompt UX is the adapter's).
 * It resolves to `null` when nothing is to be created or refused, so the caller
 * pushes updates only. `confirm` receives the candidates and returns each
 * dest → create decision.
 */
export async function planCreates(
    deps: Pick<PusherDeps, "client" | "fs" | "yaml" | "config">,
    dests: string[],
    confirm: (cands: CreateInput[]) => Promise<Map<string, boolean>>,
    cache?: MetaCache,
): Promise<CreatePlan | null> {
    const roots = [
        ...Object.keys(deps.config.folders),
        ...Object.keys(deps.config.spaces),
    ];
    const { candidates, refusals } = await classifyCreates(
        deps.fs,
        deps.yaml,
        dests,
        roots,
        cache,
    );
    if (candidates.length === 0 && refusals.size === 0) {
        return null;
    }
    const decided = await confirm(candidates);
    const inputs = new Map<string, CreateInput>();
    for (const c of candidates) {
        inputs.set(c.dest, c);
    }
    return { decided, refused: refusals, inputs };
}

/** EMPTY_DOC is the body of a page created empty, to be filled in a second step. */
const EMPTY_DOC = '{"type":"doc","version":1,"content":[]}';

/** Pusher back-ports edited notes to Confluence. It holds the ports for one run. */
export class Pusher {
    constructor(private readonly d: PusherDeps) {}

    /**
     * pushDests pushes each note in order, recording per-page failures without
     * stopping the run. A dest the `plan` marks as a confirmed create is created
     * and restricted rather than updated; one it marks as skipped is left
     * untouched; one it refused fails with the refusal. A `null` plan pushes every
     * dest as an update. Folders new this run are created once and shared across
     * the pages under them.
     */
    async pushDests(
        dests: string[],
        plan: CreatePlan | null = null,
    ): Promise<PushOutcome> {
        const out: PushOutcome = {
            log: "",
            pushed: 0,
            unchanged: 0,
            total: dests.length,
            errors: [],
            warnings: [],
        };
        // folderIds tracks folders created this run so pages sharing a new
        // ancestor directory create it once (see ensureFolders).
        const folderIds = new Map<string, string>();
        for (const dest of dests) {
            const name = pageName(this.d.config.syncRoot, dest);
            this.d.reporter.item(name);

            const refusal = planRefusal(plan, dest);
            if (refusal !== "") {
                out.errors.push(`${name}: ${refusal}`);
                continue;
            }
            const { create, isCand } = planWants(plan, dest);
            if (isCand) {
                if (!create) {
                    const line = `creating ${name} ... skipped\n`;
                    out.log += line;
                    this.d.reporter.log(line);
                    continue;
                }
                try {
                    const input = plan?.inputs.get(dest);
                    if (input === undefined) {
                        throw new Error(
                            "create candidate has no resolved input",
                        );
                    }
                    const { version, reused, warning } = await this.pushCreate(
                        dest,
                        input,
                        folderIds,
                    );
                    out.pushed++;
                    let line = `creating ${name} ... ok (v${version})\n`;
                    for (const title of reused) {
                        line += `      reused existing folder "${title}"\n`;
                    }
                    if (warning !== "") {
                        line += `      warning: ${warning}\n`;
                        out.warnings.push(`${name}: ${warning}`);
                    }
                    out.log += line;
                    this.d.reporter.log(line);
                } catch (err) {
                    out.errors.push(`${name}: ${message(err)}`);
                }
                continue;
            }

            try {
                const { changed, version, warning, lines } =
                    await this.pushOne(dest);
                let line = changed
                    ? `pushing ${name} ... ok (v${version})\n`
                    : `pushing ${name} ... unchanged\n`;
                for (const l of lines) {
                    line += `      ${l}\n`;
                }
                out.log += line;
                this.d.reporter.log(line);
                if (warning !== "") {
                    const warnLine = `      warning: ${warning}\n`;
                    out.log += warnLine;
                    this.d.reporter.log(warnLine);
                    out.warnings.push(`${name}: ${warning}`);
                }
                if (changed) {
                    out.pushed++;
                } else {
                    out.unchanged++;
                }
            } catch (err) {
                out.errors.push(`${name}: ${message(err)}`);
            }
        }
        return out;
    }

    /**
     * pushCreate creates a new Confluence page from the note at `dest`, first
     * ensuring any ancestor folders the plan named exist (see
     * {@link ensureFolders}). The page sets no restrictions of its own, so it
     * inherits who may view it from its parent. The space and parent come from
     * the resolved `input`, not the note's (possibly empty) frontmatter, and the
     * parent is the deepest new folder when this page created its own ancestors.
     * On a create failure past the folders it rolls them back. A note with new
     * images is created in two steps: an empty page, then its images uploaded
     * and its content pushed as v2; a failure in the second step deletes the
     * page, then rolls the folders back. Once the page is live it stamps the new
     * id onto the note before the local refresh, so a later refresh failure
     * still leaves the page tracked rather than re-created.
     * `folderIds` is the run-scoped folder-dedupe map (see {@link pushDests}).
     */
    async pushCreate(
        dest: string,
        input: CreateInput,
        folderIds: Map<string, string>,
    ): Promise<{ version: number; reused: string[]; warning: string }> {
        const { parent, created, reused } = await ensureFolders(
            this.d.client,
            input,
            folderIds,
        );
        // Any failure past this point must also unwind the folders created above,
        // so a rejected page leaves no orphan folder chain behind.
        const fail = async (err: unknown): Promise<never> => {
            await rollbackFolders(this.d.client, folderIds, created);
            throw err instanceof Error ? err : new Error(String(err));
        };

        let edited: string;
        try {
            edited = await this.d.fs.readText(dest);
        } catch (err) {
            return fail(new Error(`reading ${dest}: ${message(err)}`));
        }
        if (hasConflictMarkers(edited)) {
            return fail(
                new Error(
                    `${pageName(this.d.config.syncRoot, dest)}: unresolved ` +
                        "conflict markers; resolve them before pushing",
                ),
            );
        }
        let meta: PushMeta;
        let body: string;
        try {
            const split = splitFrontmatter(edited);
            body = stripCommentDecorations(split.body);
            meta = parseMeta(this.d.yaml.parse(split.frontmatter));
        } catch (err) {
            return fail(err);
        }
        // The space and parent were resolved during planning, so use them, not the
        // possibly empty frontmatter, both to create the page and to stamp it back.
        // The domain and space key a pull would stamp complete the identity, so
        // the note carries the same absolute page URL as a pulled one.
        meta.spaceId = input.spaceId;
        meta.parentId = parent;
        if (meta.domain === "") {
            meta.domain = this.d.config.domain;
        }
        if (meta.spaceKey === "") {
            meta.spaceKey = rootSpaceKey(this.d.config, dest);
        }
        const name = pageName(this.d.config.syncRoot, dest);
        const links = linkMapper(
            this.d.links,
            dest,
            this.d.config.domain,
            this.d.config.host,
        );
        const assets = metaAssets(meta);

        const base: ADF = {
            name,
            id: "",
            title: meta.title,
            version: 0,
            spaceId: meta.spaceId,
            spaceKey: "",
            parentId: parent,
            domain: "",
            doc: { type: "doc" },
        };
        // A page with new images is made in two steps, as an image is uploaded
        // as an attachment of an existing page: first the page is created empty,
        // then the images are uploaded and the full content is pushed as v2.
        let pending: number;
        let docJSON: string;
        try {
            const images = await newImageEdits(
                this.d.fs,
                body,
                assets,
                dest,
                this.d.assetsDir,
            );
            if (images.refusal !== "") {
                throw new Error(images.refusal);
            }
            pending = images.pending;
            // With images, build once with stand-ins first, so a note the lens
            // refuses fails here, before any page exists.
            const stand =
                pending > 0
                    ? await standInImages(
                          this.d.fs,
                          body,
                          assets,
                          dest,
                          this.d.assetsDir,
                      )
                    : null;
            const next = this.d.flavor.reconstruct(base, body, {
                mentions: meta.mentions,
                assets: stand?.assets ?? assets,
                images: stand?.images ?? null,
                links,
            });
            docJSON = pending > 0 ? EMPTY_DOC : JSON.stringify(next.doc);
        } catch (err) {
            return fail(err);
        }

        let id: string;
        let version: number;
        try {
            const res = await this.d.client.createPage({
                spaceId: meta.spaceId,
                title: meta.title,
                parentId: parent,
                docJSON,
            });
            id = res.id;
            version = res.version;
        } catch (err) {
            return fail(err);
        }

        let uploaded: UploadedImage[] = [];
        if (pending > 0) {
            try {
                const up = await uploadNewImages(
                    this.d.client,
                    this.d.fs,
                    id,
                    dest,
                    body,
                    assets,
                    this.d.mintLocalId,
                    this.d.assetsDir,
                );
                uploaded = up.uploaded;
                const next = this.d.flavor.reconstruct(base, body, {
                    mentions: meta.mentions,
                    assets,
                    images: up.images,
                    links,
                });
                docJSON = JSON.stringify(next.doc);
                await this.d.client.updatePage(
                    id,
                    meta.title,
                    version + 1,
                    docJSON,
                );
                version++;
            } catch (err) {
                // Deleting the page takes its attachments with it.
                try {
                    await this.d.client.deletePage(id);
                } catch (delErr) {
                    throw new Error(
                        `${message(err)}; the new empty page ${id} could not be ` +
                            `deleted: ${message(delErr)}`,
                    );
                }
                return fail(err);
            }
        }

        // Stamp the new identity onto the note before the full refresh so a later
        // push updates this page even when the refresh fails mid-way. The folders
        // are live and the page depends on them, so a failure past here does not
        // roll them back.
        meta.pageId = id;
        meta.pageVersion = version;
        try {
            await stampCreateIdentity(this.d.fs, dest, meta);
        } catch (err) {
            throw new Error(
                `page ${id} created but not tracked: ${message(err)}`,
            );
        }
        const indexWarning = await this.indexCreated(dest, meta);
        await canonicalizeImages(
            this.d.fs,
            uploaded,
            dest,
            this.d.assetsDir,
            assets,
        );
        await rememberImages(
            this.d.fs,
            this.d.cacheDir,
            name,
            dest,
            assets,
            uploaded.map((u) => u.localId),
        );
        await refreshAfterPush(
            this.d.fs,
            this.d.cacheDir,
            name,
            dest,
            meta,
            docJSON,
            version,
            assets,
            links,
            this.d.config.margin,
            this.d.flavor,
        );
        return {
            version,
            reused,
            warning: joinWarnings(unmappedWarning(links), indexWarning),
        };
    }

    /**
     * indexCreated adds the page just created from the note at `dest` to the
     * link index, and persists the index when {@link PusherDeps.linksPath} is
     * set, so a link to the new note maps to its page on the next push instead
     * of reaching Confluence as a dead relative href. It returns a warning when
     * the index could not be written; the page is created and tracked either way.
     */
    private async indexCreated(dest: string, meta: PushMeta): Promise<string> {
        const links = this.d.links;
        if (links === null) {
            return "";
        }
        links.add({
            id: meta.pageId,
            dest: pageName(this.d.config.syncRoot, dest),
            url: pageURL(meta.spaceKey, meta.pageId),
            title: meta.title,
            spaceKey: meta.spaceKey,
        });
        if (this.d.linksPath === undefined) {
            return "";
        }
        try {
            await links.write(this.d.fs, this.d.linksPath);
        } catch (err) {
            return `link index not updated: ${message(err)}`;
        }
        return "";
    }

    /**
     * pushOne back-ports the edited note at `dest`. It loads the frontmatter and
     * cached baseline, back-ports the edits with the lens (rebasing onto the live
     * page when the remote moved), and — only when the body or title changed —
     * PUTs the new ADF and refreshes the cache and note to the pushed version.
     *
     * With comments on, an inline thread whose callout and anchor the user both
     * removed is resolved on Confluence after the page update; a note whose only
     * change is such a removal resolves without a page update. A half-removed
     * comment, or a thread changed on Confluence since the pull, fails the push
     * before anything is sent. `lines` reports each resolve.
     *
     * With comments on, each reply draft not held back ({@link PusherDeps.hold})
     * is sent after the page update and before the resolves; a draft a push
     * cannot read fails it before anything is sent. The refreshed note keeps
     * every draft not sent, under its thread.
     */
    async pushOne(dest: string): Promise<{
        changed: boolean;
        version: number;
        warning: string;
        lines: string[];
    }> {
        const { meta, body, rawBody, base, bodyLine } = await loadPushInput(
            this.d.fs,
            this.d.yaml,
            this.d.cacheDir,
            this.d.config,
            dest,
        );
        const name = pageName(this.d.config.syncRoot, dest);
        const drafts = readDrafts(rawBody);
        let sending: Draft[] = [];
        if (this.d.config.comments) {
            checkDrafts(rawBody, bodyLine);
            const held = this.d.hold?.get(dest);
            sending = drafts.filter((d) => held?.has(d.key) !== true);
        }
        const resolutions = await this.planComments(
            meta.pageId,
            name,
            meta.pageVersion,
            rawBody,
        );
        const resolving = new Set(resolutions.map((r) => r.thread.markerRef));
        const assets = metaAssets(meta);
        const links = linkMapper(
            this.d.links,
            dest,
            this.d.config.domain,
            this.d.config.host,
        );
        const force = this.d.force ?? false;
        const edited = await editedImages(
            this.d.fs,
            this.d.cacheDir,
            name,
            dest,
            assets,
        );

        // Upload any user-added local images first so the lens can splice them in;
        // an attachment already uploaded is an orphan until the PUT succeeds, so a
        // failure anywhere below deletes it. Once the page is live `uploaded` is
        // cleared, so a later refresh error never deletes a live attachment.
        let uploaded: UploadedImage[] = [];
        try {
            const up = await uploadNewImages(
                this.d.client,
                this.d.fs,
                meta.pageId,
                dest,
                body,
                assets,
                this.d.mintLocalId,
                this.d.assetsDir,
            );
            uploaded = up.uploaded;

            const next = this.d.flavor.reconstruct(base, body, {
                mentions: meta.mentions,
                assets,
                images: up.images,
                links,
                force,
                bodyLine,
            });
            hoistDocEdgeSpaces(next.doc);
            const docJSON = JSON.stringify(next.doc);
            if (
                docJSON === JSON.stringify(base.doc) &&
                meta.title === base.title &&
                edited.length === 0
            ) {
                await deleteAttachments(this.d.client, uploaded);
                uploaded = [];
                if (resolutions.length === 0 && sending.length === 0) {
                    return {
                        changed: false,
                        version: meta.pageVersion,
                        warning: "",
                        lines: [],
                    };
                }
                // Only comments changed: send replies, resolve, no page update.
                const sent = await this.sendReplies(meta.pageId, sending);
                const res = await this.resolveAll(resolutions);
                const refreshed = await this.refreshNote(
                    dest,
                    name,
                    meta,
                    JSON.stringify(base.doc),
                    meta.pageVersion,
                    assets,
                    links,
                    unsent(drafts, sent.sent),
                );
                return {
                    changed: sent.posted > 0 || res.resolved > 0,
                    version: meta.pageVersion,
                    warning: joinWarnings(sent.warning, res.warning, refreshed),
                    lines: [...sent.lines, ...res.lines],
                };
            }

            // An edited image goes up as a new version of its attachment. A
            // version can't be taken back, so a failed page update below
            // leaves it on Confluence; the page still shows the old version
            // when the new one has its own fileId.
            const versions = await uploadImageVersions(
                this.d.client,
                this.d.fs,
                meta.pageId,
                base.doc,
                edited,
            );
            const pushed = await pushDoc(
                this.d.client,
                meta,
                base,
                body,
                assets,
                up.images,
                links,
                docJSON,
                this.d.flavor,
                force,
                this.d.dropComments ?? false,
                bodyLine,
                resolving,
            );
            const sentJSON = applyImageVersions(pushed.docJSON, versions);
            await this.d.client.updatePage(
                meta.pageId,
                meta.title,
                pushed.version,
                sentJSON,
            );

            // The remote is now updated: the push has SUCCEEDED and must never be
            // reported as failed by a later local-refresh error. Clear the
            // uploaded list (the attachments are live and must survive) and, from
            // here on, treat every local step as best-effort — resolving removed
            // comments, stamping the new version and refreshing the cache/note.
            // Persisting the version to the note first means a refresh failure
            // cannot leave the note stale at the old version, which would wrongly
            // re-enter the merge path next push; the refresh problem is surfaced
            // as a warning, not a hard failure.
            const pushedImages = uploaded;
            uploaded = [];
            meta.pageVersion = pushed.version;
            const sent = await this.sendReplies(meta.pageId, sending);
            const res = await this.resolveAll(resolutions);
            let warning = joinWarnings(
                pushed.warning,
                sent.warning,
                res.warning,
                unmappedWarning(links),
            );
            try {
                await stampPushedVersion(this.d.fs, dest, pushed.version);
                await canonicalizeImages(
                    this.d.fs,
                    pushedImages,
                    dest,
                    this.d.assetsDir,
                    assets,
                );
                await renameImageVersions(
                    this.d.fs,
                    dest,
                    this.d.assetsDir,
                    assets,
                    versions,
                );
                await rememberImages(
                    this.d.fs,
                    this.d.cacheDir,
                    name,
                    dest,
                    assets,
                    [...versions.keys(), ...pushedImages.map((u) => u.localId)],
                );
                warning = joinWarnings(
                    warning,
                    await this.refreshNote(
                        dest,
                        name,
                        meta,
                        sentJSON,
                        pushed.version,
                        assets,
                        links,
                        unsent(drafts, sent.sent),
                    ),
                );
            } catch (err) {
                warning = joinWarnings(
                    warning,
                    `pushed v${pushed.version} but refreshing the local ` +
                        `copy failed: ${message(err)}`,
                );
            }
            return {
                changed: true,
                version: pushed.version,
                warning,
                lines: [...sent.lines, ...res.lines],
            };
        } catch (err) {
            await deleteAttachments(this.d.client, uploaded);
            throw err;
        }
    }

    /**
     * planComments returns the threads the note at `name` dropped and that push
     * should resolve, matched against Confluence. It is empty with comments off.
     * It throws on a half-removed comment ({@link planResolves}) or a thread
     * changed since the pull ({@link checkDrift}), before any write.
     */
    private async planComments(
        pageId: string,
        name: string,
        version: number,
        rawBody: string,
    ): Promise<Resolution[]> {
        if (!this.d.config.comments) {
            return [];
        }
        const threads = planResolves(
            await readRecord(this.d.fs, this.d.cacheDir, name),
            rawBody,
            await readBaseBody(this.d.fs, this.d.cacheDir, name, version),
        );
        if (threads.length === 0) {
            return [];
        }
        return checkDrift(threads, await this.d.client.fetchComments(pageId));
    }

    /**
     * sendReplies sends `drafts` against the page's live comments
     * ({@link sendDrafts}); `posted` counts the replies it created. It never
     * throws: a failed comment fetch keeps every draft and becomes the warning,
     * since a page update may already stand.
     */
    private async sendReplies(
        pageId: string,
        drafts: Draft[],
    ): Promise<{
        sent: Draft[];
        posted: number;
        lines: string[];
        warning: string;
    }> {
        if (drafts.length === 0) {
            return { sent: [], posted: 0, lines: [], warning: "" };
        }
        try {
            const live = await this.d.client.fetchComments(pageId);
            const out = await sendDrafts(
                this.d.client,
                this.d.config,
                drafts,
                live,
            );
            const posted = out.lines.filter((l) =>
                l.startsWith("replied to"),
            ).length;
            return { ...out, posted };
        } catch (err) {
            return {
                sent: [],
                posted: 0,
                lines: [],
                warning: `sending replies failed: ${message(err)}`,
            };
        }
    }

    /**
     * resolveAll resolves each pending thread on Confluence, reporting one line
     * per thread. A thread already done is reported, not resolved; a failed
     * resolve becomes a warning, never an error, so the push stands.
     */
    private async resolveAll(
        resolutions: Resolution[],
    ): Promise<{ lines: string[]; warning: string; resolved: number }> {
        const lines: string[] = [];
        const failed: string[] = [];
        let resolved = 0;
        for (const r of resolutions) {
            if (r.live === null) {
                lines.push(`${r.done} comment ${describe(r.thread)}`);
                continue;
            }
            try {
                await this.d.client.resolveInlineComment(r.live);
                resolved++;
                lines.push(`resolved comment ${describe(r.thread)}`);
            } catch (err) {
                failed.push(`id:${r.thread.id} (${message(err)})`);
            }
        }
        const warning =
            failed.length === 0
                ? ""
                : `resolving comment(s) failed: ${failed.join(", ")}`;
        return { lines, warning, resolved };
    }

    /**
     * refreshNote rewrites the cache and note from `docJSON` at `version` (see
     * {@link refreshAfterPush}), weaving in the page's comments as they stand
     * now when comments are on, and putting the reply drafts `keep` back. A
     * failed comment fetch renders none and returns a warning; the next pull
     * brings them back.
     */
    private async refreshNote(
        dest: string,
        name: string,
        meta: PushMeta,
        docJSON: string,
        version: number,
        assets: Record<string, string>,
        links: ReturnType<typeof linkMapper>,
        keep: Draft[] = [],
    ): Promise<string> {
        let comments: PageComments | undefined;
        let warning = "";
        if (this.d.config.comments) {
            try {
                comments = await this.d.client.fetchComments(meta.pageId);
            } catch (err) {
                comments = { inline: [], footer: [] };
                warning =
                    `fetching comments to refresh the note failed: ` +
                    `${message(err)}; pull to bring them back`;
            }
        }
        await refreshAfterPush(
            this.d.fs,
            this.d.cacheDir,
            name,
            dest,
            meta,
            docJSON,
            version,
            assets,
            links,
            this.d.config.margin,
            this.d.flavor,
            comments,
            keep,
        );
        return warning;
    }
}

/**
 * PreflightClass classifies a push candidate against its cached base and its
 * remote version:
 *
 * - `new` — no page id; a push would create it.
 * - `modified` — a push would change the page; the remote has not moved.
 * - `unchanged` — a push would change nothing; the remote has not moved.
 * - `remote-moved` — the remote moved ahead of the base; no local change.
 * - `diverged` — the remote moved ahead and a push would change the page.
 * - `refused` — a push would be refused; `reason` says why.
 * - `skip` — the note could not be checked; `reason` says why.
 */
export type PreflightClass =
    | "new"
    | "modified"
    | "unchanged"
    | "remote-moved"
    | "diverged"
    | "refused"
    | "skip";

/** PreflightEntry is one candidate's local/remote version comparison. */
export interface PreflightEntry {
    dest: string;
    name: string;
    pageId: string;
    localBase: number;
    remoteVersion: number;
    cls: PreflightClass;
    reason: string;
    /** The comments a push would resolve (id and highlighted text), one per line. */
    resolves: string[];
    /** The reply drafts the note holds, in note order. */
    replies: PendingReply[];
}

/** PreflightDeps are the ports a {@link pushPreflight} run reads. */
export interface PreflightDeps {
    client: ConfluenceClient;
    fs: FileSystem;
    yaml: Yaml;
    config: Config;
    /** Device-local ADF cache dir, holding each note's base `.vN.json` and render. */
    cacheDir: string;
    /** The shared media folder, searched for an image not found next to a note. */
    assetsDir: string;
    /** The Markdown flavor that rendered the notes, used to reconstruct them. */
    flavor: Flavor;
    /** The link index, or null to disable link rewriting, exactly as push uses it. */
    links: LinkIndex | null;
}

/** PreflightOptions tunes a {@link pushPreflight} run. */
export interface PreflightOptions {
    /**
     * Throw when the bulk remote-version lookup fails, instead of marking every
     * managed page `skip` — for `status`, which reports nothing when Confluence
     * cannot be reached.
     */
    strict?: boolean;
}

/**
 * pushPreflight classifies each dest before a push (see {@link PreflightClass}).
 * A note with no readable frontmatter is `skip`; one with no page id is `new`.
 * For a managed page it asks whether a push would actually change the page (see
 * {@link localChange}) — not whether the bytes differ — and compares the local
 * base version (`docket_page_version`) with the current remote version. A base missing
 * from the cache is fetched from Confluence and cached first. The remote
 * versions come from one bulk {@link ConfluenceClient.fetchPageVersions} call
 * rather than a fetch per page, so a whole preview costs a handful of requests.
 * A page absent from that response (deleted or not visible) is `skip`; a
 * transport failure marks every looked-up page `skip` with the error as the
 * reason, or throws when `opts.strict` is set. Otherwise it never throws, so one
 * bad page does not sink the preview. Results stay in `dests` order.
 */
export async function pushPreflight(
    deps: PreflightDeps,
    dests: string[],
    cache?: MetaCache,
    opts: PreflightOptions = {},
): Promise<PreflightEntry[]> {
    const { client, fs, yaml, config } = deps;
    const out: (PreflightEntry | null)[] = new Array(dests.length).fill(null);
    const pending: {
        idx: number;
        dest: string;
        name: string;
        meta: PushMeta;
    }[] = [];

    // Read every note's frontmatter first, settling the classes that need no
    // remote lookup and collecting the managed pages whose versions we fetch.
    for (let idx = 0; idx < dests.length; idx++) {
        const dest = dests[idx] ?? "";
        const name = pageName(config.syncRoot, dest);
        const meta = await readMeta(cache, fs, yaml, dest);
        if (meta === null) {
            out[idx] = entry(dest, name, "", 0, 0, "skip", "unreadable note");
        } else if (meta.pageId === "") {
            const refusal = await newNoteRefusal(deps, dest, meta);
            out[idx] = entry(
                dest,
                name,
                "",
                meta.pageVersion,
                0,
                refusal === "" ? "new" : "refused",
                refusal,
            );
        } else {
            pending.push({ idx, dest, name, meta });
        }
    }

    // One bulk call fetches the current version of every managed page. A
    // transport failure marks the whole batch skip rather than sinking the view.
    let versions: Map<string, number>;
    try {
        versions = await client.fetchPageVersions(
            pending.map((p) => p.meta.pageId),
        );
    } catch (err) {
        if (opts.strict === true) {
            throw err;
        }
        for (const p of pending) {
            out[p.idx] = entry(
                p.dest,
                p.name,
                "",
                p.meta.pageVersion,
                0,
                "skip",
                message(err),
            );
        }
        return out as PreflightEntry[];
    }

    for (const p of pending) {
        const { pageId, pageVersion } = p.meta;
        const remote = versions.get(pageId);
        if (remote === undefined) {
            out[p.idx] = entry(
                p.dest,
                p.name,
                "",
                pageVersion,
                0,
                "skip",
                "page not found on Confluence",
            );
            continue;
        }
        const local = await localChange(deps, p.dest, p.name, p.meta);
        const moved = remote > pageVersion;
        let cls: PreflightClass;
        if (local.refusal !== "") {
            cls = "refused";
        } else if (local.changed) {
            cls = moved ? "diverged" : "modified";
        } else {
            cls = moved ? "remote-moved" : "unchanged";
        }
        out[p.idx] = entry(
            p.dest,
            p.name,
            pageId,
            pageVersion,
            remote,
            cls,
            local.refusal,
            local.resolves,
            local.replies,
        );
    }
    return out as PreflightEntry[];
}

/**
 * newNoteRefusal returns why creating the page of the new note at `dest` would
 * be refused by its images (see {@link newImageEdits}), or `""`. An unreadable
 * note is left to the create, which reports it.
 */
async function newNoteRefusal(
    deps: PreflightDeps,
    dest: string,
    meta: PushMeta,
): Promise<string> {
    let body: string;
    try {
        body = stripCommentDecorations(
            splitFrontmatter(await deps.fs.readText(dest)).body,
        );
    } catch {
        return "";
    }
    const images = await newImageEdits(
        deps.fs,
        body,
        metaAssets(meta),
        dest,
        deps.assetsDir,
    );
    return images.refusal;
}

/** LocalChange is what a push of a note would do, judged from local state. */
interface LocalChange {
    /** A push would update the page or resolve a comment. */
    changed: boolean;
    /** Why a push would be refused; empty when it would not be. */
    refusal: string;
    /** The comments a push would resolve, as {@link PreflightEntry.resolves}. */
    resolves: string[];
    /** The note's reply drafts, as {@link PreflightEntry.replies}. */
    replies: PendingReply[];
}

/**
 * localChange decides whether pushing the note at `dest` would change its page,
 * running the same local steps a push does — conflict-marker check, image
 * detection, comment and reply-draft planning, and the Put lens — without any
 * write to Confluence. A note byte-identical to its cached base render is
 * unchanged without reconstructing (the render↔reconstruct round-trip law).
 * Otherwise the note is changed when it adds an image, would resolve a
 * comment, holds a reply draft that can be sent, or
 * reconstructs to ADF or a title that differ from the cached base; the
 * edge-space correction a push also writes ({@link hoistDocEdgeSpaces}) does
 * not count on its own. Any error a push would raise on these steps becomes
 * the `refusal`. A base version missing
 * from the cache is fetched and cached first ({@link ensureBase}); a failed
 * fetch is a refusal too, since a push could not run without it.
 */
async function localChange(
    deps: PreflightDeps,
    dest: string,
    name: string,
    meta: PushMeta,
): Promise<LocalChange> {
    const { fs, yaml, config, cacheDir, flavor } = deps;
    const none: LocalChange = {
        changed: false,
        refusal: "",
        resolves: [],
        replies: [],
    };
    // An image whose file was replaced changes the page with the note as is.
    const edited =
        (await editedImages(fs, cacheDir, name, dest, metaAssets(meta)))
            .length > 0;
    if (
        !edited &&
        (await unchangedLocally(fs, cacheDir, name, meta.pageVersion, dest))
    ) {
        return none;
    }
    try {
        await ensureBase(deps, name, meta);
        const { body, rawBody, base, bodyLine } = await loadPushInput(
            fs,
            yaml,
            cacheDir,
            config,
            dest,
        );
        const resolves = config.comments
            ? planResolves(
                  await readRecord(fs, cacheDir, name),
                  rawBody,
                  await readBaseBody(fs, cacheDir, name, meta.pageVersion),
              ).map(describe)
            : [];
        const replies = config.comments
            ? pendingReplies(rawBody, bodyLine)
            : [];
        const assets = metaAssets(meta);
        const images = await newImageEdits(
            fs,
            body,
            assets,
            dest,
            deps.assetsDir,
        );
        if (images.refusal !== "") {
            return { ...none, refusal: refusalReason(images.refusal, name) };
        }
        if (
            edited ||
            images.pending > 0 ||
            resolves.length > 0 ||
            replies.some((r) => r.mark === "")
        ) {
            return { changed: true, refusal: "", resolves, replies };
        }
        const next = flavor.reconstruct(base, body, {
            mentions: meta.mentions,
            assets,
            images: [],
            links: linkMapper(deps.links, dest, config.domain, config.host),
            force: false,
            bodyLine,
        });
        const changed =
            JSON.stringify(next.doc) !== JSON.stringify(base.doc) ||
            meta.title !== base.title;
        return { changed, refusal: "", resolves, replies };
    } catch (err) {
        return { ...none, refusal: refusalReason(message(err), name) };
    }
}

/** ReplyCandidate is one reply draft a push would send, with its note. */
export interface ReplyCandidate extends PendingReply {
    dest: string;
}

/**
 * collectReplies lists the reply drafts of the notes at `dests`, for a push to
 * ask which to send. A note it cannot read, and one whose drafts a push would
 * refuse, is left out: the push itself reports it.
 */
export async function collectReplies(
    fs: FileSystem,
    dests: string[],
): Promise<ReplyCandidate[]> {
    const out: ReplyCandidate[] = [];
    for (const dest of dests) {
        try {
            const { body, bodyLine } = splitFrontmatter(
                await fs.readText(dest),
            );
            for (const r of pendingReplies(body, bodyLine)) {
                out.push({ dest, ...r });
            }
        } catch {
            // Unreadable, or refused: the push reports it.
        }
    }
    return out;
}

/**
 * pendingReplies lists the reply drafts of note body `rawBody` for a push
 * review, each with the author of the thread it answers. It throws, like a
 * push, on a draft a push cannot read ({@link checkDrafts}).
 */
function pendingReplies(rawBody: string, bodyLine: number): PendingReply[] {
    checkDrafts(rawBody, bodyLine);
    return readDrafts(rawBody).map((d) => ({
        key: d.key,
        to: threadOf(rawBody, d.threadId)?.author ?? "",
        text: d.text,
        mark: d.mark,
    }));
}

/**
 * refusalReason trims a push error down to its reason for a preflight row,
 * which already names the page: a leading `push: ` or `<name>: ` is dropped.
 */
function refusalReason(msg: string, name: string): string {
    for (const prefix of ["push: ", `${name}: `]) {
        if (msg.startsWith(prefix)) {
            return msg.slice(prefix.length);
        }
    }
    return msg;
}

/**
 * ensureBase makes sure the cache holds the base ADF (`.vN.json`) of the note's
 * recorded version, fetching that version from Confluence and caching it when
 * it is missing — a fresh clone or a pruned cache — so the note can be compared
 * against its true base instead of looking changed. Only the ADF is cached: it
 * is all a push needs, and the base render a pull writes also carries comment
 * callouts and image assets that only a pull resolves. A note with no recorded
 * version is left for {@link loadPushInput} to reject.
 */
async function ensureBase(
    deps: PreflightDeps,
    name: string,
    meta: PushMeta,
): Promise<void> {
    if (meta.pageVersion === 0) {
        return;
    }
    const path = posixJoin(
        deps.cacheDir,
        cacheFileName(name, meta.pageVersion),
    );
    if (await deps.fs.exists(path)) {
        return;
    }
    const data = await deps.client.fetchPage(meta.pageId, meta.pageVersion);
    await writePage(deps.fs, path, {
        name,
        id: meta.pageId,
        title: data.title,
        version: meta.pageVersion,
        spaceId: data.spaceId !== "" ? data.spaceId : meta.spaceId,
        parentId: meta.parentId,
        spaceKey: meta.spaceKey,
        domain: meta.domain,
        adf: data.adf,
    });
}

/** entry builds a {@link PreflightEntry}; keeps {@link pushPreflight} terse. */
function entry(
    dest: string,
    name: string,
    pageId: string,
    localBase: number,
    remoteVersion: number,
    cls: PreflightClass,
    reason: string,
    resolves: string[] = [],
    replies: PendingReply[] = [],
): PreflightEntry {
    return {
        dest,
        name,
        pageId,
        localBase,
        remoteVersion,
        cls,
        reason,
        resolves,
        replies,
    };
}

/**
 * loadPushInput reads the edited note, splits and parses its frontmatter, and
 * loads the cached baseline ADF of the recorded version. `body` is the note body
 * stripped of comment decorations; `rawBody` keeps them. It throws when the
 * frontmatter lacks the page id or version needed to push.
 */
export async function loadPushInput(
    fs: FileSystem,
    yaml: Yaml,
    cacheDir: string,
    config: Config,
    dest: string,
): Promise<{
    meta: PushMeta;
    body: string;
    rawBody: string;
    base: ADF;
    bodyLine: number;
}> {
    let edited: string;
    try {
        edited = await fs.readText(dest);
    } catch (err) {
        throw new Error(`reading ${dest}: ${message(err)}`);
    }
    if (hasConflictMarkers(edited)) {
        throw new Error(
            `${pageName(config.syncRoot, dest)}: unresolved conflict markers; ` +
                "resolve them before pushing",
        );
    }
    const { frontmatter, body: rawBody, bodyLine } = splitFrontmatter(edited);
    // Drop the read-only comment decorations before the body reaches the lens, so
    // the reconstructed ADF is the comment-free document Confluence expects.
    const body = stripCommentDecorations(rawBody);
    const meta = parseMeta(yaml.parse(frontmatter));
    if (meta.pageId === "" || meta.pageVersion === 0) {
        throw new Error(`frontmatter lacks ${FM.pageId} or ${FM.pageVersion}`);
    }
    const base = await readCache(
        fs,
        cacheDir,
        pageName(config.syncRoot, dest),
        meta.pageVersion,
    );
    return { meta, body, rawBody, base, bodyLine };
}

/**
 * unchangedLocally reports whether the note at `dest` is byte-identical to the
 * cached render of its base `version` — the exact text pull or the last push
 * wrote to both. When they match the note carries no local edit, so a push would
 * reconstruct the baseline and PUT nothing (the render↔reconstruct round-trip
 * law), and preflight need not reconstruct it. It compares whole files, so a
 * title or body edit is caught; a missing cache render (fresh clone, pruned
 * cache) or an unreadable note returns false, leaving the note to the full
 * {@link localChange} check. `name` is the syncRoot-relative page name.
 */
async function unchangedLocally(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    version: number,
    dest: string,
): Promise<boolean> {
    try {
        const note = await fs.readText(dest);
        const cached = await fs.readText(
            posixJoin(cacheDir, mdCacheName(name, version)),
        );
        return note === cached;
    } catch {
        return false;
    }
}

/**
 * readBaseBody returns the body of the cached render of page `name` at
 * `version` — the note as it was pulled — or null when that render is not
 * cached or has no readable frontmatter.
 */
async function readBaseBody(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    version: number,
): Promise<string | null> {
    try {
        const text = await fs.readText(
            posixJoin(cacheDir, mdCacheName(name, version)),
        );
        return splitFrontmatter(text).body;
    } catch {
        return null;
    }
}

/** mdCacheName is the cached-render (`.vN.md`) filename for page `name`. */
function mdCacheName(name: string, version: number): string {
    const json = cacheFileName(name, version);
    return `${json.slice(0, -".json".length)}.md`;
}

/** readCache reads and parses the cached ADF wrapper for a page version. */
async function readCache(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    version: number,
): Promise<ADF> {
    const base = name.endsWith(".md") ? name.slice(0, -3) : name;
    const path = posixJoin(cacheDir, `${base}.v${version}.json`);
    let data: string;
    try {
        data = await fs.readText(path);
    } catch (err) {
        throw new Error(`reading cached baseline v${version}: ${message(err)}`);
    }
    return newADF(data);
}

/**
 * pushDoc fetches the live page and returns the ADF JSON and version to PUT. When
 * the remote still matches the note's base version it pushes `docJSON` at the next
 * version; when it has moved on it rebases via {@link mergeOntoLive}. Either way,
 * the live page's inline-comment anchors are grafted onto the outgoing body (see
 * {@link preserveLiveComments}), and unless `dropComments` is set an open
 * comment the edit would still detach is moved to the nearest remaining text,
 * which the returned warning names (see {@link keepDetachedComments}).
 */
async function pushDoc(
    client: ConfluenceClient,
    meta: PushMeta,
    base: ADF,
    body: string,
    assets: Record<string, string>,
    images: NewImage[],
    links: ReturnType<typeof linkMapper>,
    docJSON: string,
    flavor: Flavor,
    force: boolean,
    dropComments: boolean,
    bodyLine: number,
    resolving: Set<string>,
): Promise<{ docJSON: string; version: number; warning: string }> {
    const data = await client.fetchPage(meta.pageId);
    const live = liveADF(data);
    const pushed =
        data.version === meta.pageVersion
            ? { docJSON, version: meta.pageVersion + 1 }
            : mergeOntoLive(
                  base,
                  live,
                  meta,
                  body,
                  assets,
                  images,
                  links,
                  flavor,
                  force,
                  bodyLine,
              );
    const out = preserveLiveComments(pushed.docJSON, live);
    if (dropComments) {
        return { docJSON: out, version: pushed.version, warning: "" };
    }
    const kept = await keepDetachedComments(
        client,
        meta.pageId,
        live,
        out,
        resolving,
    );
    return { ...kept, version: pushed.version };
}

/**
 * keepDetachedComments keeps every open inline comment the outgoing body would
 * detach: one whose anchor mark is on the live page but on no text of
 * `docJSON`, because the edit rewrote the commented words beyond a near-match.
 * Confluence keeps such a thread open but anchorless, so it silently vanishes
 * from the page; instead each one is moved onto the nearest remaining text (see
 * {@link relocateComments}) and the returned warning names it, so the push goes
 * on and the thread stays visible close to where it was asked. A resolved
 * comment losing its anchor is no loss and is left detached. It throws only
 * when an open comment has no block left to move to. The comments are fetched
 * only when some anchor is actually missing, so the common push costs no extra
 * request.
 */
async function keepDetachedComments(
    client: ConfluenceClient,
    pageId: string,
    live: ADF,
    docJSON: string,
    resolving: Set<string>,
): Promise<{ docJSON: string; warning: string }> {
    const doc = JSON.parse(docJSON) as Node;
    const kept = annotationIds(doc);
    const lost = [...annotationIds(live.doc)].filter((id) => !kept.has(id));
    if (lost.length === 0) {
        return { docJSON, warning: "" };
    }
    const { inline } = await client.fetchComments(pageId);
    const detached = inline.filter(
        (c) =>
            c.resolution !== "resolved" &&
            lost.includes(c.markerRef) &&
            !resolving.has(c.markerRef),
    );
    if (detached.length === 0) {
        return { docJSON, warning: "" };
    }
    const moved = new Set(
        relocateComments(
            doc,
            collectDocAnnotationRuns(live.doc),
            new Set(detached.map((c) => c.markerRef)),
        ),
    );
    const names = (cs: typeof detached) =>
        cs.map((c) => `"${clip(c.anchorText)}"`).join(", ");
    const stuck = detached.filter((c) => !moved.has(c.markerRef));
    if (stuck.length > 0) {
        throw new Error(
            `push: the edit would detach ${stuck.length} open Confluence ` +
                `comment(s), with no text left to move them to: ` +
                `${names(stuck)}; push with --drop-comments to detach them`,
        );
    }
    return {
        docJSON: JSON.stringify(doc),
        warning:
            `moved ${detached.length} open Confluence comment(s), whose ` +
            `highlighted text the edit rewrote, to the nearest remaining ` +
            `text: ${names(detached)}`,
    };
}

/** clip shortens s to at most 40 characters for an error message. */
function clip(s: string): string {
    return s.length <= 40 ? s : `${s.slice(0, 39)}…`;
}

/**
 * preserveLiveComments re-anchors the live Confluence page's inline-comment marks
 * onto the outgoing body before it is PUT. Confluence owns these `annotation`
 * marks and uses them as each comment's anchor, so a body update that drops one
 * makes the comment vanish. The reconstruct already carries a comment forward on
 * an unedited block and re-anchors it across an edit that keeps the commented
 * text ({@link reanchorAnnotations}), but its source is the possibly-stale local
 * baseline; grafting from the live page (the authoritative source) closes the
 * gap, and a comment whose anchor is already present is left untouched. A comment
 * whose commented text the edit rewrote is still the one unavoidable loss (see
 * {@link graftComments}). With no live comments this is a cheap no-op.
 */
function preserveLiveComments(docJSON: string, live: ADF): string {
    const runs = collectDocAnnotationRuns(live.doc);
    if (runs.length === 0) {
        return docJSON;
    }
    const doc = JSON.parse(docJSON) as Node;
    graftComments(doc, runs);
    return JSON.stringify(doc);
}

/**
 * mergeOntoLive rebases the local edits onto the live remote version after the
 * two diverged: it three-way merges the edited body against the live document
 * over the cached baseline, reconstructs the merged ADF with the lens, and returns
 * the encoded document and the version to push (live's plus one). A block or title
 * edited on both sides is a conflict. When only the remote changed the title, meta
 * adopts it so the push does not revert it.
 */
function mergeOntoLive(
    base: ADF,
    live: ADF,
    meta: PushMeta,
    body: string,
    assets: Record<string, string>,
    images: NewImage[],
    links: ReturnType<typeof linkMapper>,
    flavor: Flavor,
    force: boolean,
    bodyLine: number,
): { docJSON: string; version: number } {
    const conflict = (detail: string): never => {
        throw new Error(
            `conflict: local base v${meta.pageVersion} but remote is ` +
                `v${live.version}; re-pull first: ${detail}`,
        );
    };
    if (
        meta.title !== base.title &&
        live.title !== base.title &&
        meta.title !== live.title
    ) {
        conflict(
            `title changed both sides (local "${meta.title}", ` +
                `remote "${live.title}")`,
        );
    } else if (meta.title === base.title) {
        meta.title = live.title; // only the remote changed it; adopt it
    }

    // Only a genuine version/merge conflict earns the "re-pull first" guidance:
    // the three-way merge failing means the two sides edited the same block, and
    // re-pulling is how the user resolves it. The reconstruct that follows can
    // fail for a different reason — an edit the lens laws refuse to back-port
    // (e.g. changing a table's column count) — and re-pulling cannot fix that, so
    // its honest message must propagate exactly as it does on the in-sync path.
    let merged: string;
    try {
        merged = merge3Links(base, live, body, assets, links, bodyLine);
    } catch (err) {
        if (err instanceof MergeConflictError) {
            return conflict(message(err));
        }
        throw err;
    }
    const next = flavor.reconstruct(live, merged, {
        mentions: meta.mentions,
        assets,
        images,
        links,
        force,
        bodyLine,
    });
    hoistDocEdgeSpaces(next.doc);
    return { docJSON: JSON.stringify(next.doc), version: live.version + 1 };
}

/** unsent returns `drafts` without the ones in `sent`. */
function unsent(drafts: Draft[], sent: Draft[]): Draft[] {
    return drafts.filter((d) => !sent.includes(d));
}

/**
 * withDrafts returns the rendered note `md` with the reply drafts `keep` put
 * back after their threads ({@link placeDrafts}), marking a draft whose thread
 * the page's `comments` no longer show.
 */
function withDrafts(
    md: string,
    keep: Draft[],
    comments: PageComments | undefined,
): string {
    if (keep.length === 0) {
        return md;
    }
    const { body } = splitFrontmatter(md);
    const at = md.lastIndexOf(body);
    const placed = placeDrafts(body, keep, (id) => threadGone(comments, id));
    return md.slice(0, at) + placed + md.slice(at + body.length);
}

/**
 * refreshAfterPush rewrites the ADF cache and the rendered Markdown (cache `.md`
 * and the note) for the pushed version, so the local state matches what was
 * pushed and the next push has a correct baseline. The note also gets the
 * reply drafts `keep` back; the cache render never carries drafts.
 */
async function refreshAfterPush(
    fs: FileSystem,
    cacheDir: string,
    name: string,
    dest: string,
    meta: PushMeta,
    docJSON: string,
    version: number,
    assets: Record<string, string>,
    links: ReturnType<typeof linkMapper>,
    margin: number,
    flavor: Flavor,
    comments?: PageComments,
    keep: Draft[] = [],
): Promise<void> {
    const page: Page = {
        name,
        id: meta.pageId,
        title: meta.title,
        version,
        spaceId: meta.spaceId,
        spaceKey: meta.spaceKey,
        parentId: meta.parentId,
        domain: meta.domain,
        adf: docJSON,
    };
    const adfPath = posixJoin(cacheDir, cacheFile(page));
    await writePage(fs, adfPath, page);

    const doc = pageDoc(page);
    const md = flavor.render(doc, {
        assets,
        links,
        margin,
        ...(comments ? { comments: toRenderComments(comments) } : {}),
    })[0];
    const mdCache = `${adfPath.slice(0, -".json".length)}.md`;
    await fs.write(mdCache, md);
    await fs.write(dest, withDrafts(md, keep, comments));
    if (comments) {
        await writeRecord(fs, cacheDir, name, recordThreads(comments, doc));
    }
}

/**
 * unmappedWarning names the local `.md` link targets the push could not map to
 * a Confluence page (see {@link DocLinks.unmapped}): they reached the page as
 * literal relative hrefs, which resolve nowhere — typically a stale link to a
 * moved note, or to a local note never pushed. Empty when there are none.
 */
function unmappedWarning(links: DocLinks | null): string {
    if (links === null || links.unmapped.size === 0) {
        return "";
    }
    const targets = [...links.unmapped].sort().join(", ");
    return (
        "link target(s) map to no Confluence page and were pushed as " +
        `relative hrefs: ${targets}`
    );
}

/** joinWarnings joins non-empty warnings with `; `. */
function joinWarnings(...ws: string[]): string {
    return ws.filter((w) => w !== "").join("; ");
}

/**
 * stampCreateIdentity writes the new page id and version into the note's
 * frontmatter so the note is no longer a create candidate even if the subsequent
 * full refresh fails. Every field a later push needs to stay self-consistent is
 * preserved: the identity (id, title, space, parent), the docket marker, and — so a
 * refresh failure does not strand the note — the space key, domain, mentions, and
 * page images that resolve its assets and mentions on the next push. A successful
 * refresh replaces the whole note. The body is preserved (surrounding blank lines
 * normalized).
 */
async function stampCreateIdentity(
    fs: FileSystem,
    dest: string,
    meta: PushMeta,
): Promise<void> {
    let text: string;
    try {
        text = await fs.readText(dest);
    } catch (err) {
        throw new Error(`reading ${dest}: ${message(err)}`);
    }
    const { body } = splitFrontmatter(text);
    let out = "---\n";
    out += `${FM.mode}: ${MODE_PULL}\n`;
    out += `id: ${goQuote(meta.pageId)}\n`;
    out += `title: ${goQuote(meta.title)}\n`;
    out += `${FM.pageId}: ${goQuote(meta.pageId)}\n`;
    out += `${FM.pageVersion}: ${meta.pageVersion}\n`;
    out += `${FM.spaceId}: ${goQuote(meta.spaceId)}\n`;
    if (meta.parentId !== "") {
        out += `${FM.parentId}: ${goQuote(meta.parentId)}\n`;
    }
    if (meta.spaceKey !== "") {
        out += `${FM.spaceKey}: ${goQuote(meta.spaceKey)}\n`;
    }
    if (meta.domain !== "") {
        out += `${FM.domain}: ${goQuote(meta.domain)}\n`;
    }
    if (meta.pageImages.length > 0) {
        out += `${FM.pageImages}:\n`;
        for (const img of meta.pageImages) {
            out += `  - local_id: ${goQuote(img.localId)}\n`;
            out += `    file: ${goQuote(img.file)}\n`;
            out += `    alt: ${goQuote(img.alt)}\n`;
        }
    }
    const mentionNames = Object.keys(meta.mentions);
    if (mentionNames.length > 0) {
        out += `${FM.mentions}:\n`;
        for (const name of mentionNames) {
            out += `  ${goQuote(name)}: ${goQuote(meta.mentions[name] ?? "")}\n`;
        }
    }
    out += "---\n";
    if (body !== "") {
        out += `${body}\n`;
    }
    await fs.write(dest, out);
}

/**
 * stampPushedVersion advances the `docket_page_version` in an already-managed
 * note's frontmatter in place (replacing a legacy `page_version` line with the
 * prefixed one), preserving every other field and the body verbatim. It is
 * the update-path counterpart to {@link stampCreateIdentity}: called once the
 * remote update has succeeded, before the best-effort refresh, so a refresh
 * failure cannot leave the note stale at the old version and re-enter the merge
 * path on the next push.
 */
async function stampPushedVersion(
    fs: FileSystem,
    dest: string,
    version: number,
): Promise<void> {
    const text = await fs.readText(dest);
    const { frontmatter, body } = splitFrontmatter(text);
    const line = `${FM.pageVersion}: ${version}`;
    const re = new RegExp(`^${fmKeyPattern("pageVersion")}:.*$`, "m");
    const updated = re.test(frontmatter)
        ? frontmatter.replace(re, line)
        : `${frontmatter}${line}\n`;
    let out = `---\n${updated}---\n`;
    if (body !== "") {
        out += `${body}\n`;
    }
    await fs.write(dest, out);
}

/** liveADF builds an ADF document from a fetched live page for the merge/lens. */
function liveADF(data: PageData): ADF {
    return newADF(
        JSON.stringify({
            id: data.id,
            title: data.title,
            version: data.version,
            space_id: data.spaceId,
            parent_id: data.parentId,
            adf: JSON.parse(data.adf),
        }),
    );
}

/** message returns an unknown thrown value's message. */
function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** asObj narrows a parsed value to a record, or `{}`. */
function asObj(v: unknown): Record<string, unknown> {
    return typeof v === "object" && v !== null
        ? (v as Record<string, unknown>)
        : {};
}

/** asStr reads a string, or `""`. */
function asStr(v: unknown): string {
    return typeof v === "string" ? v : "";
}

/** asInt reads a number truncated toward zero, or `0`. */
function asInt(v: unknown): number {
    return typeof v === "number" ? Math.trunc(v) : 0;
}

/** asArr narrows a parsed value to an array, or `[]`. */
function asArr(v: unknown): unknown[] {
    return Array.isArray(v) ? v : [];
}

/** asStrMap reads a string→string map, coercing non-string values. */
function asStrMap(v: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(asObj(v))) {
        out[k] = typeof val === "string" ? val : String(val);
    }
    return out;
}
