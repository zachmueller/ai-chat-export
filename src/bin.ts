#!/usr/bin/env node
// Harnesses launch MCP servers with their own PATH, so `env node` may find an older Node. Check
// before loading anything else, and say so on stderr (stdout belongs to the MCP protocol).
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  process.stderr.write(
    `ai-chat-export needs Node 24 or later, but ${process.execPath} is ${process.version}.\n` +
      'Point your harness at a Node 24 binary: command = "/path/to/node24/bin/node", args = ["/path/to/ai-chat-export/dist/bin.js", "mcp"].\n',
  );
  process.exitCode = 1;
} else {
  const { run } = await import('./cli.js');
  process.exitCode = await run(process.argv.slice(2));
}
