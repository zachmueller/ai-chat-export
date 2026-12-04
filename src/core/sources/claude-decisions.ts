// The human's decisions in Claude Code transcripts: answers to `AskUserQuestion`, plan approvals
// and rejections (`ExitPlanMode`), and tool calls the human denied at a permission prompt.
// Implements docs/transcript-formats.md "Claude Code", rule 10.
//
// The answers come from the result record's structured `toolUseResult`, never from the
// `tool_result` string: that string embeds typed text unescaped and appends previews, so it
// can't be parsed back reliably. Any shape this doesn't recognize gives undefined, and the call
// renders as an ordinary tool call.

import type { Ask, AskOption, AskQuestion, PlanDecision } from '../model.js';
import { ask, nonEmpty, planDecision } from '../model.js';
import { matchAnswer } from './ask.js';
import type { JsonObject } from './json.js';
import { asArray, asObject, asString, field, isObject } from './json.js';

const REJECTED = "The user doesn't want to proceed with this tool use.";
const REASON = 'The user provided the following reason for the rejection:';
/** The harness's correction when a call was interrupted while running, not refused. */
const STOPPED = 'this call was stopped while running';

/** The text of a `tool_result` block's content, string or list. */
function resultString(content: unknown): string {
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const item of asArray(content) ?? []) {
    const value = asString(field(item, 'text'));
    if (value !== undefined) parts.push(value);
  }
  return parts.join('\n');
}

export interface Denial {
  /** What the human typed, when they gave a reason. */
  reason?: string;
}

/**
 * Whether the human refused this call at a prompt. Automatic refusals (auto mode, permission
 * rules, safety checks) are not the human's and give undefined, as does a call stopped mid-run.
 */
export function humanDenial(block: JsonObject, record: JsonObject): Denial | undefined {
  if (block.is_error !== true) return undefined;
  const value = resultString(block.content);
  if (value.includes(STOPPED)) return undefined;
  const kind = asString(record.toolDenialKind);
  const decision = asObject(record.permissionDecision);
  const human =
    kind === 'user-rejected' ||
    (decision?.decision === 'reject' && decision.source === 'user_reject') ||
    (kind === undefined && decision === undefined && value.startsWith(REJECTED));
  if (!human) return undefined;
  const at = value.indexOf(REASON);
  const reason = at >= 0 ? nonEmpty(value.slice(at + REASON.length)) : undefined;
  return reason !== undefined ? { reason } : {};
}

/** An entry of a string-keyed map in untrusted JSON, without reaching the prototype. */
function entry(map: JsonObject | undefined, key: string): unknown {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
}

function option(value: unknown): AskOption | undefined {
  if (!isObject(value)) return undefined;
  const label = asString(value.label);
  if (label === undefined) return undefined;
  const o: AskOption = { label, chosen: false };
  const description = nonEmpty(value.description);
  if (description !== undefined) o.description = description;
  const preview = nonEmpty(value.preview);
  if (preview !== undefined) o.preview = asString(value.preview) ?? preview;
  return o;
}

/**
 * An `AskUserQuestion` call as an `ask` block. `result` and `record` are the paired
 * `tool_result` block and the record that holds it, when there is one.
 */
export function askFrom(
  id: string,
  input: unknown,
  result: JsonObject | undefined,
  record: JsonObject | undefined,
): Ask | undefined {
  const raw = asArray(field(input, 'questions'));
  if (raw === undefined || raw.length === 0) return undefined;
  const questions: AskQuestion[] = [];
  for (const q of raw) {
    const textValue = asString(field(q, 'question'));
    if (textValue === undefined) return undefined;
    const question: AskQuestion = {
      text: textValue,
      multiSelect: field(q, 'multiSelect') === true,
      options: (asArray(field(q, 'options')) ?? [])
        .map(option)
        .filter((o): o is AskOption => o !== undefined),
    };
    const header = nonEmpty(field(q, 'header'));
    if (header !== undefined) question.header = header;
    questions.push(question);
  }

  if (result === undefined) return ask(id, questions, 'unanswered');
  if (result.is_error === true) {
    return humanDenial(result, record ?? {}) ? ask(id, questions, 'dismissed') : undefined;
  }
  const structured = asObject(record?.toolUseResult);
  const answers = asObject(structured?.answers);
  if (answers === undefined) return undefined;
  const annotations = asObject(structured?.annotations);
  for (const q of questions) {
    const answer = asString(entry(answers, q.text));
    if (answer !== undefined) {
      q.answer = answer;
      const match = matchAnswer(
        answer,
        q.options.map((o) => o.label),
      );
      for (const i of match.chosen) (q.options[i] as AskOption).chosen = true;
      if (match.other !== undefined) q.other = match.other;
    }
    const notes = nonEmpty(field(entry(annotations, q.text), 'notes'));
    if (notes !== undefined) q.notes = notes;
  }
  return ask(id, questions, 'answered');
}

/** An `ExitPlanMode` call as a `plan` block. */
export function planFrom(
  id: string,
  input: unknown,
  result: JsonObject | undefined,
  record: JsonObject | undefined,
): PlanDecision | undefined {
  if (input !== null && !isObject(input)) return undefined;
  // An approved plan the human edited is in `toolUseResult`; the input has the original.
  const plan =
    asString(field(record?.toolUseResult, 'plan')) ?? asString(field(input, 'plan')) ?? '';
  if (result === undefined) return planDecision(id, plan, 'unanswered');
  if (result.is_error === true) {
    const denial = humanDenial(result, record ?? {});
    return denial ? planDecision(id, plan, 'rejected', denial.reason) : undefined;
  }
  return planDecision(id, plan, 'approved');
}
