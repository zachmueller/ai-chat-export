// Runs the MCP server over stdio. stdout carries the protocol, so everything else goes to
// stderr. There's no network listener.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, type ServerOptions } from './server.js';

/** Serves until the client closes the connection or stdin ends. */
export async function serveStdio(options: ServerOptions = {}): Promise<void> {
  const server = createServer(options);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    // The transport doesn't treat the end of stdin as a close; a client that exits (or a pipe
    // that ends) must still shut the server down cleanly.
    process.stdin.once('end', () => resolve());
    process.stdin.once('close', () => resolve());
  });
  await server.connect(transport);
  await closed;
  await server.close();
}
