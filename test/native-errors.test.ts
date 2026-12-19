import { isHostService } from '../src/host-services.ts';
import { executionEnabled } from './backend/backends.ts';
import { expect, it } from 'bun:test';
import { builtinTypes } from '../src/frontend/builtins.ts';
import { runtimeErrorRow } from '../src/runtime-errors.ts';
import { typedProgram } from './backend/typed-program.ts';
import { testHostForeign, testHostProject } from './platforms/test-host.ts';
import { returned } from './backend/checked-entry.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { detectTarget } from '../src/backend/host.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';

/** Exercise throwing imports before migrating the public registry. */
const program = (source: string) => {
    // Effectful services are platform operations, never custom native environment entries.
    const environment = new Map([...builtinTypes()].filter(([name]) => !isHostService(name)));
    const signature = environment.get('panic')!;
    if (signature.body.tag !== 'fn') throw Error('Expected a native function');
    environment.set('panic', {
        ...signature,
        body: { ...signature.body, throws: runtimeErrorRow('Panic') },
    });
    return typedProgram(source, { environment });
};

const sources = [
    'try { panic("boom") } catch { Panic(message) -> message }',
    'fn apply(f) { f("boom") }\ntry { apply(panic) } catch { Panic(message) -> message }',
    'try { let f = panic\n f("boom") } catch { Panic(message) -> message }',
    '// laminar: dual\nfn hold(mut n) ~{ lens x <- n\n () }\ntry { let x = ~hold(1)\n panic("boom") } catch { Panic(message) -> message }',
];

for (const [index, source] of sources.entries()) {
    const expected = 'boom';
    const output = '';
    it(`propagates a native error through entry path ${index}`, () => {
        const p = program(source);
        let printed = '';
        expect(executeTypedProgram(p, { stdout: (text) => (printed += text) })).toBe(expected);
        expect(printed).toBe(output);
        for (const target of [goTarget('test'), cTestTarget('test')]) {
            const concrete = compileConcreteProgram(p, target, [
                { unit: p.units.at(-1)!.id, arguments: [] },
            ]);
            expect(
                (target.abi === 'go' ? emitGo(concrete) : emitC(concrete)).length,
            ).toBeGreaterThan(0);
        }
    });
    for (const name of ['native', 'go'] as const)
        (executionEnabled(name) ? it : it.skip)(
            `executes native error entry path ${index} on ${name}`,
            async () => {
                const p = program(source);
                const concrete = compileConcreteProgram(p, detectTarget(name), [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]);
                if (name === 'go')
                    await buildAndRunGo(emitGo(concrete), { expected: [expected], output });
                else
                    await buildAndRun(emitC(concrete), {
                        compiler: 'clang',
                        sanitize: true,
                        expected: [expected],
                        output,
                    });
            },
            60000,
        );
}

it('delivers a suspended host error through the checked invoke edge', () => {
    // The test platform's checked `Console.getInput` throws IoError through the foreign edge.
    const project = testHostProject(
        'try { Console.getInput("prompt") } catch { IoError({message}) -> message }',
    );
    let output = '';
    expect(
        executeTypedProgram(project.program, {
            foreign: testHostForeign(project),
            stdout: (text) => (output += text),
            stdin: () => {
                throw Error('read failed');
            },
        }),
    ).toEqual(returned('read failed'));
    expect(output).toBe('prompt');
});
