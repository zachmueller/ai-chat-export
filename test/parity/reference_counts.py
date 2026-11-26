"""Per-session counts from the Python reference engine, for test/parity.test.ts.

Usage: python reference_counts.py <path to the engine's src directory>

Prints one JSON object per line: store, session id, and counts and hashes only, never content.
The TypeScript side computes the same metrics (test/parity/metrics.ts) and compares. This file and
the parity test are deleted once the port matches (docs/ROADMAP.md, Phase 2).
"""

from __future__ import annotations

import hashlib
import json
import sys
from collections import Counter


def h(value: str | None) -> str | None:
    return None if value is None else hashlib.sha256(value.encode("utf-8")).hexdigest()[:12]


KIND = {
    "Text": "text",
    "Thinking": "thinking",
    "Image": "image",
    "ToolUse": "toolUse",
    "ToolResult": "toolResult",
    "SlashCommand": "slashCommand",
    "Compaction": "compaction",
    "Notice": "notice",
    "Context": "context",
}


def main() -> None:
    sys.path.insert(0, sys.argv[1])
    from chat_export.model import (  # noqa: PLC0415
        ToolUse,
        files_written,
        image_count,
        iso,
        iter_blocks,
        user_turn_count,
    )
    from chat_export.scrub import scrub  # noqa: PLC0415
    from chat_export.sources.base import available_sources  # noqa: PLC0415

    for source in available_sources():
        for s in source.list_sessions():
            row = {
                "store": s.harness,
                "session_id": s.session_id,
                "summary": {
                    "title": h(s.title),
                    "first_prompt": h(s.first_prompt),
                    "cwd": h(s.cwd),
                    "started_at": iso(s.started_at),
                    "updated_at": iso(s.updated_at),
                },
            }
            try:
                c = source.load(s)
            except Exception as e:  # noqa: BLE001
                row["error"] = type(e).__name__
                print(json.dumps(row, sort_keys=True))
                continue
            kinds: Counter[str] = Counter()
            uses = with_result = errors = subagents = completions = saved = 0
            for b in iter_blocks(c.turns):
                kinds[KIND.get(type(b).__name__, type(b).__name__)] += 1
                if isinstance(b, ToolUse):
                    uses += 1
                    if b.result is not None:
                        with_result += 1
                        errors += b.result.is_error
                        subagents += b.result.subagent is not None
                        completions += len(b.result.completions)
                        saved += b.result.saved_output is not None
            row["conversation"] = {
                "title": h(c.title),
                "turns": len(c.turns),
                "roles": dict(Counter(t.role for t in c.turns)),
                "blocks": dict(kinds),
                "tool_uses": uses,
                "with_result": with_result,
                "errors": errors,
                "subagents": subagents,
                "completions": completions,
                "saved_outputs": saved,
                "files_written": len(files_written(c)),
                "user_turns": user_turn_count(c),
                "images": image_count(c),
                "models": c.models,
                "git_branch": h(c.git_branch),
                "started_at": iso(c.started_at),
                "updated_at": iso(c.updated_at),
            }
            row["redactions"] = dict(scrub(c))
            print(json.dumps(row, sort_keys=True))


if __name__ == "__main__":
    main()
