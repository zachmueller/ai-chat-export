// Scrubber: a positive and a negative case per rule, and every block type walked.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_RULES, Scrubber, scrub } from '../src/core/scrub.js';
import {
  ask,
  compaction,
  context,
  conversationForTest,
  notice,
  planDecision,
  slashCommand,
  text,
  thinking,
  toolResult,
  toolUse,
  type Turn,
} from './support/core.js';

const KEY = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const JWT =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
const PEM = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----';

function run(value: string): [string, Record<string, number>] {
  const s = new Scrubber();
  return [s.text(value), s.sortedCounts()];
}

describe('rules', () => {
  it.each([
    [`key ${KEY} here`, 'key [redacted: aws-access-key] here', 'aws-access-key'],
    [
      `aws_secret_access_key = ${SECRET}`,
      'aws_secret_access_key = [redacted: aws-secret]',
      'aws-secret',
    ],
    [`"SecretAccessKey": "${SECRET}"`, '"SecretAccessKey": "[redacted: aws-secret]"', 'aws-secret'],
    [
      `export AWS_SESSION_TOKEN=${SECRET}`,
      'export AWS_SESSION_TOKEN=[redacted: aws-secret]',
      'aws-secret',
    ],
    [`SessionToken: ${SECRET}`, 'SessionToken: [redacted: aws-secret]', 'aws-secret'],
    [
      'Authorization: AWS4-HMAC-SHA256 Credential=x',
      'Authorization: [redacted: auth-header]',
      'auth-header',
    ],
    [
      'X-Amz-Security-Token: FwoGZXIvYXdz',
      'X-Amz-Security-Token: [redacted: auth-header]',
      'auth-header',
    ],
    ["curl -H 'Bearer abcdefgh12345'", "curl -H 'Bearer [redacted: bearer-token]'", 'bearer-token'],
    ['Cookie: session=abc; theme=dark', 'Cookie: [redacted: cookie]', 'cookie'],
    ['Set-Cookie: id=1', 'Set-Cookie: [redacted: cookie]', 'cookie'],
    [`token ${JWT} end`, 'token [redacted: jwt] end', 'jwt'],
    [`before\n${PEM}\nafter`, 'before\n[redacted: private-key]\nafter', 'private-key'],
    [
      'https://example.com/k?X-Amz-Credential=AK%2F2026&X-Amz-Signature=abc123&x=1',
      'https://example.com/k?X-Amz-Credential=[redacted: presigned-url]&X-Amz-Signature=[redacted: presigned-url]&x=1',
      'presigned-url',
    ],
  ])('redacts %s', (input, expected, rule) => {
    const [out, counts] = run(input);
    expect(out).toBe(expected);
    expect(counts).toHaveProperty(rule);
  });

  it.each([
    'AKIA is a prefix; AKIAshort', // access key: too short
    'session_token = get_token()', // secret: not a literal value
    'the Authorization header is required', // no colon
    'Bearer of bad news', // too short / not a token
    'Cookie jar', // no colon
    'eyJ is how JSON base64 starts', // not a JWT
    '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----', // public key
    'X-Amz-Date=20261126T000000Z', // not a signature
    'commit 1a2b3c4d5e6f in /home/user/project', // internal content stays
  ])('leaves %s alone', (input) => {
    expect(run(input)).toEqual([input, {}]);
  });

  it('counts a JWT in a Bearer header once', () => {
    const [out, counts] = run(`Authorization: Bearer ${JWT}`);
    expect(out).toBe('Authorization: Bearer [redacted: jwt]');
    expect(counts).toEqual({ jwt: 1 });
  });

  it('treats letters of any script as word characters, like the Python engine', () => {
    expect(run(`é${KEY}`)).toEqual([`é${KEY}`, {}]);
    expect(run(`${KEY}é`)).toEqual([`${KEY}é`, {}]);
  });

  it('takes injected rules, adding the flags it needs', () => {
    const rules = [...BUILT_IN_RULES, { name: 'ticket', regex: /TKT-\d{4}/ }];
    const s = new Scrubber(rules);
    expect(s.text(`TKT-1234 and TKT-5678, key ${KEY}`)).toBe(
      '[redacted: ticket] and [redacted: ticket], key [redacted: aws-access-key]',
    );
    expect(s.sortedCounts()).toEqual({ 'aws-access-key': 1, ticket: 2 });
  });
});

