// Runs before every test file: no test may read the user's real config file or write the real
// index cache. Tests that need a config write one under this XDG_CONFIG_HOME, or pass a path.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ace-env-'));
process.env.XDG_CONFIG_HOME = join(dir, 'config');
process.env.XDG_CACHE_HOME = join(dir, 'cache');
delete process.env.CHAT_EXPORT_CONFIG;
