// The MCP front end (docs/mcp.md): five tools, the hard rules as server
// instructions, and the `export-chats` workflow prompt. Thin: every operation is a core call.
// The review page it links to is served by src/review/, started on the first export.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  availableSourcesFor,
  DateError,
  deliverReviewed,
  ExportError,
  exportWithConfig,
  findSessions,
  GitError,
  loadConfig,
  NotConfirmedError,
  reviewSummary,
  SearchError,
  sessionOutline,
  SessionNotFound,
  VERSION,
  type Config,
  type FindRequest,
} from '../core/index.js';
import { lazyReviewServer, type LazyReviewServer, type ReviewServer } from '../review/server.js';
import { formatForClient } from './clients.js';
import { deliveryText, findText, outlineText, previewText, reviewText } from './text.js';

export const INSTRUCTIONS = `ai-chat-export finds, previews and exports local AI coding-assistant sessions (Claude Code, Kiro IDE, Kiro CLI) as self-contained HTML. It searches every harness store on this machine, whichever harness is calling.

The user picks sessions on a local review page, not in chat: export_sessions writes a local preview and returns review_url, where the user reads each session and unchecks the ones to leave out.

Hard rules:
- Never deliver sessions the user didn't keep. Only deliver_bundle puts anything where a publisher can see it.
- Show find_sessions' reasons verbatim. Refer to sessions by ref (e.g. claude-code:0e75e567), not by rank.
- Export the strong and possible candidates as one preview. Ask in chat first only when the search is ambiguous: several likely_current rows, or nothing above time_only.
- After export_sessions, give the user review_url as a link, and say that redaction covers credentials only and that images can't be scrubbed. Ask them to press Done on that page when they've finished, then wait until they say they're done.
- Before deliver_bundle, call get_review and repeat the kept and dropped refs back to the user. Call deliver_bundle only after they explicitly say to go ahead.
- deliver_bundle refuses until the user has pressed Done on the review page. Nothing said in chat replaces that: if it returns not_confirmed, give them the link again and wait.
- Never paste transcript content into the chat beyond what the tools return.`;

export const WORKFLOW = `Help me export AI chat sessions with the ai-chat-export tools.

1. Find candidates with find_sessions.
   - For "the chats behind my change/branch/PR/review": pass repo_path (this repository's absolute path) and change: {}.
   - For "this session" or "the chat about X": pass query and/or since; add repo_path to stay in this repository.
   - Show me the results briefly as a table: ref, harness, title, when, prompts, and the reasons verbatim. Flag likely_current rows.
2. Export a permissive preview: call export_sessions with the strong and possible candidates (and the same change and repo_path for a change bundle). If the search was ambiguous, or found nothing above time_only, ask me first. Re-run find_sessions if I ask you to look for more.
3. Give me the review_url as a link. On that page I read each session in full and uncheck any I don't want, then press Done; my choices are saved as I go. Say that redaction covers credentials only and that images can't be scrubbed. Then wait until I say I'm done.
4. Call get_review with the bundle path and repeat back which refs I kept and which I dropped. If I dropped everything, say there's nothing to deliver. If I haven't pressed Done, give me the link again: delivery is refused without it.
5. Wait until I explicitly confirm. Then call deliver_bundle with the bundle path, and report where it went.`;

export interface ServerOptions {
  /** A loaded config; otherwise it's loaded from `configPath` (or the default lookup). */
  config?: Config;
  configPath?: string;
  /** Logs the client's name and version to stderr on the first call (manual Phase 5 step). */
  logClient?: boolean;
  now?: () => Date;
  log?: (line: string) => void;
  /** The review page server, started on first use. Default: a new one, closed with the server. */
  review?: LazyReviewServer;
}

const changeShape = {
  base: z
    .string()
    .optional()
    .describe('Base branch or ref. Default: config, then origin/HEAD, then main or master.'),
  pad: z
    .string()
    .optional()
    .describe('Time before the first commit to include, e.g. 48h (default) or 3d.'),
  include_uncommitted: z
    .boolean()
    .optional()
    .describe('Count uncommitted edits as changed files. Default true.'),
  include_untracked: z.boolean().optional().describe('Also count untracked files. Default false.'),
};

const looseRecord = z.record(z.string(), z.unknown());

function ok(text: string, structured: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: structured };
}

function fail(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
}

/** Known errors become tool errors the agent can act on; anything else is a bug and rethrows. */
function guard(fn: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  return (async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof SearchError || e instanceof DateError)
        return fail('invalid_request', e.message);
      if (e instanceof SessionNotFound) return fail('session_not_found', e.message);
      if (e instanceof NotConfirmedError) return fail('not_confirmed', e.message);
      if (e instanceof ExportError) return fail('export_failed', e.message);
      if (e instanceof GitError) return fail('git_failed', e.message);
      throw e;
    }
  })();
}

