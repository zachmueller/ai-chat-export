# Bundle format

An export is a *bundle*: a folder with one HTML file per session and a `manifest.json`. This page
is for anyone writing a process that picks bundles up from the delivery folder, for example to
publish them. ai-chat-export itself never uploads anything. Its job ends when a reviewed bundle
is in the delivery folder.

## Lifecycle

1. **Preview.** `export_sessions` writes a new bundle inside `out_dir`, or inside a new temp
   folder. It never writes inside the delivery folder.
2. **Review.** The user unchecks sessions on the review page. Their choices are saved in a
   sidecar file beside the bundle, never inside it, so the bundle stays exactly as exported.
3. **Delivery.** `deliver_bundle` verifies the preview, then copies the kept sessions into the
   delivery folder (`[export] dir`, default `~/.ai-chat-export/delivered`) and removes the
   preview.

A bundle keeps its name from preview to delivery:
`<yyyymmdd-HHMMSS>_<label slug, or "sessions">_<4 random hex>`.

## Layout

```
<delivery folder>/
  20261127-101500_parser-fix_3f9a/
    manifest.json
    claude-code_20261126-091000_0e75e567.html
    kiro-v3_20261126-140212_8d1f2a07.html
  .partial-20261127-113000_sessions_b21c/     still being written; ignore
```

**Dot-prefixed entries are never finished bundles.** A bundle is written into a
`.partial-<name>` sibling, with `manifest.json` last, and renamed into place only when complete.
A rename is atomic on one filesystem, so a bundle never appears half-written under its final
name. Ignore anything whose name starts with `.`.

Delivery never overwrites an existing bundle.

## The manifest

The manifest's JSON Schema ships with the package, as `schemas/manifest.v2.json`, and can be
imported as `ai-chat-export/manifest-schema`. `format_version` is `2`.

**Versions.** A breaking change bumps `format_version`. An optional field can be added within a
version, so the schema file for a version is always its latest. The schema is strict: it rejects
fields it doesn't list. If you check manifests against a copy of it, update the copy when you
update ai-chat-export, or a newer manifest fails against your older copy. A field added within
a version is never required, so the newer schema still accepts older bundles.

