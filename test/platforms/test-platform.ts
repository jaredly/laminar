/**
 * The minimal test platform (`examples/platforms/test-platform`) and helpers that select it.
 * Tests use the package itself for platform applications, and its compiler selection as the
 * default platform parameter of the compiler APIs they call.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { parseSource } from '@/src/parse.ts';
import type { ResolvedPlatformSelection } from '@/src/runtime-services.ts';

/** Absolute path of the in-repo test platform package. */
export const testPlatformDirectory = fileURLToPath(
    new URL('../../examples/platforms/test-platform/', import.meta.url),
);

/** The platform header to use from a file inside `examples/` (or another fixed location). */
export const TEST_PLATFORM_RELATIVE = './platforms/test-platform';

/** A platform header naming the test platform relative to a file path. */
export function testPlatformHeader(file: string, path?: string): string {
    const target =
        path ??
        relative(dirname(resolve(file)), testPlatformDirectory)
            .split(sep)
            .join('/');
    const local =
        target === '.'
            ? './'
            : target === '..'
              ? '../'
              : target.startsWith('./') || target.startsWith('../')
                ? target
                : `./${target}`;
    return `app { pf: platform ${JSON.stringify(local)} }\n`;
}

let selection: ResolvedPlatformSelection | undefined;

/** The compiler authority of the test platform package, for compiler API tests. */
export function testPlatformSelection(): ResolvedPlatformSelection {
    if (selection) return selection;
    const file = join(testPlatformDirectory, 'apps/empty.lm');
    const prepared = prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: realpathSync(file),
        target: 'ts',
        typeErrors: 'strict',
        resolveTarget: contractCheckTarget,
    });
    return (selection = prepared.selection);
}

/** The test platform's id, read from its contract. */
export function testPlatformId(): string {
    const parsed = parseSource(readFileSync(join(testPlatformDirectory, 'platform.lm'), 'utf8'));
    for (const item of parsed.items)
        if (item.kind === 'valid' && item.value.type === 'platform-header') return item.value.name;
    throw Error('test platform contract has no platform header');
}
