// Copies of example platforms that a test may edit, and what a build of one is asked.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CompileSession } from '@/src/cache-types.ts';
import type { DevBuild, DevResult } from '@/src/dev/session.ts';
import { ItemCache, sessionOf } from '@/src/item-cache.ts';

const examples = join(import.meta.dir, '../../examples/platforms');

/** One for all the tests of a file, so that only the first build checks the platform. */
export const sharedSession = (): CompileSession =>
    sessionOf(new ItemCache({ version: 'dev-test' }));

export class Project {
    constructor(readonly root: string) {}

    path(name: string): string {
        return join(this.root, name);
    }
    read(name: string): string {
        return readFileSync(this.path(name), 'utf8');
    }
    write(name: string, text: string): void {
        mkdirSync(dirname(this.path(name)), { recursive: true });
        writeFileSync(this.path(name), text);
    }
    edit(name: string, from: string, to: string): void {
        const text = this.read(name);
        if (!text.includes(from)) throw new Error(`${name} does not contain ${from}`);
        this.write(
            name,
            text.replace(from, () => to),
        );
    }
}

export const temporaryDirectory = (): string =>
    realpathSync(mkdtempSync(join(tmpdir(), 'laminar-dev-')));

function copyIn(directory: string, platform: string, app: string): Project {
    const root = mkdtempSync(join(directory, `${platform}-`));
    for (const part of [`apps/${app}`, 'platform'])
        cpSync(join(examples, platform, part), join(root, part), {
            recursive: true,
            filter: (path) => !path.includes('laminar_generated'),
        });
    return new Project(root);
}

/** The counter: a model and messages with generated schemas, and a host of several modules. */
export const teaUiIn = (directory: string) => copyIn(directory, 'tea-ui', 'counter');
export const teaUiMain = 'apps/counter/main.lm';

export const declarativeUiIn = (directory: string, app: string) =>
    copyIn(directory, 'declarative-ui', app);

/** Smaller, for tests that need many builds: one with tea-ui takes ten times as long. */
export const ledgerIn = (directory: string) => copyIn(directory, 'retained-values', 'ledger');
export const ledgerMain = 'apps/ledger/main.lm';

export function good(result: DevResult): DevBuild {
    if (!result.ok) throw new Error(result.diagnostics);
    return result.build;
}

export function bad(result: DevResult): string {
    if (result.ok) throw new Error('The build succeeded');
    return result.diagnostics;
}

export function servedText(build: DevBuild, path: string): string {
    const body = build.files.get(path)?.body;
    if (body === undefined) throw new Error(`${path} is not served`);
    return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

/** The program itself: a generation behind the facade, or a product's module if it has none. */
export const programPath = (build: DevBuild): string =>
    build.swapKey === undefined
        ? 'host/ts-browser/laminar_generated/program.js'
        : `@laminar/gen/${build.generation}.js`;
export const programText = (build: DevBuild): string => servedText(build, programPath(build));
