// SPDX-FileCopyrightText: (c) 2026 Rafal Zajac
// SPDX-License-Identifier: MIT

// The MCP tools' names, descriptions and schemas, as tools/list reports
// them. They began as a copy of the Go server's tools/list and are now
// edited by hand; test/mcp/testdata/tools.golden.json holds the expected
// list.

/** JSONSchema is the subset of JSON Schema the tool schemas use. */
export interface JSONSchema {
    type?: string | readonly string[];
    description?: string;
    properties?: Readonly<Record<string, JSONSchema>>;
    required?: readonly string[];
    additionalProperties?: boolean | JSONSchema;
    items?: JSONSchema;
    [key: string]: unknown;
}

/** ToolDef is one tool as tools/list reports it. */
export interface ToolDef {
    name: string;
    description: string;
    inputSchema: JSONSchema;
    outputSchema: JSONSchema;
}

/** TOOL_DEFS are every tool, sorted by name as go-sdk lists them. */
export const TOOL_DEFS: readonly ToolDef[] = [
    {
        description:
            "Check stored references (citations) against the corpus: for each one, whether it still names a document, and a section when it carries #<anchor>. A reference matches by the document's id, by its path, or by a longer path ending in / and its path (match tail), as a checkout path does. A found reference carries the document's id and current path; cite the id. A lost one carries why, and candidates: documents with the same file name, which may be where it moved.",
        inputSchema: {
            type: "object",
            properties: {
                refs: {
                    type: "array",
                    items: {
                        type: "string",
                    },
                    description:
                        "the references to check, 1 to 100: ids or paths, each optionally followed by #<anchor>",
                },
            },
            required: ["refs"],
            additionalProperties: false,
        },
        name: "check_refs",
        outputSchema: {
            type: "object",
            properties: {
                refs: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            ref: {
                                type: "string",
                            },
                            found: {
                                type: "boolean",
                            },
                            match: {
                                type: "string",
                            },
                            id: {
                                type: "string",
                            },
                            path: {
                                type: "string",
                            },
                            anchor: {
                                type: "string",
                            },
                            reason: {
                                type: "string",
                            },
                            candidates: {
                                type: ["null", "array"],
                                items: {
                                    type: "object",
                                    properties: {
                                        id: {
                                            type: "string",
                                        },
                                        path: {
                                            type: "string",
                                        },
                                    },
                                    required: ["id", "path"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: ["ref", "found"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["refs"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Delete a draft gap's file. Only a draft can be deleted; deleting the highest-numbered draft frees its number.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description: "the ID of the draft gap",
                },
            },
            required: ["gap_id"],
            additionalProperties: false,
        },
        name: "discard_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Record the corpus sections that now state an open gap's fact, or refresh a filled gap's list. filled_by replaces the gap's list; each entry is <identity>#<anchor> naming a section or <identity> naming a whole document, where identity is a document id or path from search or list_docs and anchor is the GitHub-style slug of the section's heading text (lowercase, punctuation dropped, spaces as -, a repeated heading suffixed -1, -2). Every entry must resolve to a corpus document outside the initiatives folder and a heading in it; an SRD or a URL never fills a gap. Each entry is stored with the hash of its section's current text. complete true moves an open gap to filled; false keeps it open, partly filled. On a filled gap only complete true is accepted: it re-hashes the listed sections, clearing a stale flag, and the gap stays filled. remaining, when given, replaces the gap's Detail section, stating what is still missing.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description:
                        "the ID of the open gap to fill, or of the filled gap to refresh",
                },
                filled_by: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "corpus sections stating the fact, each <identity>#<anchor> or <identity>; replaces the gap's list",
                },
                complete: {
                    type: "boolean",
                    description:
                        "true when the sections state the whole fact, moving an open gap to filled or refreshing a filled one; omit to keep an open gap open, partly filled",
                },
                remaining: {
                    type: ["null", "string"],
                    description:
                        "replaces the gap's Detail section: what is still missing",
                },
            },
            required: ["gap_id", "filled_by"],
            additionalProperties: false,
        },
        name: "fill_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Return the whole document with the given id or path, for reading full tables or following links. Both come from search results and list_docs; store the id, which survives the document moving. Add #<anchor> to return one section only: the heading with that anchor and everything under it, up to the next heading of the same or a higher level.",
        inputSchema: {
            type: "object",
            properties: {
                id: {
                    type: "string",
                    description:
                        "the document id or current path, optionally followed by #<anchor> for one section",
                },
            },
            required: ["id"],
            additionalProperties: false,
        },
        name: "get_doc",
        outputSchema: {
            type: "object",
            properties: {
                id: {
                    type: "string",
                },
                path: {
                    type: "string",
                },
                rank: {
                    type: "integer",
                },
                title: {
                    type: "string",
                },
                source_url: {
                    type: "string",
                },
                text: {
                    type: "string",
                },
            },
            required: ["id", "path", "title", "text"],
            additionalProperties: false,
        },
    },
    {
        description:
            "List the terms the glossary defines, each with its name, abbreviation, defining document id and path, heading anchor, and plain-text definition, optionally filtered by a substring of the term.",
        inputSchema: {
            type: "object",
            properties: {
                term: {
                    type: "string",
                    description:
                        "keep only terms whose heading contains this text, ignoring case; omit for every term",
                },
            },
            additionalProperties: false,
        },
        name: "glossary_terms",
        outputSchema: {
            type: "object",
            properties: {
                terms: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            term: {
                                type: "string",
                            },
                            name: {
                                type: "string",
                            },
                            abbreviation: {
                                type: "string",
                            },
                            id: {
                                type: "string",
                            },
                            path: {
                                type: "string",
                            },
                            anchor: {
                                type: "string",
                            },
                            definition: {
                                type: "string",
                            },
                        },
                        required: [
                            "term",
                            "name",
                            "abbreviation",
                            "id",
                            "path",
                            "anchor",
                            "definition",
                        ],
                        additionalProperties: false,
                    },
                },
            },
            required: ["terms"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Report how current the search index is: its generation (0 for the index built at start, one more per rebuild), when it was built, how many documents it holds, whether the server rebuilds on source changes (watching), whether a source changed since the last rebuild began (pending), and why the last rebuild failed (last_error). With reindex true it rebuilds first: use it after writing a document that search must find.",
        inputSchema: {
            type: "object",
            properties: {
                reindex: {
                    type: "boolean",
                    description:
                        "rebuild the index before reporting; omit to only report",
                },
            },
            additionalProperties: false,
        },
        name: "index_status",
        outputSchema: {
            type: "object",
            properties: {
                generation: {
                    type: "integer",
                },
                indexed_at: {
                    type: "string",
                },
                docs: {
                    type: "integer",
                },
                watching: {
                    type: "boolean",
                },
                pending: {
                    type: "boolean",
                },
                last_error: {
                    type: "string",
                },
            },
            required: [
                "generation",
                "indexed_at",
                "docs",
                "watching",
                "pending",
                "last_error",
            ],
            additionalProperties: false,
        },
    },
    {
        description:
            "Lint a requirements document for mechanical defects and return each hit with its rule, 1-based line and column, anchor (the line's requirement id, else the last heading), the text as the file holds it, and a message naming the fix. Rules: double-space, trailing-space, space-before-punct, stray-html (formatting tags outside code; <br> allowed in tables), id-format (requirement id markup other than **ID:** and a space), id-suffix (ids with a letter after the number, reported once), id-duplicate, and, with a glossary: term-case (a glossary term capitalized in running text, reported once per term with every line), link-first-use (a glossary term's first use not linked to its entry), link-repeat (a later link to the same entry), link-glossary-target (a link to a glossary page without an entry, or to an anchor no entry has). No rule reads code, front matter, fences, comment callouts, or HTML comments. The glossary rules also skip headings, the lines before the first heading, images, web addresses, quoted terms, the text of links to other pages, bold label lines, terms the document's own glossary section defines, and names holding an acronym. A term-case hit names the glossary document that defines the term. Hits are candidates: a reviewer decides which are defects.",
        inputSchema: {
            type: "object",
            properties: {
                doc: {
                    type: "string",
                    description: "the document's id or path, without #section",
                },
                rules: {
                    type: "array",
                    items: {
                        type: "string",
                    },
                    description: "run only these rules; omit for every rule",
                },
            },
            required: ["doc"],
            additionalProperties: false,
        },
        name: "lint_srd",
        outputSchema: {
            type: "object",
            properties: {
                id: {
                    type: "string",
                },
                path: {
                    type: "string",
                },
                hits: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            rule: {
                                type: "string",
                            },
                            line: {
                                type: "integer",
                            },
                            col: {
                                type: "integer",
                            },
                            anchor: {
                                type: "string",
                            },
                            text: {
                                type: "string",
                            },
                            message: {
                                type: "string",
                            },
                        },
                        required: [
                            "rule",
                            "line",
                            "col",
                            "anchor",
                            "text",
                            "message",
                        ],
                        additionalProperties: false,
                    },
                },
            },
            required: ["id", "path", "hits"],
            additionalProperties: false,
        },
    },
    {
        description:
            "List the id, path, trust rank, and title of every document in the corpus, or of one folder; with fields, also each document's values of those fields.",
        inputSchema: {
            type: "object",
            properties: {
                folder: {
                    type: "string",
                    description:
                        "keep only the documents under this folder, a corpus path such as kb or conflu/srd matched by whole segments; omit for every document",
                },
                fields: {
                    type: "array",
                    items: { type: "string" },
                    description:
                        "field names to add to each document, matched ignoring case: each is looked up in the front matter (top-level scalars), then in the two-column metadata table that opens the body, read as plain text (a status label becomes its text); a field a document lacks is left out",
                },
            },
            additionalProperties: false,
        },
        name: "list_docs",
        outputSchema: {
            type: "object",
            properties: {
                docs: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            id: {
                                type: "string",
                            },
                            path: {
                                type: "string",
                            },
                            rank: {
                                type: "integer",
                            },
                            title: {
                                type: "string",
                            },
                            fields: {
                                type: "object",
                                additionalProperties: { type: "string" },
                            },
                        },
                        required: ["id", "path", "title"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["docs"],
            additionalProperties: false,
        },
    },
    {
        description:
            "List recorded gaps, each with its front-matter fields, topic, demand, detail, target claim, and file (its path in the gaps folder, under closed/ for filled and wontfix gaps), optionally filtered by status (draft, open, filled, wontfix), by a substring of the SRD reference, by a substring of a name in ask (the people who can answer, case ignored), and by asked (true: the questions were sent; false: not yet). With query the matching gaps are ranked by relevance, best first, each with a score; use it to find an existing gap before reporting a new one. A filled or open gap is stale when a filled_by section changed since it was hashed, no longer resolves, or was never hashed: it carries stale true and stale_refs naming each such entry with reason changed, vanished, or unhashed; its status is unchanged. stale true lists only stale gaps. invalid lists every gap file that fails to parse or breaks the gap format, whatever the filter, each with file and reason; its gap is left out of gaps, every operation on it is refused until the file is fixed, and the server never rewrites or deletes it. Gaps never appear in search.",
        inputSchema: {
            type: "object",
            properties: {
                status: {
                    type: "string",
                    description:
                        "filter by status: draft, open, filled, or wontfix; empty returns all",
                },
                srd_ref: {
                    type: "string",
                    description:
                        "keep only gaps whose srd_ref contains this text, for example an SRD folder name",
                },
                doc_id: {
                    type: "string",
                    description:
                        "keep only gaps whose doc_id is this document, given as its id or current path and matched whole; a document no longer in the corpus matches as written",
                },
                query: {
                    type: "string",
                    description:
                        "free-text query; keeps only matching gaps, ranked by relevance best first, each with a score; omit to list in id order",
                },
                stale: {
                    type: "boolean",
                    description:
                        "true keeps only stale gaps: filled or open gaps with a filled_by section changed, vanished, or unhashed",
                },
                ask: {
                    type: "string",
                    description:
                        "keep only gaps with a name in ask containing this text, case ignored",
                },
                asked: {
                    type: ["null", "boolean"],
                    description:
                        "true keeps only gaps whose questions were sent (asked set), false only those not yet sent; omit for all",
                },
            },
            additionalProperties: false,
        },
        name: "list_gaps",
        outputSchema: {
            type: "object",
            properties: {
                gaps: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            id: {
                                type: "string",
                            },
                            status: {
                                type: "string",
                            },
                            kind: {
                                type: "string",
                            },
                            answer: {
                                type: "string",
                            },
                            ask: {
                                type: ["null", "array"],
                                items: {
                                    type: "string",
                                },
                            },
                            asked: {
                                type: "string",
                            },
                            srd_ref: {
                                type: "string",
                            },
                            doc_id: {
                                type: "string",
                            },
                            heading_path: {
                                type: ["null", "array"],
                                items: {
                                    type: "string",
                                },
                            },
                            search_terms: {
                                type: ["null", "array"],
                                items: {
                                    type: "string",
                                },
                            },
                            hits: {
                                type: "integer",
                            },
                            created: {
                                type: "string",
                            },
                            filled_by: {
                                type: ["null", "array"],
                                items: {
                                    type: "object",
                                    properties: {
                                        ref: {
                                            type: "string",
                                        },
                                        hash: {
                                            type: "string",
                                        },
                                    },
                                    required: ["ref"],
                                    additionalProperties: false,
                                },
                            },
                            topic: {
                                type: "string",
                            },
                            demand: {
                                type: "string",
                            },
                            detail: {
                                type: "string",
                            },
                            target_claim: {
                                type: "string",
                            },
                            file: {
                                type: "string",
                            },
                            score: {
                                type: "number",
                            },
                            stale: {
                                type: "boolean",
                            },
                            stale_refs: {
                                type: ["null", "array"],
                                items: {
                                    type: "object",
                                    properties: {
                                        ref: {
                                            type: "string",
                                        },
                                        reason: {
                                            type: "string",
                                        },
                                    },
                                    required: ["ref", "reason"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: [
                            "id",
                            "status",
                            "kind",
                            "answer",
                            "ask",
                            "asked",
                            "srd_ref",
                            "doc_id",
                            "heading_path",
                            "search_terms",
                            "hits",
                            "created",
                            "filled_by",
                            "topic",
                            "demand",
                            "detail",
                            "target_claim",
                            "file",
                        ],
                        additionalProperties: false,
                    },
                },
                invalid: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            file: {
                                type: "string",
                            },
                            reason: {
                                type: "string",
                            },
                        },
                        required: ["file", "reason"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["gaps", "invalid"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Report how notes stand against their Confluence pages, in one call to Confluence: for each document (id or path), its state (unchanged; modified: local edits to push; new: not yet on Confluence; refused: a push would be refused, see reason; remote-moved: Confluence has a newer version, pull first; diverged: both sides changed; skip: not a managed note, see reason; unknown: no such document), the page version the note is based on, and the version on Confluence. Offered only when the server runs inside the docket Obsidian plugin.",
        inputSchema: {
            type: "object",
            properties: {
                refs: {
                    type: "array",
                    items: {
                        type: "string",
                    },
                    description:
                        "the documents to check, 1 to 100: ids or paths",
                },
            },
            required: ["refs"],
            additionalProperties: false,
        },
        name: "page_status",
        outputSchema: {
            type: "object",
            properties: {
                pages: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            ref: {
                                type: "string",
                            },
                            id: {
                                type: "string",
                            },
                            path: {
                                type: "string",
                            },
                            state: {
                                type: "string",
                            },
                            local_version: {
                                type: "integer",
                            },
                            remote_version: {
                                type: "integer",
                            },
                            reason: {
                                type: "string",
                            },
                        },
                        required: ["ref", "state"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["pages"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Move a filled gap back to open, appending reason to its Detail section. Its filled_by list is kept, so it can be filled again with a corrected list.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description: "the ID of the gap",
                },
                reason: {
                    type: "string",
                    description: "why, appended to the gap's Detail section",
                },
            },
            required: ["gap_id", "reason"],
            additionalProperties: false,
        },
        name: "reopen_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Record a gap: a fact SRD work needs that the corpus documents outside the initiatives folder do not supply reliably because it is missing, wrong, incomplete, or ambiguous; or a question SRD work deferred (answer deferred) or nobody could answer (answer unknown). A gap closes only when the fact appears in a corpus document outside the initiatives folder, never in an SRD and never on a bare URL. doc_id, when given, names any corpus document by id or path and is stored as its id. ask names the people who can answer the gap's question, as you would type them; asked is the date (YYYY-MM-DD) the questions were sent to them, set only once the user confirms they went out. Returns the new gap ID. With draft set the gap is recorded unconfirmed, to be edited with update_gap and then confirmed with submit_gap or dropped with discard_gap.",
        inputSchema: {
            type: "object",
            properties: {
                kind: {
                    type: "string",
                    description: "one of missing, wrong, incomplete, ambiguous",
                },
                topic: {
                    type: "string",
                    description: "short one-line label for the needed fact",
                },
                doc_id: {
                    type: "string",
                    description:
                        "id or path of the corpus document the gap is about, from a search or list_docs result; omit when no document covers the topic",
                },
                heading_path: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "heading trail within doc_id the gap is about, copied verbatim from a result",
                },
                demand: {
                    type: "string",
                    description: "why the SRD work needs the fact",
                },
                detail: {
                    type: "string",
                    description:
                        "what the corpus says now and what is missing, wrong, incomplete, or ambiguous",
                },
                target_claim: {
                    type: "string",
                    description:
                        "the sentence the corpus should state once the gap is filled, when known",
                },
                search_terms: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "queries tried against the corpus that did not supply the fact",
                },
                srd_ref: {
                    type: "string",
                    description:
                        "the SRD, requirement, or session that needs the fact",
                },
                answer: {
                    type: "string",
                    description:
                        "deferred when someone knows but was not asked yet, unknown when nobody has pinned it down; omit otherwise",
                },
                ask: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "names of the people who can answer the gap's question, as the user types them",
                },
                asked: {
                    type: "string",
                    description:
                        "date (YYYY-MM-DD) the questions were sent to the people in ask; set only once the user confirms they were sent",
                },
                draft: {
                    type: "boolean",
                    description:
                        "record the gap unconfirmed, in draft status; omit to record it open",
                },
            },
            required: ["kind", "topic", "demand", "detail"],
            additionalProperties: false,
        },
        name: "report_gap",
        outputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                },
            },
            required: ["gap_id"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Search the documentation corpus and return the most relevant sections with citations. Each result carries its document's trust rank when the project ranks documents: 1 is the most trusted; settle conflicting statements by the lower rank. The rank never changes the order. Retrieval only; no LLM.",
        inputSchema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: "the search query",
                },
                k: {
                    type: "integer",
                    description:
                        "maximum number of results, 1 to 100; omit for 10",
                },
                folder: {
                    type: "string",
                    description:
                        "keep only the sections of documents under this folder, a corpus path such as kb or conflu/srd matched by whole segments; omit for the whole corpus",
                },
            },
            required: ["query"],
            additionalProperties: false,
        },
        name: "search",
        outputSchema: {
            type: "object",
            properties: {
                results: {
                    type: ["null", "array"],
                    items: {
                        type: "object",
                        properties: {
                            title: {
                                type: "string",
                            },
                            id: {
                                type: "string",
                            },
                            path: {
                                type: "string",
                            },
                            rank: {
                                type: "integer",
                            },
                            heading_path: {
                                type: ["null", "array"],
                                items: {
                                    type: "string",
                                },
                            },
                            text: {
                                type: "string",
                            },
                            score: {
                                type: "number",
                            },
                            source_url: {
                                type: "string",
                            },
                        },
                        required: ["title", "id", "path", "text", "score"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["results"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Confirm a draft gap, moving it to open status so it enters the backlog.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description: "the ID of the draft gap",
                },
            },
            required: ["gap_id"],
            additionalProperties: false,
        },
        name: "submit_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Change fields of a draft or open gap. Only the fields given change, so edits made to the gap file by hand survive; add_hit counts one more encounter of the gap in SRD work. ask replaces the names of the people who can answer and add_ask adds to them; asked records the date (YYYY-MM-DD) the questions were sent, an empty string clears it. Filled and wontfix gaps cannot be edited; they keep ask and asked as history.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description: "the ID of the draft or open gap to edit",
                },
                kind: {
                    type: ["null", "string"],
                    description: "one of missing, wrong, incomplete, ambiguous",
                },
                topic: {
                    type: ["null", "string"],
                    description: "short one-line label for the needed fact",
                },
                doc_id: {
                    type: ["null", "string"],
                    description:
                        "id or path of the corpus document the gap is about; empty clears it",
                },
                heading_path: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description: "heading trail within doc_id the gap is about",
                },
                demand: {
                    type: ["null", "string"],
                    description: "why the SRD work needs the fact",
                },
                detail: {
                    type: ["null", "string"],
                    description: "what the corpus says now and what is missing",
                },
                target_claim: {
                    type: ["null", "string"],
                    description:
                        "the sentence the corpus should state once the gap is filled",
                },
                search_terms: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "queries tried against the corpus that did not supply the fact",
                },
                srd_ref: {
                    type: ["null", "string"],
                    description:
                        "the SRD, requirement, or session that needs the fact",
                },
                answer: {
                    type: ["null", "string"],
                    description: "deferred, unknown, or empty",
                },
                ask: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "names of the people who can answer the gap's question; replaces the list, empty clears it",
                },
                add_ask: {
                    type: ["null", "array"],
                    items: {
                        type: "string",
                    },
                    description:
                        "names to add to the ones the gap holds (after ask, when both are given); a name already there, ignoring case, is not added again",
                },
                asked: {
                    type: ["null", "string"],
                    description:
                        "date (YYYY-MM-DD) the questions were sent, once the user confirms; empty clears it",
                },
                add_hit: {
                    type: "boolean",
                    description:
                        "count one more encounter of the gap in SRD work",
                },
            },
            required: ["gap_id"],
            additionalProperties: false,
        },
        name: "update_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
    {
        description:
            "Close an open gap the corpus will not carry, appending reason to its Detail section.",
        inputSchema: {
            type: "object",
            properties: {
                gap_id: {
                    type: "string",
                    description: "the ID of the gap",
                },
                reason: {
                    type: "string",
                    description: "why, appended to the gap's Detail section",
                },
            },
            required: ["gap_id", "reason"],
            additionalProperties: false,
        },
        name: "wontfix_gap",
        outputSchema: {
            type: "object",
            properties: {
                ok: {
                    type: "boolean",
                },
            },
            required: ["ok"],
            additionalProperties: false,
        },
    },
];
