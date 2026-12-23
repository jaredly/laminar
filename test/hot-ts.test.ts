import { expect, test } from 'bun:test';
import { lowerTs } from '../src/backends/ts/lower.ts';
import type { Request, Run } from '../src/backends/ts/runtime.ts';
import { definitionTableKey, unitSchemeFingerprint } from '../src/runtime/fingerprint.ts';
import {
    compileHotTs,
    createTsRuntime,
    registerHotTsProgram,
    type HotTsDefinitions,
    type TsRuntime,
} from '../src/hot/ts-runtime.ts';
import { checkReplCell } from '../src/repl.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { rootDefinition } from './root-identity.ts';

/** A checked program with an entry (and any declarations) from one prompt cell. */
function programOf(text: string): TypedProgram {
    const checked = checkReplCell([], { id: 'cell', text });
    if (checked.kind !== 'checked')
        throw new Error(`expected a checked program, got ${JSON.stringify(checked)}`);
    return checked.program;
}

function keyOf(program: TypedProgram, name: string): string {
    const definition = rootDefinition(name);
    const unit = program.units.find((candidate) => candidate.definition === definition);
    if (!unit) throw new Error(`no definition ${name}`);
    return definitionTableKey(definition, unitSchemeFingerprint(unit));
}

function definitionOf<T>(defs: HotTsDefinitions, program: TypedProgram, name: string): T {
    const value = defs[keyOf(program, name)];
    if (value === undefined) throw new Error(`definition ${name} is not registered`);
    return value as T;
}

/** Drive a generated run to completion; these programs never ask the host for anything. */
function runToDone(rt: TsRuntime, execution: Generator<Request, unknown, unknown>): unknown {
    let step = execution.next();
    while (!step.done) {
        if ((step.value as { op: string }).op === 'poll') {
            step = execution.next();
            continue;
        }
        throw new Error(`unexpected host request ${JSON.stringify(step.value)}`);
    }
    return step.value;
}

test('hot emission registers definitions and runs through the table', () => {
    const program = programOf('fn double(n) { n * 2 }\n\ndouble(21)');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    const compiled = compileHotTs(program, { rt, defs });
    expect(compiled.startProgram).toBeDefined();
    compiled.register();

    expect(defs[keyOf(program, 'double')]).toBeFunction();
    const execution = compiled.startProgram!({});
    expect(runToDone(rt, execution)).toBe(42);
});

test('hot emission has a registration entry and resolves every call site through the table', () => {
    const program = programOf('fn double(n) { n * 2 }\n\ndouble(21)');
    const { code } = lowerTs(program, { javascript: true, suspending: true, hot: true });
    expect(code).toContain('function __lm_register(only)');
    expect(code).toContain('__lm_defs[');
    expect(code).toContain('only.includes(');
    // No module-local runtime or definitions object: the factory supplies both.
    expect(code).not.toContain('createRuntime(');
    expect(code).not.toContain('const rt');
});

test('a definitions-only document compiles and registers without an entry', () => {
    const program = programOf('fn double(n) { n * 2 }');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    const compiled = compileHotTs(program, { rt, defs });
    expect(compiled.startProgram).toBeUndefined();
    compiled.register();
    const double = definitionOf<(n: number) => Run<number>>(defs, program, 'double');
    expect(runToDone(rt, double(21))).toBe(42);
});

test('a register-only module installs only the requested definitions', () => {
    const program = programOf('fn double(n) { n * 2 }\nfn triple(n) { n * 3 }\n\n()');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    const compiled = compileHotTs(program, { rt, defs, registerOnly: true });
    expect(compiled.startProgram).toBeUndefined();
    compiled.register([keyOf(program, 'triple')]);
    expect(defs[keyOf(program, 'triple')]).toBeFunction();
    expect(defs[keyOf(program, 'double')]).toBeUndefined();
});

test('a body swap replaces the entry while old call sites keep resolving it', () => {
    const first = programOf('fn double(n) { n * 2 }\nfn useDouble(n) { double(n) + 1 }\n\n()');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    const initial = compileHotTs(first, { rt, defs });
    initial.register();
    // The old generation's function object closes over the same table.
    const oldUseDouble = definitionOf<(n: number) => Run<number>>(defs, first, 'useDouble');

    const second = programOf('fn double(n) { n * 3 }\nfn useDouble(n) { double(n) + 1 }\n\n()');
    registerHotTsProgram(second, { rt, defs });

    // The call site inside the old body resolves the swapped definition.
    expect(rt.runProgram(oldUseDouble(21))).toBe(64);
});

test('a changed signature registers a second table key and leaves the old entry', () => {
    const intProgram = programOf('fn scale(n) { n * 2 }\n\n()');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    compileHotTs(intProgram, { rt, defs }).register();
    const intKey = keyOf(intProgram, 'scale');
    const oldScale = defs[intKey];

    const floatProgram = programOf('fn scale(n: Float) { n * 2.0 }\n\n()');
    registerHotTsProgram(floatProgram, { rt, defs });
    const floatKey = keyOf(floatProgram, 'scale');

    expect(floatKey).not.toBe(intKey);
    expect(defs[intKey]).toBe(oldScale);
    expect(defs[floatKey]).not.toBe(oldScale);
    expect(rt.runProgram((defs[intKey] as (n: number) => Run<number>)(21))).toBe(42);
    expect(rt.runProgram((defs[floatKey] as (n: number) => Run<number>)(21.5))).toBe(43);
});

test('a suspended self-tail loop delegates to the swapped body at its next iteration', () => {
    const first = programOf('fn loop(mut n) { if dup(~n) == 0 then 0 else loop(n - 1) }\n\n()');
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    compileHotTs(first, { rt, defs }).register();
    const oldLoop = definitionOf<(n: number) => Run<number>>(defs, first, 'loop');

    // Same signature, so the loop's own table key is replaced. The compiled loop must notice and
    // continue in the new body rather than finishing its old one.
    const second = programOf('fn loop(mut n) { if dup(~n) == 0 then 7 else loop(n - 1) }\n\n()');
    registerHotTsProgram(second, { rt, defs });

    expect(rt.runProgram(oldLoop(3))).toBe(7);
});
