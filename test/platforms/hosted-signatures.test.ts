// Phase 2 of docs/plans/unify-browser-host-adapters.md: the worker's checked platform exposes
// each hosted operation's checked signature and the platform's resource identities, which is
// what a shared adapter needs to convert values by declared type.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { SemanticFlow, SemanticType } from '../../src/frontend/elaborated.ts';
import { hostedDefinitions } from '../../src/browser-platform.ts';
import { registerPlaygroundFiles } from '../../web/bundled-platforms.ts';
import { checkPlaygroundSource } from '../../web/platform.ts';
import { MAIN, MODE, SETTINGS } from './image-draw-fixtures.ts';
// Registers the bundled platforms the strict check resolves.
import '../../web/bundled-platform-files.ts';

setDefaultTimeout(60_000);

const demo = `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() {
    Console.print("hi")
}
`;

const con = (name: string): SemanticType => ({ tag: 'con', name, args: [] });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value, mode: 'shared' });

/** The operation's checked type, looked up by its qualified Laminar name. */
function signatureOf(checked: ReturnType<typeof checkPlaygroundSource>, name: string) {
    const id = hostedDefinitions(checked.hosted!.operations).get(name)!;
    return checked.hosted!.operations.find((operation) => operation.id === id)!.signature;
}

describe('hosted operation signatures', () => {
    it('carries parameter and result types for every operation', () => {
        const checked = checkPlaygroundSource(demo);
        expect(checked.diagnostics).toEqual([]);
        const below = signatureOf(checked, 'Random.below');
        expect(below.tag === 'fn' && below.args).toEqual([{ ...plain(con('Int')) }]);
        const read = signatureOf(checked, 'File.readBytes');
        expect(read.tag === 'fn' && read.result).toMatchObject({
            tag: 'plain',
            value: { tag: 'con', name: 'Vector', args: [con('U8')] },
        });
        // The declared error row travels with the type, so an adapter can convert a thrown payload.
        expect(read.tag === 'fn' && read.throws?.tag).toBe('record');
        for (const operation of checked.hosted!.operations)
            expect(operation.signature.tag).toBe('fn');
    });

    it('names no resources for a platform without any', () => {
        expect(checkPlaygroundSource(demo).hosted!.resources).toEqual([]);
    });

    it('names the resource types, which appear as ordinary con names in signatures', () => {
        // The corpus application lives beside the package, as in the browser host test.
        const path = '/playground/apps/image-draw/main.lm';
        registerPlaygroundFiles({
            '/playground/apps/image-draw/Settings.lm': SETTINGS,
            '/playground/apps/image-draw/Mode.lm': MODE,
        });
        const source = `// laminar: dual\n${MAIN.replace(
            'app { pf: platform "../pf" }',
            'app { pf: platform "../../platforms/image-draw" }',
        )}`;
        const checked = checkPlaygroundSource(source, { path });
        expect(checked.diagnostics).toEqual([]);
        const resources = checked.hosted!.resources!;
        expect(resources).toHaveLength(1);
        const create = signatureOf(checked, 'Canvas.create');
        expect(create.tag === 'fn' && create.result).toMatchObject({
            tag: 'plain',
            value: { tag: 'con', name: resources[0] },
        });
    });
});
