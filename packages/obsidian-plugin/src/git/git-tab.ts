// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The panel's Git tab: a Vault | Confluence | <knowledge base> switch between
// the vault's repositories (repos.ts), each with its own state message, change
// list, unticked files, message draft, and commit form over the changes as a
// folder tree (change-tree.ts), with a checkbox per file and per folder. The knowledge-base button names the base picked
// last; its menu picks another (repo-choice.ts). The Vault side adds Pull and
// Push with the ahead and behind counts and the obsidian-git guard banner; a
// knowledge base shows its branch and the buttons its settings card has
// (kb-card.ts, kb-actions.ts), less the commit. Nothing commits on its own,
// and the tab never runs git itself — the controllers do. DOM shell; the
// logic is core's `git/` modules, repos.ts, repo-choice.ts, history.ts,
// change-tree.ts, and guard.ts.

import { type GitChange, KIND_TEXT } from "@docket/core";
import { Notice, setIcon, TFile, TFolder } from "obsidian";
import type docketPlugin from "../main.ts";
import { runKbAction } from "../settings/kb-actions.ts";
import { foldButtons } from "../ui/fold-buttons.ts";
import { RunFolds, SMALL_RUN } from "../ui/run-tree.ts";
import {
    type ChangeFolder,
    changePaths,
    changeTree,
    tickState,
} from "./change-tree.ts";
import type { GitController } from "./controller.ts";
import {
    autoCommits,
    findObsidianGit,
    type PluginRegistry,
    stopAutoCommit,
} from "./guard.ts";
import { firstLine, kbName, kbRepoId, type RepoId } from "./history.ts";
import { kbCardView } from "./kb-card.ts";
import { kbButton, switchButton } from "./kb-switch.ts";
import { type Choice, settleChoice } from "./repo-choice.ts";
import {
    gatherSuggestion,
    messageBox,
    SUGGEST_MS,
    withDeadline,
} from "./suggest.ts";

/** FIXED are the switch's fixed buttons: id, label, and icon. */
const FIXED = [
    ["vault", "Vault", "vault"],
    ["sync", "Confluence", "cloud"],
] as const;

/** Pane is one sub-tab's form state, kept across re-renders. */
interface Pane {
    /** Paths the user unchecked; they stay listed and out of commits. */
    unchecked: Set<string>;
    /** The change-tree folders the user opened or closed. */
    folds: RunFolds;
    /** The message as the user left it; null follows the latest history entry. */
    draft: string | null;
    /** The message box's selection while focused, restored after a re-render. */
    focus: { start: number; end: number } | null;
    /** The message suggested for the ticked changes, "" for none. */
    suggested: string;
    /** The change list and ticked paths the suggestion was asked for. */
    suggestFor: { list: readonly GitChange[]; key: string } | null;
    /** True while the suggestion for suggestFor is worked out. */
    pending: boolean;
}

export class GitTab {
    /** The repository shown and the knowledge base the switch names. */
    private choice: Choice<"vault" | "sync"> = { repo: "vault", kb: null };
    private readonly panes = new Map<RepoId, Pane>();
    /** The knowledge bases checked since the tab was made. */
    private readonly checked = new Set<string>();

    constructor(
        private readonly plugin: docketPlugin,
        private readonly rerender: () => void,
    ) {}

    /** repo is the id of the repository shown. */
    private get repo(): RepoId {
        return this.choice.repo;
    }

    /** git is the controller of the repository shown. */
    private get git(): GitController {
        const repos = this.plugin.repos;
        return repos.get(this.repo) ?? repos.vault;
    }

    /** pane is the form state of the repository shown. */
    private get pane(): Pane {
        let pane = this.panes.get(this.repo);
        if (pane === undefined) {
            pane = {
                unchecked: new Set(),
                folds: new RunFolds(),
                draft: null,
                focus: null,
                suggested: "",
                suggestFor: null,
                pending: false,
            };
            this.panes.set(this.repo, pane);
        }
        return pane;
    }

