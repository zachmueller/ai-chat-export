// Runs before every test file: no test may read the user's real config file, write the real
// index cache, or deliver into the real home's default delivery folder. Tests that need a
// config write one under this XDG_CONFIG_HOME, or pass a path. The opt-in real-data run keeps
// the real home, since it reads the machine's own stores.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ace-env-'));
process.env.XDG_CONFIG_HOME = join(dir, 'config');
process.env.XDG_CACHE_HOME = join(dir, 'cache');
delete process.env.CHAT_EXPORT_CONFIG;
if (process.env.CHAT_EXPORT_REAL_DATA !== '1') process.env.CHAT_EXPORT_HOME = join(dir, 'home');
