// The randomized walk over lib/state, shared by the backend tests. Its entry prints one line per
// seed and returns unit. Output comes from the test-only `print` binding, as in the corpus.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFilesystemModuleHost } from '@/src/module-filesystem.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { internalOutputBindings } from '../backend/internal-output.ts';

export const entryPath = fileURLToPath(new URL('./random.lm', import.meta.url));

/** The entry with its failures returned as data, so a throw is a failed result, not a pass. */
export const entrySource = checkedEntry(readFileSync(entryPath, 'utf8'));

export const expectedResult = returned(null);

/** One line per seed, `nodes` being the commits that added a node plus the root. */
export const expectedOutput =
    'seed 7: nodes 31 commits 30 undos 21 redos 8 jumps 10 previews 21 shown 13\n' +
    'seed 12345: nodes 26 commits 25 undos 20 redos 3 jumps 12 previews 29 shown 11\n';

export const entryOptions = () => ({
    source: { id: entryPath, path: entryPath },
    host: createFilesystemModuleHost(),
    serviceBindings: internalOutputBindings(),
});
