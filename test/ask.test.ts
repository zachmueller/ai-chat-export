// Matching a harness's answer string back to the options it offered.
import { describe, expect, it } from 'vitest';
import { matchAnswer, splitSubOptions } from '../src/core/sources/ask.js';
import { answerLine, decisionLine, ask, planDecision } from './support/core.js';

describe('matchAnswer', () => {
  const labels = ['TypeScript', 'Go, Rust', 'Python'];

  it.each([
    ['Python', { chosen: [2] }],
    ['Go, Rust', { chosen: [1] }],
    ['Python, Go, Rust', { chosen: [2, 1] }],
    ['TypeScript, my own words, Python', { chosen: [0, 2], other: 'my own words' }],
    ['Something else, entirely', { chosen: [], other: 'Something else, entirely' }],
    ['Python, Python', { chosen: [2], other: 'Python' }],
    ['', { chosen: [] }],
  ])('%j', (answer, expected) => {
    expect(matchAnswer(answer, labels)).toEqual(expected);
  });
});

describe('splitSubOptions', () => {
  it.each([
    [
      'Technical Design [High-Level Design]',
      { title: 'Technical Design', subs: 'High-Level Design' },
    ],
    ['Design [A, B]', { title: 'Design', subs: 'A, B' }],
    ['Requirements', { title: 'Requirements' }],
    ['[odd]', { title: '[odd]' }],
  ])('%j', (answer, expected) => {
    expect(splitSubOptions(answer)).toEqual(expected);
  });
});

describe('one-line answers', () => {
  const q = {
    text: 'Pick',
    multiSelect: true,
    options: [
      { label: 'A', chosen: true },
      {
        label: 'B',
        chosen: true,
        subOptions: [
          { label: 'b1', chosen: true },
          { label: 'b2', chosen: false },
        ],
      },
      { label: 'C', chosen: false },
    ],
    other: 'and  more',
  };

  it('joins chosen labels, sub-options, and typed text', () => {
    expect(answerLine(q)).toBe('A, B [b1], and more');
  });

  it('falls back to the recorded answer when nothing matched', () => {
    expect(answerLine({ text: 'x', multiSelect: false, options: [], answer: 'raw' })).toBe('raw');
  });

  it('words each outcome for the outline', () => {
    expect(decisionLine(ask('k', [q, q], 'answered'))).toBe(
      'answered: A, B [b1], and more; A, B [b1], and more',
    );
    expect(decisionLine(ask('k', [q], 'dismissed'))).toBe('question dismissed');
    expect(decisionLine(ask('k', [q], 'unanswered'))).toBe('question not answered');
    expect(decisionLine(planDecision('p', 'x', 'approved'))).toBe('plan approved');
    expect(decisionLine(planDecision('p', 'x', 'rejected', 'no\nthanks'))).toBe(
      'plan rejected: no thanks',
    );
  });
});
