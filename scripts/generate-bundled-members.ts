// Writes the checked bundled libraries into the repository: `bun run bundled-members`.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderBundledSnapshot } from '../src/bundled-library-check.ts';

writeFileSync(
    join(import.meta.dirname, '../src/frontend/bundled-snapshot.ts'),
    renderBundledSnapshot(),
);
