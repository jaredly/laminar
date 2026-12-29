import { expect, it } from 'bun:test';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';

/** Runs `call`, and says which `IoError` it raised, if it raised one. */
const caught = (call: string) => `try { ${call} } catch {
    IoError(e) -> "\${e.operation}/\${e.resource}/\${e.message}"
}`;

/** Fails on the program's own text, not on what the runner writes of the entry's result. */
const failing = (text: string) => {
    if (text.startsWith('boom')) throw Error('closed');
};

const programs = {
    print: caught('print("boom")\n"ok"'),
    write: caught('write("boom")\n"ok"'),
    getInput: caught('getInput("boom")'),
    'print as a value': caught('let f = print\nf("boom")\n"ok"'),
};

function compile(source: string) {
    const p = checkSource(checkedEntry(source));
    const target = wasmTarget({ stdin: true });
    return emitWasm(
        compileConcreteProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]),
    );
}

/** What the reference and direct Wasm give for one program under the same host. */
function both(source: string, host: { stdout: (text: string) => void; stdin: () => string }) {
    const reference = executeTypedProgram(checkSource(checkedEntry(source)), host);
    const [wasm] = runWasm(compile(source), host).results;
    return { reference, wasm };
}

for (const [name, source] of Object.entries(programs))
    it(`raises IoError when stdout fails under ${name}`, () => {
        const { reference, wasm } = both(source, { stdout: failing, stdin: () => 'line' });
        const operation = name === 'print as a value' ? 'print' : name;
        expect(wasm).toEqual(returned(`${operation}/stdout/closed`));
        expect(wasm).toEqual(reference as never);
    });

it('raises IoError when stdin fails', () => {
    const { reference, wasm } = both(programs.getInput, {
        stdout: () => {},
        stdin: () => {
            throw Error('unreadable');
        },
    });
    expect(wasm).toEqual(returned('getInput/stdin/unreadable'));
    expect(wasm).toEqual(reference as never);
});

it('reads the end of input as an empty line', () => {
    const { reference, wasm } = both(programs.getInput, { stdout: () => {}, stdin: () => '' });
    expect(wasm).toEqual(returned(''));
    expect(wasm).toEqual(reference as never);
});
