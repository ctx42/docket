# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`docket` edits Atlassian Confluence pages as local Markdown — from a CLI **or**
from inside Obsidian — with a hard promise: a push applies exactly what changed
or is safely refused, **never corrupting the page**. Confluence stores far more
than Markdown can express (panels, macros, node ids); the round-trip stays
lossless via a *retentive lens* that caches the original ADF (Atlassian
Document Format) on pull and back-ports only changed blocks onto it on push.

A Bun monorepo with five packages around one runtime-neutral engine:

| Package                   | Role                                                                              |
|---------------------------|-----------------------------------------------------------------------------------|
| `@docket/core`            | The engine: ADF↔Markdown lens, sync orchestration, port interfaces. No I/O.       |
| `@docket/docserver`       | Doc server, ported from an earlier Go tool: corpus, BM25, gaps, MCP/REST. No I/O. |
| `@docket/docserver-node`  | Node host for docserver: `node:fs` port, fs watching, HTTP/stdio transports.      |
| `@docket/cli`             | Standalone CLI. Node/Bun port adapters; compiled to one binary with `bun build`.  |
| `@docket/obsidian-plugin` | Obsidian plugin. Obsidian port adapters, settings tab, control-center panel.      |

## Commands

Run from the repo root (Bun-driven workspace):

```sh
bun run typecheck       # tsc -b across all packages (src)
bun run typecheck:test  # tsc against each package's test tsconfig
bun run lint            # biome check
bun run lint:fix        # biome check --write
bun run test            # vitest run — the whole default suite is hermetic (no network)
bun run test:watch      # vitest watch
bun run build           # build plugin bundle + CLI binary
bun run test:coverage   # vitest run --coverage — gates docserver* src (≥95% stmt/line/fn, ≥90% branch)
bun run check           # typecheck + typecheck:test + lint + test:coverage — run before declaring done
```

Single test / focused run (vitest):

```sh
bunx vitest run packages/core/test/sync/merge.test.ts   # one file
bunx vitest run -t 'three-way merge'                    # by test-name pattern
```

CLI from source (picks up edits without a rebuild): `bun packages/cli/src/index.ts <args>`.
Deploy the plugin into a vault: `bun run deploy:plugin /path/to/vault [--link]`.

## Architecture

### Runtime-neutral core (the central contract)

`@docket/core` imports **nothing** from `node:`, `bun:`, `obsidian`,
`electron`, or `@codemirror/*`. All I/O — HTTP, filesystem, clock, env,
streams, YAML, progress — is injected through **ports** (`src/ports/`,
interfaces only). The same orchestration runs under three port implementations:

- CLI adapters — `packages/cli/src/adapters/` (real Node/Bun I/O).
- Plugin adapters — `packages/obsidian-plugin/src/adapters/` (Obsidian Vault API).
- Test fakes — `packages/core/test/support/` (in-memory `memfs`, `http-stub`).

This is enforced, not aspirational: `packages/core/test/boundary.test.ts`
scans `src/` and fails CI on any banned import (Biome's `noNodejsModules`
override on `packages/core/src/**` is a redundant early warning). **When adding
to core, reach for a port — never a `node:` module.** If a capability isn't in
a port yet, add it to the port interface and implement it in all adapters + the
fake.

### The retentive lens (`src/adf/lens/`)

The lossless round-trip is a bidirectional lens between cached ADF and Markdown:

- **Get** (render) — `flavor` renders ADF → Markdown; images pulled to
  `_assets/`, cross-page links rewritten to local `.md`. Content Markdown can't
  express is frozen: block macros as fenced ` ```adf ` blocks, inline nodes as
  `` `adf:…` `` code spans or `%%adf:…%%` comments.
- **Put** (`reconstruct.ts`) — diffs edited blocks against a re-rendered
  baseline and back-ports only changed blocks onto a deep clone of the cached
  ADF, copying everything Markdown can't express untouched. Inserted blocks are
  built by `build.ts`.
- **Lens laws** gate every Put: a change that can't be represented losslessly
  is **refused, never guessed**. `parse/selfcheck.ts` decides whether an inline
  run survives a render→parse round trip (and is thus safe to reparse) or must
  stay read-only.
- `merge.ts` — block-level three-way merge folds non-overlapping remote changes
  onto local edits; a block edited on both sides is a `MergeConflictError`.

### Flavor

A `Flavor` (`src/flavor/`) is the pluggable render/reconstruct pair defining the
Markdown dialect (only `obsidian` today). The lens (diff, merge, sourcemap,
cache, pull/push) is flavor-agnostic. The push baseline is a **re-render of the
same flavor that produced the note**, so a flavor's two halves must agree.

### Sync orchestration (`src/sync/`)

`pull.ts` / `push.ts` are the entry points, driven entirely through ports.
`discover.ts` walks folders/spaces; `linkindex.ts` maps cross-page links;
`create.ts` handles new-page creation; `assets.ts`/`images.ts` handle media;
`gc.ts`/`clean.ts` are housekeeping. Under the sync root, three reserved
locations: `_assets/` (shared images), `.adf_cache/` (cached `.vN.json` ADF +
`links.json`), `_index.md` (a directory's own page).

## Conventions

- **Strict TS everywhere** (`tsconfig.base.json`): `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `verbatimModuleSyntax`. Imports use explicit
  `.ts` extensions (`allowImportingTsExtensions`). tsc emits declarations only;
  esbuild/bun produce runtime JS.
- **Biome format**: 4-space indent, 80-col width, double quotes (2-space for JSON).
- Every source file carries the SPDX header (copyright + MIT).
- Every package must ship at least one test (`passWithNoTests: false`).
- Golden-fixture tests use the `goldkit` shim (`test/support/goldkit.ts`) with
  fixtures under `test/**/testdata/`.

