# Privacy and security

Transcripts hold private code, prompts, and often credentials in tool output. ai-chat-export
treats them as sensitive and untrusted.

## What stays on your machine

- **No network calls.** The package makes no outbound requests, and has no telemetry.
- **MCP is stdio only.** The server talks to its harness over stdin and stdout.
- **One local listener.** The review page is served on `127.0.0.1` only, while the chat that
  exported the preview is open (or while `ai-chat-export review` runs). See
  [The review page](#the-review-page).
- **Nothing uploads.** Delivery copies files into a folder on your machine
  (`~/.ai-chat-export/delivered` unless configured), and creates that folder readable only by
  you. Whatever picks them up from there is a separate process that you choose.
- **Agents get very little from transcripts.** Search results and outlines carry titles, first
  prompts, snippets, paths, reasons, and outline prompts, all scrubbed. The server tells the agent
  never to paste transcript content into the chat beyond that.
- **Stores are fixed at startup.** No tool takes a folder to read from, so an agent can't point
  the server at other files.

## Scrubbing

Every session is scrubbed before it's rendered. That covers the title, the project paths and
branch, your prompts, the agent's text, every string in tool input, tool output, subagents,
notifications, command output, the agent's questions with their options and your answers, plans,
and the reasons you typed when rejecting a plan or denying a call. Each match becomes `[redacted: <rule>]`, and the counts per
rule show on the review page and in the manifest.

The manifest also carries each session's prompts, cut to 200 characters each, in its `outline`
(see [Bundle format](bundles.md#the-manifest)). They're taken from the scrubbed session, so they
have the same redactions as the HTML. They aren't new exposure, since the HTML holds every
prompt in full, and a publisher can list or search them without opening the HTML.

**Built-in rules:**

- AWS access key ids (`AKIA…`, `ASIA…`)
- AWS secret keys and session tokens: the values after `aws_secret_access_key`,
  `SecretAccessKey`, `aws_session_token`, or `SessionToken`, as key=value, YAML, or JSON
- `Authorization:` and `X-Amz-Security-Token:` header values, and `Bearer <token>`
- `Cookie:` and `Set-Cookie:` header values
- JWTs
- PEM private key blocks
- Pre-signed URL signatures (`X-Amz-Signature=`, `X-Amz-Credential=`)

Add your own formats with [`[scrub] patterns`](configuration.md#scrub-patterns).

**What scrubbing doesn't cover:**

- **It targets credentials, not confidentiality.** Internal paths, hostnames, code, and command
  output stay in. Whoever delivers a bundle decides whether its audience may see that, so read
  each session on the review page.
- **Images can't be scrubbed.** Screenshots can show anything. The review page shows each
  session's image count so you can check them.
- **Pattern matching has limits.** A credential in a format no rule knows gets through.

## Exported HTML

Each file is self-contained and inert:

- **No requests.** CSS is inline, images are embedded as `data:` URIs, and a
  Content-Security-Policy blocks every request and script:

  ```text
  default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'
  ```

- **No JavaScript.** Collapsing uses native `<details>`.
- **Everything is escaped.** Raw HTML in a transcript shows as visible text, never as markup.
- **Links** are kept only for `http`, `https`, and `mailto`. Anything else shows as text.
- **Markdown images never load.** They show as `[image: alt]`, linked when the URL is safe.
- **Embedded images** are PNG, JPEG, GIF, or WebP only, and at most 2 MB each. Anything else,
  SVG included (it can carry script), becomes a placeholder giving its size and type.

Every rendered file is checked before it's written: no scripts or external resources, only
`data:image/` sources, the CSP present, and balanced tags.

## The review page

The review page server binds `127.0.0.1` only, and makes no outbound requests.

- It serves only the bundles its own process exported or was given, and only the files their
  manifests list. URLs never carry file paths.
- The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, which stops DNS-rebinding
  attacks.
- A form post must come from the page's own origin, which stops other websites from toggling
  your choices. `Origin: null` is always refused. Request bodies are capped at 4 KB.
- Responses refuse framing, send no CORS headers, aren't cached, and send no `Referer` to other
  sites.
- The page has no JavaScript, and its own CSP.

There's no secret token in the URL. Anything running as your user can already read the bundle on
disk. Other user accounts on the same machine can reach `127.0.0.1`, so they could view the page
while it runs. That's accepted for a single-user workstation.

A [configured port](configuration.md#review-page) doesn't change any of these guards. It is
predictable, though: on a machine with other users, someone else's process could take it first.
The server then starts on a free port instead and says so, and the link the agent gives is still
its own page. Follow that link each time, not a saved one.