    /** render draws the tab into `root`. */
    render(root: HTMLElement): void {
        const names = this.plugin.repos.kbNames();
        this.choice = settleChoice(this.choice, names, "vault");
        for (const id of this.panes.keys()) {
            const kb = kbName(id);
            if (kb !== null && !names.includes(kb)) this.panes.delete(id);
        }
        this.renderSwitch(root);
        const kb = kbName(this.repo);
        const git = this.git;
        const st = git.state;
        switch (st.kind) {
            case "unknown":
                this.empty(root, "loader", "Checking the repository…");
                return;
            case "unavailable":
                this.empty(
                    root,
                    "git-branch",
                    "Git needs a vault stored on disk.",
                );
                return;
            case "no-git": {
                const el = this.empty(root, "alert-triangle", "");
                const text = el.querySelector(".docket-empty-text");
                text?.createSpan({ text: "Git not found at " });
                text?.createEl("code", { text: st.path });
                const btn = el.createEl("button", { text: "Set the git path" });
                btn.onclick = () => this.plugin.openSettings();
                return;
            }
            case "no-repo": {
                if (kb !== null) {
                    this.kbProblem(
                        root,
                        `The knowledge base folder ${kb} is not a git clone.`,
                    );
                    return;
                }
                const el = this.empty(
                    root,
                    "git-branch",
                    this.repo === "vault"
                        ? "This vault is not a git repository."
                        : "The sync folder is not a git repository.",
                );
                const btn = el.createEl("button", {
                    cls: "mod-cta",
                    text: "Initialize repository",
                });
                btn.disabled = git.busy;
                btn.onclick = () =>
                    void (this.repo === "vault"
                        ? git.initialize()
                        : this.plugin.repos.initializeSync());
                return;
            }
            case "no-folder":
                if (kb !== null) {
                    this.kbProblem(
                        root,
                        `The knowledge base folder ${kb} does not exist.`,
                    );
                    return;
                }
                this.empty(
                    root,
                    "folder-x",
                    git.root === null
                        ? "No sync folder is set yet. Choose it in the Sync tab."
                        : `The sync folder ${git.root} does not exist.`,
                );
                return;
            case "nested":
                this.empty(
                    root,
                    "alert-triangle",
                    this.repo === "vault"
                        ? "This vault sits inside a git repository rooted above it. The vault must be the repository root."
                        : kb !== null
                          ? `The knowledge base folder ${kb} sits inside a git repository rooted above the vault, not in its own clone.`
                          : "The sync folder sits inside a git repository rooted above the vault. Initialize the vault's own repository first.",
                );
                return;
            case "error":
                this.empty(root, "alert-triangle", `git: ${st.message}`);
                return;
            case "ready":
                break;
        }
        if (this.repo === "vault") this.renderGuard(root);
        if (kb !== null) this.renderKb(root, kb);
        else if (this.repo === "vault") this.renderRemote(root);
        this.renderOutcome(root);
        this.renderChanges(root);
    }

    /**
     * renderSwitch draws the Vault | Confluence switch with change counts,
     * and the knowledge-base button when there is one.
     */
    private renderSwitch(root: HTMLElement): void {
        const bar = root.createDiv({ cls: "docket-history-toggle" });
        const repos = this.plugin.repos;
        for (const [id, label, icon] of FIXED) {
            const el = switchButton(bar, label, icon, repos[id]);
            el.setAttribute("aria-label", `${label} repository`);
            if (id === this.repo) el.addClass("is-active");
            el.onclick = () => {
                this.choice = { ...this.choice, repo: id };
                this.rerender();
            };
        }
        const kb = this.choice.kb;
        if (kb === null) return;
        kbButton(bar, {
            repos,
            kb,
            shown: kbName(this.repo),
            counts: true,
            pick: (name) => this.show(name),
        });
    }

    /** show switches the tab to the knowledge base in folder `name`. */
    private show(name: string): void {
        this.choice = { repo: kbRepoId(name), kb: name };
        this.rerender();
    }