**Which revision a bundle has.** Every change to the manifest's shape comes with a new
ai-chat-export version, so `generator.version` tells you which fields a bundle can have. The
schema file names the version its shape is from, in its `description` ("Shape last changed in
ai-chat-export 0.3.0"), and the core exports it as `MANIFEST_REVISED_IN`.

- **A bundle newer than your schema copy** may carry fields your copy rejects. Refresh the copy,
  rather than reporting the bundle as bad.
- **A bundle older than a field you need** won't have it. Require the version in the table
  below, and ask the sender to update ai-chat-export.

| Field | Written from |
|---|---|
| `sessions[].outline` | 0.3.0. Some bundles from 0.2.0 have it, but not all. |
| `sessions[].size_bytes` | 0.3.0 |

| Field | Contents |
|---|---|
| `format_version` | `2` |
| `kind` | `"change"` or `"adhoc"` |
| `change` | Change bundles: `label?`, `repo`, `branch`, `base`, `merge_base`, `commits` |
| `adhoc` | Ad-hoc bundles: `label`, `description` |
| `created_at` | When the bundle was exported, in UTC |
| `generator` | `{"name": "ai-chat-export", "version": "…"}` |
| `created_by` | Optional. Never filled in automatically. |
| `sessions[]` | One entry per HTML file (below) |
| `extensions` | The export's `metadata` argument, copied untouched, so you can pass your own fields, such as a review id, without a schema change |
| `bundle_digest` | `sha256:<hex>` over the rest of the manifest (see [Verifying a bundle](#verifying-a-bundle)) |

Each `sessions[]` entry has:

| Field | Contents |
|---|---|
| `file` | The HTML file's name in the bundle |
| `sha256` | The lowercase hex SHA-256 of the file's bytes |
| `size_bytes` | Optional; bundles from before 0.3.0 don't have it. The file's size in bytes. |
| `store`, `format`, `session_id` | Where the session came from |
| `title`, `cwd`, `git_branch` | As recorded, after scrubbing |
| `started_at`, `updated_at`, `exported_at` | UTC times, ISO 8601 to the second. The first two can be null. |
| `user_turns` | Number of prompts |
| `models` | Models used, in order of first use |
| `overlap` | Change bundles: `{from, to}`, the session's span intersected with the span of the change's commits, or null when they don't meet (for example a planning session before the first commit) |
| `signals` | Change bundles: the search evidence for the session. Null for ad-hoc bundles. |
| `redactions` | Count per scrub rule |
| `images` | Number of embedded images, which can't be scrubbed |
| `outline` | Optional; bundles from before it was added don't have it. The session's prompts, scrubbed: `{"prompts": [{"n", "text"}], "omitted"}` (below). |

**`outline`.** Each prompt has:

- **`n`**, its number in the HTML, so `#prompt-<n>` opens it (see
  [Prompt anchors](#prompt-anchors))
- **`text`**: its text blocks joined, a slash command as its name and arguments, an image as
  `[Image]`, whitespace collapsed, and cut to 200 characters

A prompt with no text, such as one holding only an IDE context note, is left out but keeps its
number, so `n` can skip. Only the first 200 prompts with text are listed. `omitted` counts the
prompts with text that were left out, so it doesn't count prompts with no text. The highest
prompt number is `user_turns`.

The outline is taken from the session after scrubbing, so it has the same redactions as the
HTML, including the config's own patterns.

A delivered bundle lists only the sessions the user kept. Nothing in it records what was
dropped.

## Prompt anchors

A session's HTML marks each prompt, so a link can point at one:

- Every prompt in a session's HTML is an element with the id `prompt-<n>`.
- `n` starts at 1 and counts the prompts in order. Every message you sent is a prompt,
  including one with no text, but a turn that only carries tool results back is not. Neither is
  an answer to the agent's question, which sits inside the agent's work, nor a message the
  harness wrote itself (Kiro's "continue from the recorded response" after an interruption).
  Exports from before 0.4.0 counted that Kiro message as a prompt, so in those sessions their
  numbers after it are one higher.
- It's the same `n` as in the manifest's `outline`.
- Changing this is a breaking change to the bundle format.

So `claude-code_20261126-091000_0e75e567.html#prompt-12` opens prompt 12. Nothing else in the
HTML's markup is part of the contract.

## Verifying a bundle

Check a bundle before you publish it. In any language:

1. Hash each file listed in `sessions[]`, and compare the hash with its entry's `sha256`. When
   the entry has `size_bytes`, check the file's length too.
2. Make sure the folder holds no files other than those and `manifest.json`.
3. Remove `bundle_digest` from the manifest, and serialize the rest canonically: keys sorted at
   every level, no whitespace, non-ASCII characters unescaped. This is what Python's
   `json.dumps(m, sort_keys=True, separators=(",", ":"), ensure_ascii=False)` produces.
4. Compare `sha256:` plus the hex SHA-256 of those UTF-8 bytes with `bundle_digest`.

Because each session entry carries its file's hash, the one digest covers every file.

## Delivery

`deliver_bundle` (or `ai-chat-export deliver`) first checks that:

- the manifest passes the schema
- `bundle_digest` and every file's `sha256` still match, and there are no stray files, so
  nothing changed after the preview
- at least one session is still checked
- the user pressed Done on the review page, and hasn't changed the selection since

Then:

- **With nothing unchecked,** the bundle is delivered as it is, with its manifest and digest
  untouched.
- **With sessions unchecked,** only the kept files are copied, under a manifest listing just
  those, with a fresh `bundle_digest`. The whole preview is verified first, so every delivered
  byte is still what was previewed.

The copy goes into `.partial-<name>` inside the delivery folder, is verified again there, and is
renamed into place. Only then are the preview and its review sidecar deleted. It copies rather
than moves because the temp folder may be on another filesystem.

The result lists every file in the delivered bundle, with its size in bytes: the session files
in manifest order, then `manifest.json`. A publisher that needs the names and sizes before
uploading can take them from there, without listing the folder.

## Review state

The review page saves the user's choices in `.review-<bundle name>.json`, beside the bundle (in
the same parent folder), never inside it. It holds `format` (`1`), the bundle's name and
`bundle_digest`, the `excluded` file names, `updated_at`, and `done_at`.

- No file means every session is kept.
- A state saved for another digest, or naming files the manifest doesn't list, is an error,
  never a silent reset.
- Any change after Done clears `done_at`.

You won't see it in the delivery folder: delivery removes it with the preview.

## What a publisher owns

Remote layout, remote manifests, merging bundles across exports, and deciding what to re-upload
all belong to the publisher. If you expose publishing as an MCP tool, mark it
`destructiveHint` and `openWorldHint`, so clients don't approve it automatically.