## Gotchas

- **Live tests** (`*.live.test.ts`) hit a real Confluence Site. They are
  excluded from the default suite and run **only** via the CLI package's
  `test:live` script, manually and sequentially — never automatically.
- **Live test asserts** — assert that nodes and marks survive with stable ids,
  never the seeded values: Confluence adds attrs to a status, rounds dates to
  UTC midnight, and rewrites mention text from the account id. Cover the
  re-pull (merge) path too, not only a pull into a fresh directory.
- **New config keys** — forward each one through every surface: CLI
  `config-load.ts`, core `config/settings.ts` (the plugin's `data.json`), the
  plugin's settings tab, and `settings/portable.ts` (`.docket.yaml`
  import/export). A key missing from one surface is silently off there.
- **Obsidian 1.12** — the plugin declares `minAppVersion` 1.12.0 but compiles
  against 1.13 types. Never use 1.13-only APIs such as the declarative settings
  API (`getSettingDefinitions`); they break plugin enable on 1.12.
- **Never `git checkout` a file to undo an edit** — it wipes uncommitted work.
- Plans, specs, and process files go in the gitignored `./tmp/`; `./docs/` is
  only for in-depth project documentation.
- Pull is **non-destructive**: it three-way-merges to preserve local edits;
  conflict notes carry the remote version.
- This is a from-scratch TS rewrite of an earlier Go tool. **Parity with the Go
  version is not a goal** — prefer correctness; the many `ported from pkg/…`
  comments are history, not a spec to match.

## UI design

- Last run list: the run's notes as a file-explorer tree (Obsidian tree items).
  Within a folder: notes with a problem (conflict, warning, failure), then
  sub-folders holding a problem, then other sub-folders, then other notes,
  each by name with numbers by value. A chain of single folders merges into
  one row (`doc/user_docs`).
- A folder starts closed unless it holds a problem (conflict, warning,
  failure); in a run of at most 15 notes (`SMALL_RUN`) every folder starts open.
- Run note row: outcome icon (added `plus` green, updated filled `dot` blue,
  moved `arrow-right` accent, deleted `minus` red with the name struck out,
  conflict or warning `alert-triangle` warning colour, failure red); the name
  without `.md` (`_index.md` takes its folder's name); a faint detail line;
  `vN` flair on the right; the full path as the tooltip.
- Run note row copy: on hover, a `copy` icon left of the `vN` flair copies
  the note's full path on disk, then its status, version, and message
  (`failed: push: …`), for a bug report; the run's error banner has the
  same icon for its text.
- Push review copy: a refused or unchecked row of the "Push to Confluence"
  window ends with the same `copy` icon, always shown; it copies the full
  path on disk, then `push refused: …`.
- Expand all / collapse all: the `chevrons-up-down` / `chevrons-down-up`
  pair, shown only while a folder row (acts on its branch) or the Last run
  header (acts on the whole tree) is hovered; hidden with `visibility` so
  nothing shifts.
- Rejected for the Last run list: groups by outcome, one flat line per note,
  filter chips, source-control letters, and expand/collapse by depth level.
- Git tab change list: the same folder tree (merged single-folder chains,
  folders closed unless the list holds at most `SMALL_RUN` changes, the
  hover expand/collapse pair, a count flair), sub-folders before files.
  Each folder row has a checkbox that ticks or unticks every change under
  it, showing a dash when only some are ticked.
- Server features settings: a field is saved when you leave it or press
  Enter, with no Save button; clearing it removes the key; a value the server
  would refuse stays in the field with "Not saved: …" under it. Detect sits
  at the heading and lists "current → found" per key in a box, written only on
  Apply.
- Conflict card: in Live Preview each conflict block a pull left in a note
  shows as a card in place of its markers; Source mode keeps the markers.
  Header: `alert-triangle`, "Conflict N of M", faint "<id> · changed on
  both sides", a Before toggle (on by default, for every card), up/down
  arrows. Rows: Before (faint, "vN · last pull"), Yours (blue 3 px bar, "not
  pushed"), Confluence vN (orange 3 px bar). Each row shows inline Markdown
  styled, its words marked against Before: added text tinted 22 % with a
  2 px underline in the side's colour, removed text struck and faint.
- Conflict card sentences: each sentence of Yours or Confluence that changed
  gets a 13 % tint in the side's colour, its changed words the marks above;
  unchanged sentences stay plain. Without a Before, each side is marked
  against the other and nothing is struck. A sentence more than half new, or,
  without a Before, two sides sharing under half their text, keeps the tint
  and drops the word marks.
- Conflict card, Confluence row: under its name, faint, who changed the
  block since the last pull: one edit as "Jan Kowalski · v44 · 2026-12-03",
  several as the names and the span ("Anna Nowak, Jan Kowalski · v42–v44"),
  each edit on its own line in the tooltip; then a faint underlined
  "Compare" link to Confluence's compare of the base and remote versions.
- Conflict card footer: Keep yours, Take Confluence, then "Use both" (CTA)
  only when the two sides merge cleanly, else a ghost "Edit by hand" that
  shows the raw markers with the cursor in the block.
- Conflict card in Reading view: the same header and rows, Before always
  shown, no toggle, arrows, or buttons; the footer is a faint pencil hint
  "Switch to editing (Ctrl+E) to resolve."
- Rejected for conflicts: a three-way merge tab, a conflict list in the side
  panel, word marks inline in the note, and the Confluence version with your
  edits as suggestions.