    /**
     * renderKb draws the knowledge base's branch and state line and its
     * buttons, as its settings card has them less the commit, which the
     * form below does: Pull and Push, Propose on a protected branch or a
     * read base, Review & update pin, Resolve, Retry. The first time a base
     * shows, it is checked.
     */
    private renderKb(root: HTMLElement, name: string): void {
        const watch = this.plugin.kbWatch;
        if (!this.checked.has(name)) {
            this.checked.add(name);
            void watch.check(name);
        }
        const s = watch.status(name);
        const row = root.createDiv({ cls: "docket-muted docket-git-branch" });
        setIcon(row.createSpan(), "git-branch");
        const branch = this.git.branch;
        row.createSpan({ text: branch === "" ? "detached HEAD" : branch });
        if (s === undefined) return;
        const v = kbCardView({ ...s, edited: 0 });
        if (v.line !== "" && !v.line.startsWith(`${s.branch} ·`)) {
            row.createSpan({ text: `· ${v.line}` });
        } else if (v.line.startsWith(`${s.branch} ·`)) {
            row.createSpan({ text: v.line.slice(s.branch.length) });
        }
        if (v.warn) row.addClass("docket-source-warn");
        if (v.actions.length === 0) return;
        const acts = root.createDiv({ cls: "docket-git-remote" });
        for (const a of v.actions) {
            const b = acts.createEl("button", {
                cls: a.main ? "mod-cta" : "",
                text: a.label,
            });
            b.disabled = a.disabled || this.git.busy;
            b.onclick = () =>
                void runKbAction(this.plugin.app, this.plugin, name, a.id);
        }
    }

    /**
     * kbProblem says what is wrong with the knowledge base shown and points to
     * the settings, where removing and adding it again clones it afresh.
     */
    private kbProblem(root: HTMLElement, text: string): void {
        const el = this.empty(
            root,
            "alert-triangle",
            `${text} Remove it in the settings and add it again to clone it.`,
        );
        const btn = el.createEl("button", { text: "Open settings" });
        btn.onclick = () => this.plugin.openSettings();
    }

    /** renderRemote draws the vault's Pull and Push with the ahead and behind counts. */
    private renderRemote(root: HTMLElement): void {
        const git = this.git;
        const row = root.createDiv({ cls: "docket-git-remote" });
        const counts = git.counts;
        const pull = row.createEl("button", {
            text: counts === null ? "Pull" : `Pull (${counts.behind})`,
            attr: { "aria-label": "Pull: git pull --rebase --autostash" },
        });
        pull.disabled = git.busy;
        pull.onclick = () => void git.pull();
        const push = row.createEl("button", {
            text: counts === null ? "Push" : `Push (${counts.ahead})`,
            attr: { "aria-label": "Push: git push" },
        });
        push.disabled = git.busy;
        push.onclick = () => void git.push();
        if (counts === null) {
            row.createSpan({
                cls: "docket-muted docket-git-count",
                text: "No upstream branch",
            });
        }
    }

    /** renderOutcome says how the last pull or push went wrong. */
    private renderOutcome(root: HTMLElement): void {
        const r = this.git.remote;
        if (r === null) return;
        const files = "files" in r ? r.files : [];
        let text: string;
        switch (r.kind) {
            case "failed":
                text = r.message;
                break;
            case "conflict":
                text = `Pull stopped: its rebase conflicts, so nothing changed.\n${r.message}`;
                break;
            case "stash-conflict":
                text =
                    "Pulled, but your uncommitted changes conflict with it. " +
                    "They are safe in the git stash; these files hold " +
                    "conflict markers:";
                break;
        }
        const box = root.createDiv({ cls: "docket-error docket-git-error" });
        box.createDiv({ text });
        if (files.length > 0) {
            const list = box.createEl("ul");
            for (const f of files) list.createEl("li", { text: f });
        }
    }

    /** empty draws a centered state message and returns its container. */
    private empty(root: HTMLElement, icon: string, text: string): HTMLElement {
        const el = root.createDiv({ cls: "docket-empty" });
        setIcon(el.createDiv({ cls: "docket-empty-icon" }), icon);
        el.createDiv({ cls: "docket-empty-text", text });
        return el;
    }