describe('scrub', () => {
  it('walks every block type', () => {
    const k = KEY;
    const sub = conversationForTest({
      sessionId: 'sub',
      title: `sub ${k}`,
      turns: [{ id: 's1', role: 'user', blocks: [text(k)] }],
    });
    const result = toolResult('t', [text(k)]);
    result.completions.push({ summary: k, result: k });
    result.subagent = { agentId: 'a', agentType: 'x', description: k, conversation: sub };
    const use = { ...toolUse('t', 'Bash', { command: k, env: [{ [k]: k }] }), result, title: k };
    const turns: Turn[] = [
      { id: '1', role: 'user', blocks: [text(k), slashCommand('/x', k, k), context(k, k)] },
      {
        id: '2',
        role: 'assistant',
        blocks: [thinking(k), use, toolResult('o', [text(k)])],
      },
      { id: '3', role: 'system', blocks: [notice('taskEvent', k), compaction(k, 'auto')] },
    ];
    const c = conversationForTest({ sessionId: 's', title: `title ${k}`, turns });
    expect(scrub(c)).toEqual({ 'aws-access-key': 20 });
    expect(JSON.stringify(c)).not.toContain(k);
  });

  it('walks questions, plans, and denial reasons', () => {
    const k = KEY;
    const question = {
      text: k,
      header: k,
      multiSelect: false,
      answer: k,
      other: k,
      notes: k,
      options: [
        {
          label: k,
          description: k,
          preview: k,
          chosen: true,
          subOptionsLabel: k,
          subOptions: [{ label: k, description: k, chosen: false }],
        },
      ],
    };
    const denied = { ...toolUse('b', 'Bash', {}), approval: 'reject', approvalReason: k };
    const turns: Turn[] = [
      {
        id: '1',
        role: 'assistant',
        blocks: [ask('q', [question], 'answered'), planDecision('p', k, 'rejected', k), denied],
      },
    ];
    const c = conversationForTest({ turns });
    expect(scrub(c)).toEqual({ 'aws-access-key': 14 });
    expect(JSON.stringify(c)).not.toContain(k);
  });

  it('reaches paths, the branch and written-file paths', () => {
    const rules = [{ name: 'host', regex: /build-host-\d+/ }];
    const use = toolUse('t', 'Write', { file_path: '/mnt/build-host-7/a.py' });
    use.filesWritten.push('/mnt/build-host-7/a.py');
    const c = conversationForTest({
      cwd: '/mnt/build-host-7',
      paths: ['/mnt/build-host-7', '/tmp/other'],
      gitBranch: 'fix/build-host-7',
      turns: [{ id: '1', role: 'assistant', blocks: [use] }],
    });
    expect(scrub(c, rules)).toEqual({ host: 5 });
    expect(c.cwd).toBe('/mnt/[redacted: host]');
    expect(c.paths).toEqual(['/mnt/[redacted: host]', '/tmp/other']);
    expect(c.gitBranch).toBe('fix/[redacted: host]');
    expect(use.filesWritten).toEqual(['/mnt/[redacted: host]/a.py']);
  });

  it('leaves absent optional fields absent', () => {
    const use = toolUse('t', 'Bash', { command: 'ls' });
    const c = conversationForTest({
      turns: [{ id: '1', role: 'assistant', blocks: [use, slashCommand('/x'), compaction()] }],
    });
    scrub(c);
    expect(Object.keys(use)).not.toContain('title');
    expect(c.turns[0]?.blocks[1]).toEqual(slashCommand('/x'));
    expect(c.turns[0]?.blocks[2]).toEqual(compaction());
  });

  it('keeps a "__proto__" key in tool input as a plain key', () => {
    const input = JSON.parse(`{"__proto__": {"x": "${KEY}"}}`) as unknown;
    const use = toolUse('t', 'Bash', input);
    scrub(conversationForTest({ turns: [{ id: '1', role: 'assistant', blocks: [use] }] }));
    expect(Object.getPrototypeOf(use.input)).toBe(Object.prototype);
    expect(JSON.stringify(use.input)).toBe('{"__proto__":{"x":"[redacted: aws-access-key]"}}');
  });
});
