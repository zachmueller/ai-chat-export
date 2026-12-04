// Compact one-line descriptions of turns and blocks, for readable test assertions. The shapes
// match the Python engine's `describe` (and the Swift tests before it), so parse-level
// expectations carry over unchanged.

import { chosenLabels, type Block, type ToolResult, type Turn } from './model.js';

export function describeTurn(turn: Turn): string {
  return `${turn.role}: ${turn.blocks.map(describeBlock).join(' | ')}`;
}

export function describeTurns(turns: readonly Turn[]): string[] {
  return turns.map(describeTurn);
}

export function describeBlock(block: Block): string {
  switch (block.kind) {
    case 'text':
      return `text(${block.text})`;
    case 'thinking':
      return `thinking(${block.text}, ${block.durationMs !== undefined ? `${block.durationMs}ms` : 'nil'})`;
    case 'image':
      return `image(${block.mediaType}, ${block.data.length} bytes)`;
    case 'toolUse': {
      const result = block.result !== undefined ? describeResult(block.result) : 'no result';
      const reason = block.approvalReason !== undefined ? ` "${block.approvalReason}"` : '';
      const approval = block.approval ? ` [approval ${block.approval}${reason}]` : '';
      return `tool(${block.name} ${block.id} → ${result})${approval}`;
    }
    case 'toolResult':
      return `result(${describeResult(block)})`;
    case 'slashCommand':
      return `slash(${block.name} ${block.args} → ${block.output ?? 'nil'})`;
    case 'compaction':
      return `compaction(${block.trigger || 'nil'}: ${block.summary ?? 'nil'})`;
    case 'notice':
      return `notice(${block.notice}: ${block.text})`;
    case 'context':
      return `context(${block.title}${block.detail !== undefined ? `: ${block.detail}` : ''})`;
    case 'ask': {
      const answers = block.questions.map((q) => {
        const parts = chosenLabels(q);
        if (q.other !== undefined) parts.push(`other "${q.other}"`);
        if (q.notes !== undefined) parts.push(`notes "${q.notes}"`);
        return parts.join(' + ') || '-';
      });
      return `ask(${block.id} → ${block.outcome}: ${answers.join(' ; ')})`;
    }
    case 'plan': {
      const reason = block.reason !== undefined ? ` "${block.reason}"` : '';
      return `plan(${block.id} → ${block.outcome}${reason})`;
    }
  }
}

export function describeResult(result: ToolResult): string {
  const parts = [(result.isError ? 'error ' : '') + result.content.map(describeBlock).join(', ')];
  if (result.savedOutput !== undefined) {
    const state = result.savedOutput.isComplete ? 'complete' : 'preview';
    parts.push(`[saved ${result.savedOutput.size || '?'} ${state}]`);
  }
  if (result.subagent !== undefined) {
    const sub = result.subagent;
    parts.push(
      `[subagent ${sub.agentId} ${sub.agentType || '?'}: ${sub.conversation.turns.length} turns]`,
    );
  }
  for (const c of result.completions) {
    parts.push(`[${c.status || '?'}: ${c.result || c.summary || ''}]`);
  }
  return parts.join(' ');
}