    /** renderGuard warns when obsidian-git commits on its own and offers Fix. */
    private renderGuard(root: HTMLElement): void {
        const registry = (
            this.plugin.app as unknown as { plugins?: PluginRegistry }
        ).plugins;
        const og = findObsidianGit(registry);
        if (og === null || !autoCommits(og.settings)) return;
        const banner = root.createDiv({ cls: "docket-error docket-git-guard" });
        setIcon(
            banner.createSpan({ cls: "docket-error-icon" }),
            "alert-triangle",
        );
        banner.createSpan({
            cls: "docket-error-text",
            text: "obsidian-git commits this vault automatically, which mixes its commits with yours. Fix keeps its automatic push and stops its automatic commit.",
        });
        const btn = banner.createEl("button", { text: "Fix" });
        btn.onclick = () => {
            stopAutoCommit(og).then(
                () => this.rerender(),
                (err: unknown) =>
                    new Notice(
                        `docket: changing obsidian-git's settings failed: ${err instanceof Error ? err.message : String(err)}`,
                    ),
            );
        };
    }

    /** renderChanges draws the commit form and the change tree. */
    private renderChanges(root: HTMLElement): void {
        const git = this.git;
        const unchecked = this.pane.unchecked;
        const section = root.createDiv({ cls: "docket-section" });
        const head = section.createDiv({ cls: "docket-section-head" });
        head.createSpan({ cls: "docket-section-title", text: "Changes" });
        const refresh = head.createDiv({
            cls: "clickable-icon docket-icon-btn",
            attr: { "aria-label": "Refresh" },
        });
        setIcon(refresh, "refresh-cw");
        refresh.onclick = () => void git.refresh();
        if (git.error !== "") {
            section.createDiv({ cls: "docket-error", text: git.error });
        }
        const changes = [...git.changes].sort((a, b) =>
            a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
        );
        for (const p of [...unchecked]) {
            if (!changes.some((c) => c.path === p)) unchecked.delete(p);
        }
        if (changes.length === 0) {
            section.createDiv({ cls: "docket-muted", text: "No changes." });
            return;
        }
        const checked = changes.filter((c) => !unchecked.has(c.path));
        this.renderCommit(section, checked);
        this.renderList(section, changes, checked.length);
    }

    /**
     * renderCommit draws the recent-messages picker, the message box, git's
     * error from a rejected commit, and the button committing `checked`.
     */
    private renderCommit(parent: HTMLElement, checked: GitChange[]): void {
        const git = this.git;
        const pane = this.pane;
        const history = this.plugin.commitHistory.get(this.repo);
        if (history.length > 0) {
            const pick = parent.createEl("select", {
                cls: "dropdown docket-git-recent",
                attr: { "aria-label": "Recent commit messages" },
            });
            pick.createEl("option", {
                text: "Recent messages…",
                attr: { value: "", disabled: "", selected: "" },
            });
            history.forEach((m, i) => {
                pick.createEl("option", {
                    text: firstLine(m),
                    value: String(i),
                });
            });
            pick.onchange = () => {
                const m = history[Number(pick.value)];
                if (m === undefined) return;
                pane.draft = m;
                pane.focus = { start: m.length, end: m.length };
                this.rerender();
            };
        }
        this.suggest(checked);
        // An untouched box shows the suggestion, else the latest message.
        const { text } = messageBox({ ...pane, latest: history[0] });
        const area = parent.createEl("textarea", {
            cls: "docket-git-message",
            attr: {
                rows: String(Math.min(8, text.split("\n").length + 1)),
                placeholder: "Commit message",
                "aria-label": "Commit message",
            },
        });
        area.value = text;
        const err = git.commitError;
        if (err !== "") {
            parent.createDiv({
                cls: "docket-error docket-git-error",
                text: err,
            });
        }
        const n = checked.length;
        const btn = parent.createEl("button", {
            cls: "mod-cta docket-git-commit",
            text: n === 1 ? "Commit 1 file" : `Commit ${n} files`,
        });
        // A suggestion made for other ticked changes must not commit.
        const blocked = (): boolean =>
            git.busy ||
            n === 0 ||
            area.value.trim() === "" ||
            messageBox(pane).stale;
        btn.disabled = blocked();
        area.oninput = () => {
            pane.draft = area.value;
            btn.disabled = blocked();
        };
        area.onfocus = () => {
            pane.focus ??= { start: 0, end: 0 };
        };
        // A re-render removes the box; only a real blur forgets the focus.
        area.onblur = () => {
            if (area.isConnected) pane.focus = null;
        };
        area.onselect = area.onkeyup = () => {
            pane.focus = { start: area.selectionStart, end: area.selectionEnd };
        };
        if (pane.focus !== null) {
            const f = pane.focus;
            window.setTimeout(() => {
                area.focus();
                area.setSelectionRange(f.start, f.end);
            }, 0);
        }
        btn.onclick = () => {
            if (blocked()) return;
            void git.commit(checked, area.value.trim()).then((ok) => {
                // The next message starts from the next suggestion.
                if (ok) pane.draft = null;
                this.rerender();
            });
        };
    }