/** The warning when the configured review port was taken (docs/configuration.md "Review page"). */
function fellBack(server: ReviewServer): string {
  return (
    `the review page's configured port ${server.requestedPort} is in use, so it's on port ` +
    `${server.port} instead; a forward of port ${server.requestedPort} won't reach it`
  );
}

export function createServer(options: ServerOptions = {}): McpServer {
  const config =
    options.config ?? loadConfig(options.configPath ? { path: options.configPath } : {});
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const review =
    options.review ??
    lazyReviewServer({
      log,
      fallback: true,
      ...(config.review.port !== undefined ? { port: config.review.port } : {}),
    });
  const reviewUrl = async (bundle: string, warnings: string[]): Promise<string | null> => {
    try {
      const server = await review.get();
      const url = server.register(bundle);
      // Every result with a link says so: the user may have forwarded the configured port.
      if (server.requestedPort !== undefined) warnings.push(fellBack(server));
      return url;
    } catch (e) {
      if (e instanceof ExportError) throw e;
      warnings.push(
        `the review page couldn't start (${e instanceof Error ? e.message : 'unknown error'}); open the files directly`,
      );
      return null;
    }
  };
  const server = new McpServer(
    { name: 'ai-chat-export', version: VERSION },
    { instructions: INSTRUCTIONS, capabilities: { tools: {}, prompts: {} } },
  );
  let logged = false;
  const client = () => {
    const info = server.server.getClientVersion();
    // Log once, as soon as the client's name is known (the initialized notification can be
    // handled before the name is recorded, so a tool call may be the first chance).
    if (options.logClient && !logged && info !== undefined) {
      logged = true;
      log(
        `ai-chat-export: client name=${JSON.stringify(info?.name ?? null)} version=${JSON.stringify(info?.version ?? null)}`,
      );
    }
    return info;
  };
  server.server.oninitialized = () => {
    client();
  };
  if (!options.review) {
    server.server.onclose = () => {
      void review.close();
    };
  }

  server.registerTool(
    'find_sessions',
    {
      title: 'Find sessions',
      description:
        'Ranked candidate sessions from every local harness store, each with the reasons it matched. ' +
        'All filters are optional and combine. With change, sessions are ranked by evidence against the ' +
        "current branch's change (edited changed files, made its commits, same branch) into tiers. " +
        'query: every term must appear, "quoted phrases" as a unit, case- and accent-insensitive; it filters. ' +
        'Results are suggestions: the user picks. Refer to sessions by ref.',
      inputSchema: {
        repo_path: z
          .string()
          .optional()
          .describe(
            'Absolute path inside a git repo: only sessions in it or its worktrees. Required with change.',
          ),
        change: z
          .object(changeShape)
          .optional()
          .describe(
            "Rank against the change on repo_path's current branch. Pass {} for the defaults.",
          ),
        query: z
          .string()
          .optional()
          .describe('Text to match. Every term must appear; "quoted phrases" match as a unit.'),
        scope: z
          .enum(['user', 'all'])
          .optional()
          .describe(
            'user (default): titles, first prompts and user turns. all: also agent text and tool I/O.',
          ),
        since: z
          .string()
          .optional()
          .describe(
            'ISO date or date-time, a duration before now (48h, 7d, 2w), or now/today/yesterday.',
          ),
        until: z
          .string()
          .optional()
          .describe('Same forms as since. A date means the end of that day.'),
        stores: z
          .array(z.string())
          .optional()
          .describe('Only these stores (names as in searched.stores).'),
        session_id: z
          .string()
          .optional()
          .describe(
            'Your own session id, if your harness tells you it; flags that row as likely_current.',
          ),
        limit: z.number().int().min(1).max(50).optional().describe('Rows to return. Default 15.'),
      },
      outputSchema: {
        searched: looseRecord,
        total: z.number(),
        returned: z.number(),
        omitted_by_tier: z
          .object({ strong: z.number(), possible: z.number(), time_only: z.number() })
          .nullable(),
        candidates: z.array(z.looseObject({ ref: z.string(), reasons: z.array(z.string()) })),
        warnings: z.array(z.string()),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      guard(() => {
        const request: FindRequest = {
          ...(args.repo_path !== undefined ? { repoPath: args.repo_path } : {}),
          ...(args.change !== undefined
            ? {
                change: {
                  ...(args.change.base !== undefined ? { base: args.change.base } : {}),
                  ...(args.change.pad !== undefined ? { pad: args.change.pad } : {}),
                  ...(args.change.include_uncommitted !== undefined
                    ? { includeUncommitted: args.change.include_uncommitted }
                    : {}),
                  ...(args.change.include_untracked !== undefined
                    ? { includeUntracked: args.change.include_untracked }
                    : {}),
                },
              }
            : {}),
          ...(args.query !== undefined ? { query: args.query } : {}),
          ...(args.scope !== undefined ? { scope: args.scope } : {}),
          ...(args.since !== undefined ? { since: args.since } : {}),
          ...(args.until !== undefined ? { until: args.until } : {}),
          ...(args.stores !== undefined ? { stores: args.stores } : {}),
          ...(args.session_id !== undefined ? { sessionId: args.session_id } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        };
        const clientFormat = formatForClient(client()?.name);
        const result = findSessions(request, {
          config,
          now: now(),
          ...(clientFormat ? { clientFormat } : {}),
        });
        return ok(findText(result), result as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    'get_session_outline',
    {
      title: 'Outline a session',
      description:
        "A session's numbered user prompts (truncated), time range, files written and commits made. " +
        'Use it to tell candidate sessions apart. Scrubbed; no agent output.',
      inputSchema: {
        ref: z.string().describe('A session ref from find_sessions, e.g. claude-code:0e75e567.'),
        repo_path: z.string().optional().describe('Show files written relative to this repo.'),
      },
      outputSchema: {
        ref: z.string(),
        title: z.string(),
        prompts: z.array(z.object({ n: z.number(), text: z.string() })),
        files_written: z.array(z.string()),
        commits_made: z.array(z.string()),
        warnings: z.array(z.string()),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      guard(() => {
        const outline = sessionOutline(args.ref, {
          config,
          sources: availableSourcesFor(config),
          ...(args.repo_path !== undefined ? { repoPath: args.repo_path } : {}),
        });
        return ok(outlineText(outline), outline as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    'export_sessions',
    {
      title: 'Export a preview',
      description:
        'Scrubs credentials from the chosen sessions and renders each to one self-contained HTML file, ' +
        'in a new preview bundle with manifest.json, and returns review_url: a page on this machine ' +
        '(127.0.0.1) where the user reads each session and unchecks the ones to leave out. Pass the ' +
        'strong and possible candidates from find_sessions. It writes to a new local folder (a temp ' +
        "folder by default) and never where a publisher picks bundles up; that is deliver_bundle's " +
        'job, after the user has reviewed the preview.',
      inputSchema: {
        refs: z
          .array(z.string())
          .min(1)
          .describe(
            'Candidate refs from find_sessions. The user picks among them on the review page.',
          ),
        out_dir: z
          .string()
          .optional()
          .describe('Parent folder for the preview. Default: a new temp folder.'),
        label: z.string().optional().describe('Bundle label; also names the bundle folder.'),
        description: z.string().optional().describe('One line, kept in the manifest.'),
        change: z
          .object({
            repo_path: z.string().describe('Absolute path inside the repo.'),
            ...changeShape,
          })
          .optional()
          .describe("Record the change on repo_path's current branch and each session's signals."),
        metadata: z
          .record(z.string(), z.string())
          .optional()
          .describe("Copied into the manifest's extensions (e.g. a review id)."),
        options: z
          .object({
            include_thinking: z.boolean().optional(),
            include_subagents: z.boolean().optional(),
            truncate_tool_output: z.boolean().optional(),
            include_system_notices: z.boolean().optional(),
          })
          .optional(),
      },
      outputSchema: {
        bundle: z.string(),
        manifest: z.string(),
        bundle_digest: z.string(),
        review_url: z.string().nullable(),
        kind: z.enum(['change', 'adhoc']),
        sessions: z.array(
          z.looseObject({ ref: z.string(), file: z.string(), file_url: z.string() }),
        ),
        total_redactions: z.number(),
        total_images: z.number(),
        warnings: z.array(z.string()),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      guard(async () => {
        const o = args.options ?? {};
        const preview = exportWithConfig(
          {
            refs: args.refs,
            ...(args.out_dir !== undefined ? { outDir: args.out_dir } : {}),
            ...(args.label !== undefined ? { label: args.label } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
            options: {
              ...(o.include_thinking !== undefined ? { includeThinking: o.include_thinking } : {}),
              ...(o.include_subagents !== undefined
                ? { includeSubagents: o.include_subagents }
                : {}),
              ...(o.truncate_tool_output !== undefined
                ? { truncateToolOutput: o.truncate_tool_output }
                : {}),
              ...(o.include_system_notices !== undefined
                ? { includeSystemNotices: o.include_system_notices }
                : {}),
            },
            ...(args.change !== undefined
              ? {
                  change: {
                    repoPath: args.change.repo_path,
                    ...(args.change.base !== undefined ? { base: args.change.base } : {}),
                    ...(args.change.include_uncommitted !== undefined
                      ? { includeUncommitted: args.change.include_uncommitted }
                      : {}),
                    ...(args.change.include_untracked !== undefined
                      ? { includeUntracked: args.change.include_untracked }
                      : {}),
                  },
                }
              : {}),
            now: now(),
          },
          config,
        );
        const warnings = [...preview.warnings];
        const url = await reviewUrl(preview.bundle, warnings);
        const result = { ...preview, review_url: url, warnings };
        return ok(previewText(result), result as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    'get_review',
    {
      title: "Read the user's review",
      description:
        'Which sessions of a preview bundle the user kept and which they unchecked on the review ' +
        'page, whether they pressed Done, and the review_url (served again if the server restarted). ' +
        'Call it when the user says they are done reviewing, and repeat the result back before ' +
        'deliver_bundle.',
      inputSchema: {
        bundle_path: z.string().describe('The bundle path export_sessions returned.'),
      },
      outputSchema: {
        bundle: z.string(),
        bundle_digest: z.string(),
        review_url: z.string().nullable(),
        included: z.array(z.object({ ref: z.string(), file: z.string(), title: z.string() })),
        excluded: z.array(z.object({ ref: z.string(), file: z.string(), title: z.string() })),
        done: z.boolean(),
        updated_at: z.string().nullable(),
        warnings: z.array(z.string()),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      guard(async () => {
        const summary = reviewSummary(args.bundle_path);
        const warnings: string[] = [];
        const url = await reviewUrl(summary.bundle, warnings);
        const result = { ...summary, review_url: url, warnings };
        return ok(reviewText(result), result as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    'deliver_bundle',
    {
      title: 'Deliver a checked preview',
      description:
        'Moves a preview bundle from export_sessions into the configured delivery folder ([export] dir), ' +
        'where a separate publishing process picks it up. Only the sessions the user kept on the review ' +
        'page are delivered, under a manifest listing just those. Call it only after get_review and the ' +
        "user's explicit go-ahead. It refuses with not_confirmed until the user has pressed Done on the " +
        'review page, whatever they said in chat. It verifies that nothing changed since the preview, ' +
        'removes the preview afterwards, and never overwrites a bundle. It returns every delivered ' +
        "file's name and size in bytes.",
      inputSchema: {
        bundle_path: z.string().describe('The bundle path export_sessions returned.'),
      },
      outputSchema: {
        delivered: z.string(),
        bundle_digest: z.string(),
        sessions: z.number(),
        excluded: z.number(),
        files: z.array(z.object({ name: z.string(), size_bytes: z.number() })),
        total_bytes: z.number(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) =>
      guard(async () => {
        if (!config.export.dir) {
          return fail(
            'export_failed',
            'no delivery directory: set [export] dir in the config file to deliver bundles',
          );
        }
        // Pressing Done on the review page is the user's confirmation, and the only one: it's
        // tied to the bundle digest, and any later toggle clears it. The core refuses without it
        // too; checking here lets the error carry the review link. A harness's own tool approval
        // can't be the gate, because some run every tool without asking.
        const kept = reviewSummary(args.bundle_path);
        if (kept.included.length === 0) {
          return fail('export_failed', 'every session is unchecked; nothing to deliver');
        }
        if (!kept.done) {
          const notes: string[] = [];
          const url = await reviewUrl(kept.bundle, notes);
          return fail(
            'not_confirmed',
            "the user hasn't pressed Done on the review page; nothing was moved. Ask them to " +
              `press Done there${url ? ` (${url})` : ''}, then call deliver_bundle again` +
              notes.map((n) => `. Note: ${n}`).join(''),
          );
        }
        const delivery = deliverReviewed(args.bundle_path, config.export.dir);
        return ok(deliveryText(delivery), delivery as unknown as Record<string, unknown>);
      }),
  );

  server.registerPrompt(
    'export-chats',
    {
      title: 'Export chats',
      description:
        'Find, preview, review in the browser and deliver AI chat sessions, with the human steps in place.',
      argsSchema: {
        what: z
          .string()
          .optional()
          .describe(
            'Which chats, e.g. "the chats for my branch" or "yesterday\'s Kiro chat about the parser".',
          ),
      },
    },
    (args) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `${WORKFLOW}${args.what ? `\n\nWhat I want to export: ${args.what}` : ''}`,
          },
        },
      ],
    }),
  );

  if (config.warnings.length)
    log(`ai-chat-export: config warnings: ${config.warnings.join(' | ')}`);
  return server;
}
