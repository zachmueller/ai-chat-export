// The one-line summary shown next to a tool name: the command, the file path, and so on.

import type { ToolUse } from '../model.js';
import { collapseWhitespace, truncate } from '../model.js';

export const SUMMARY_LIMIT = 120;
const FALLBACK_KEYS = [
  'description',
  'command',
  'file_path',
  'path',
  'pattern',
  'query',
  'url',
  'prompt',
  'name',
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function oneLine(use: ToolUse): string | undefined {
  const data = isRecord(use.input) ? use.input : {};

  const field = (key: string): string | undefined => {
    const value = data[key];
    return typeof value === 'string' && value ? value : undefined;
  };
  const join = (sep: string, ...values: (string | undefined)[]): string | undefined =>
    values.filter(Boolean).join(sep) || undefined;

  let text: string | undefined;
  switch (use.name) {
    case 'Bash':
    case 'execute_bash':
    case 'shell':
      text = field('command');
      break;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      text = field('file_path');
      break;
    case 'NotebookEdit':
    case 'NotebookRead':
      text = field('notebook_path');
      break;
    case 'Grep':
    case 'Glob':
    case 'glob':
      text = join(' in ', field('pattern'), field('path'));
      break;
    case 'WebFetch':
      text = field('url');
      break;
    case 'WebSearch':
      text = field('query');
      break;
    case 'Agent':
    case 'Task':
      text = join(': ', field('subagent_type'), field('description'));
      break;
    case 'invoke_sub_agent':
      text = join(
        ': ',
        field('name') ?? field('subAgentName') ?? field('agentName'),
        field('explanation') ?? use.title,
      );
      break;
    case 'TodoWrite': {
      const todos = data.todos;
      text = Array.isArray(todos) ? `${todos.length} items` : undefined;
      break;
    }
    case 'Skill':
      text = field('skill') ?? field('command');
      break;
    case 'load_resource':
      text = field('id');
      break;
    case 'read_file':
    case 'str_replace':
    case 'fs_write':
    case 'write':
    case 'read':
      text = field('path') ?? firstOperationPath(data);
      break;
    default:
      text = FALLBACK_KEYS.map(field).find(Boolean) ?? use.title;
  }
  if (!text) return undefined;
  return truncate(collapseWhitespace(text), SUMMARY_LIMIT);
}

function firstOperationPath(data: Record<string, unknown>): string | undefined {
  const ops = data.operations;
  if (!Array.isArray(ops)) return undefined;
  const paths = ops.flatMap((op: unknown) =>
    isRecord(op) && typeof op.path === 'string' ? [op.path] : [],
  );
  const [first] = paths;
  if (first === undefined) return undefined;
  return paths.length === 1 ? first : `${first} (+${paths.length - 1} more)`;
}
