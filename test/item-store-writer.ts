// A child process for test/item-store.test.ts: it writes and reads one shared item store, as a
// second CLI run would. Exit status 1 means a read returned something other than what was
// written under that key.
import { createHash } from 'node:crypto';
import { DirectoryItemBacking } from '../src/cache/item-store.ts';

const [root, worker = '0', rounds = '20'] = process.argv.slice(2);
const backing = new DirectoryItemBacking(root!);
const payload = (key: string) => ({
    header: createHash('sha256').update(key).digest('hex').repeat(2000),
    definitions: [key, `${key}!`],
});
const shared = (i: number) => `shared-${i}`;

let mismatches = 0;
for (let round = 0; round < Number(rounds); round++) {
    // Every worker writes the same shared keys, so their renames race on one file each.
    backing.set(shared(round % 5), payload(shared(round % 5)));
    backing.set(`own-${worker}-${round}`, payload(`own-${worker}-${round}`));
    for (let i = 0; i < 5; i++) {
        const found = backing.get(shared(i));
        if (found !== undefined && JSON.stringify(found) !== JSON.stringify(payload(shared(i))))
            mismatches++;
    }
}
process.exit(mismatches ? 1 : 0);