    /**
     * suggest works out the message for the ticked changes in the background
     * when they or the change list changed, and re-renders once it is ready.
     * A later request wins over an earlier one.
     */
    private suggest(checked: GitChange[]): void {
        const git = this.git;
        const pane = this.pane;
        const key = checked.map((c) => `${c.kind}${c.path}`).join("\n");
        const asked = pane.suggestFor;
        if (asked !== null && asked.list === git.changes && asked.key === key)
            return;
        const ask = { list: git.changes, key };
        pane.suggestFor = ask;
        pane.pending = true;
        const vault = this.plugin.app.vault;
        const read = (path: string) =>
            vault.adapter.read(path).catch(() => undefined);
        // A slow suggestion counts as none, so the commit button turns on.
        const asking = gatherSuggestion({
            changes: checked,
            readConfig: () => read("project-config.md"),
            listFolders: (path) => {
                const dir = vault.getAbstractFileByPath(path);
                return dir instanceof TFolder
                    ? dir.children
                          .filter((c) => c instanceof TFolder)
                          .map((c) => c.name)
                    : [];
            },
            baseText: (path) => git.baseText(path),
            readText: read,
            root: git.root ?? "",
        });
        void withDeadline(asking, SUGGEST_MS, "")
            .then((text) => {
                if (pane.suggestFor !== ask) return;
                pane.pending = false;
                pane.suggested = text;
                this.rerender();
            })
            .catch(() => undefined);
    }

    /**
     * renderList draws the select-all header and the changes as a folder
     * tree; `checked` counts the changes whose box is ticked. Folders start
     * closed unless the list is small (SMALL_RUN), as in the Last run tree.
     */
    private renderList(
        parent: HTMLElement,
        changes: GitChange[],
        checked: number,
    ): void {
        const unchecked = this.pane.unchecked;
        const list = parent.createDiv({ cls: "docket-git-list" });
        const head = list.createDiv({ cls: "docket-git-list-head" });
        const all = head.createEl("input", {
            type: "checkbox",
            attr: { "aria-label": "Select all" },
        });
        const full = checked === changes.length;
        all.checked = full;
        all.indeterminate = checked > 0 && !full;
        all.onchange = () => {
            // Unchecked paths stay an exception set: a file that shows up
            // later arrives checked, even after everything was unchecked.
            if (full) for (const c of changes) unchecked.add(c.path);
            else unchecked.clear();
            this.rerender();
        };
        head.createSpan({
            cls: "docket-git-count",
            text: `${checked} of ${changes.length} selected`,
        });
        const tree = changeTree(changes, (p) => this.inRepo(p));
        const small = changes.length <= SMALL_RUN;
        if (tree.folders.length > 0) {
            foldButtons(head, "Expand all", "Collapse all", (open) => {
                this.pane.folds.setAll(tree, open);
                this.rerender();
            });
        }
        this.renderContents(list, tree, small);
    }

    /** renderContents draws a folder's sub-folders, then its files. */
    private renderContents(
        parent: HTMLElement,
        f: ChangeFolder,
        small: boolean,
    ): void {
        for (const sub of f.folders) this.renderFolder(parent, sub, small);
        for (const x of f.files) this.renderFile(parent, x.change, x.name);
    }

    /**
     * renderFolder draws one folder as a collapsible tree item: its checkbox
     * ticks or unticks every change under it, its count, and on hover the
     * pair that opens or closes everything under it.
     */
    private renderFolder(
        parent: HTMLElement,
        f: ChangeFolder,
        small: boolean,
    ): void {
        const pane = this.pane;
        const open = pane.folds.isOpen(f, small);
        const item = parent.createDiv({
            cls: "tree-item docket-run-folder docket-git-folder",
        });
        const self = item.createDiv({
            cls: "tree-item-self is-clickable mod-collapsible",
            attr: { "aria-label": f.path, "data-tooltip-position": "left" },
        });
        const toggle = self.createDiv({ cls: "tree-item-icon collapse-icon" });
        if (!open) toggle.addClass("is-collapsed");
        setIcon(toggle, "right-triangle");
        const state = tickState(f, pane.unchecked);
        const box = self.createEl("input", {
            type: "checkbox",
            attr: { "aria-label": `Select all in ${f.name}` },
        });
        box.checked = state === "all";
        box.indeterminate = state === "some";
        box.onclick = (e) => e.stopPropagation();
        box.onchange = () => {
            for (const p of changePaths(f)) {
                if (state === "all") pane.unchecked.add(p);
                else pane.unchecked.delete(p);
            }
            this.rerender();
        };
        self.createDiv({ cls: "tree-item-inner", text: f.name });
        const end = self.createDiv({ cls: "docket-row-end" });
        foldButtons(
            end,
            `Expand all under ${f.name}`,
            `Collapse all under ${f.name}`,
            (o) => {
                pane.folds.setAll(f, o);
                this.rerender();
            },
        );
        end.createDiv({ cls: "tree-item-flair", text: String(f.total) });
        self.onclick = () => {
            pane.folds.toggle(f, small);
            this.rerender();
        };
        if (!open) return;
        this.renderContents(
            item.createDiv({ cls: "tree-item-children" }),
            f,
            small,
        );
    }

    /** renderFile draws one changed file, named `name`, with its checkbox and badges. */
    private renderFile(parent: HTMLElement, c: GitChange, name: string): void {
        const row = parent.createDiv({
            cls: `tree-item-self docket-git-file is-${c.kind}`,
        });
        const unchecked = this.pane.unchecked;
        const box = row.createEl("input", { type: "checkbox" });
        box.checked = !unchecked.has(c.path);
        box.onchange = () => {
            if (box.checked) unchecked.delete(c.path);
            else unchecked.add(c.path);
            this.rerender();
        };
        row.createSpan({
            cls: "docket-git-kind",
            text: c.kind,
            attr: { "aria-label": KIND_TEXT[c.kind] },
        });
        const label = row.createSpan({ cls: "docket-git-name", text: name });
        row.setAttribute(
            "aria-label",
            c.from === "" ? c.path : `${c.from} → ${c.path}`,
        );
        row.setAttribute("data-tooltip-position", "left");
        if (c.from !== "") {
            row.createSpan({
                cls: "docket-muted docket-git-from",
                text: `from ${this.inRepo(c.from)}`,
            });
        }
        if (c.staged) {
            row.createSpan({ cls: "docket-git-badge", text: "staged" });
        }
        const file = this.plugin.app.vault.getAbstractFileByPath(c.path);
        if (file instanceof TFile) {
            label.addClass("is-clickable");
            label.onclick = () =>
                void this.plugin.app.workspace.getLeaf(false).openFile(file);
        }
    }

    /** inRepo is a vault path relative to the shown repository's root. */
    private inRepo(path: string): string {
        const root = this.git.root ?? "";
        return root === "" ? path : path.slice(root.length + 1);
    }
}
