import { factsOf } from '@/src/optimized-ir/facts.ts';
import { describe, expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { legacySelection } from './platforms/legacy-host.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendDiagnostic, goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { detectTarget } from '../src/backend/host.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { compileTs } from './backend/checked-source.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerLinearProgram } from '../src/linear-ir/lower-linear.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import {
    irPlain,
    irCon,
    irUnit,
    type Instruction,
    type TypedProgram,
} from '../src/typed-ir/typed-ir.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';

const diagnostic = {
    code: 'deferred.type',
    message: 'Type checking was deferred here',
    source: { file: 'sample.lm', span: { start: 12, end: 19 } },
};
const trap = (type = irUnit()): Instruction => ({
    op: 'trap',
    origin: 'trap-origin',
    out: { id: 'fatal', type: irPlain(type) },
    diagnostic,
});
const unit = (instructions: Instruction[], result: string, diverges = false): TypedProgram => ({
    schemaVersion: 1,
    phase: 'checked',
    imports: [],
    units: [
        {
            id: 'entry',
            signature: { quantified: [], type: irUnit() },
            origins: [{ id: 'origin' }, { id: 'trap-origin' }],
            bindings: [],
            loans: [],
            functions: [],
            entry: {
                origin: 'origin',
                instructions,
                result,
                cleanup: [],
                ...(diverges ? { diverges: true as const } : {}),
            },
        },
    ],
});
const terminal = () => unit([trap()], 'fatal', true);
const joined = (): TypedProgram => {
    const program = unit(
        [
            {
                op: 'case',
                origin: 'origin',
                out: { id: 'joined', type: irPlain(irCon('Int')) },
                value: 'condition',
                cases: [
                    {
                        pattern: { kind: 'literal', type: irCon('Bool'), value: true },
                        body: {
                            origin: 'origin',
                            instructions: [trap(irCon('NoStorageLayout'))],
                            result: 'fatal',
                            cleanup: [],
                            diverges: true,
                        },
                    },
                    {
                        pattern: { kind: 'literal', type: irCon('Bool'), value: false },
                        body: {
                            origin: 'origin',
                            instructions: [],
                            result: 'number',
                            cleanup: [],
                        },
                    },
                ],
            },
        ],
        'joined',
    );
    const entry = program.units[0]!.entry;
    entry.instructions.unshift(
        {
            op: 'constant',
            origin: 'origin',
            out: { id: 'condition', type: irPlain(irCon('Bool')) },
            value: true,
        },
        {
            op: 'constant',
            origin: 'origin',
            out: { id: 'number', type: irPlain(irCon('Int')) },
            value: { int: '7' },
        },
    );
    entry.result = 'joined';
    entry.instructions.push({
        op: 'bind',
        origin: 'origin',
        value: 'joined',
        pattern: { kind: 'drop', type: irCon('Int') },
    });
    entry.result = 'unused';
    entry.instructions.push({
        op: 'constant',
        origin: 'origin',
        out: { id: 'unused', type: irPlain(irUnit()) },
        value: null,
    });
    return program;
};
const inTry = () => {
    const error = { tag: 'union' as const, row: { tag: 'record' as const, fields: [] } };
    return unit(
        [
            {
                op: 'try',
                origin: 'origin',
                out: { id: 'tried', type: irPlain(irUnit()) },
                caught: { id: 'caught', type: irPlain(error) },
                body: {
                    origin: 'origin',
                    instructions: [trap()],
                    result: 'fatal',
                    cleanup: [],
                    diverges: true,
                },
                handler: {
                    origin: 'origin',
                    instructions: [
                        {
                            op: 'constant',
                            origin: 'origin',
                            out: { id: 'handled', type: irPlain(irUnit()) },
                            value: null,
                        },
                    ],
                    result: 'handled',
                    cleanup: [],
                },
            },
        ],
        'tried',
    );
};
const printingTrap = (): TypedProgram => {
    // `print` is the test platform's checked operation, taken from a checked program.
    const selection = legacySelection();
    const checked = checkSource('try print("") catch { IoError(_) -> () }', {
        platformSelection: selection,
    });
    const operation = selection.bindings.get('print')!.definition;
    const imported = checked.imports.find((entry) => entry.definition === operation)!;
    const printType = imported.type as any;
    const throws = printType.throws;
    const program = unit(
        [
            {
                op: 'global',
                origin: 'origin',
                out: { id: 'print', type: irPlain(printType) },
                instance: { definition: operation, arguments: [], type: printType },
            },
            {
                op: 'string',
                origin: 'origin',
                out: { id: 'text', type: irPlain(irCon('String')) },
                head: 'before',
                parts: [],
            },
            {
                op: 'try',
                origin: 'origin',
                out: { id: 'tried', type: irPlain(irUnit()) },
                caught: {
                    id: 'caught',
                    type: irPlain({ tag: 'union', row: throws }),
                },
                body: {
                    origin: 'origin',
                    instructions: [
                        {
                            op: 'call',
                            origin: 'origin',
                            out: { id: 'printed', type: irPlain(irUnit()) },
                            callee: 'print',
                            args: ['text'],
                            unwind: [],
                        },
                        trap(),
                    ],
                    result: 'fatal',
                    cleanup: [],
                    diverges: true,
                },
                handler: {
                    origin: 'origin',
                    instructions: [
                        {
                            op: 'bind',
                            origin: 'origin',
                            value: 'caught',
                            pattern: { kind: 'drop', type: { tag: 'union', row: throws } },
                        },
                        {
                            op: 'constant',
                            origin: 'origin',
                            out: { id: 'handled', type: irPlain(irUnit()) },
                            value: null,
                        },
                    ],
                    result: 'handled',
                    cleanup: [],
                },
            },
        ],
        'tried',
    );
    program.imports.push(imported);
    program.runtimeAuthority = checked.runtimeAuthority;
    return program;
};
const trappingFunction = (): TypedProgram => {
    const result = irCon('Int');
    const fnType = { tag: 'fn' as const, args: [], result: irPlain(result) };
    const program = unit(
        [
            {
                op: 'closure',
                origin: 'origin',
                out: { id: 'fn', type: irPlain(fnType) },
                function: 'fn',
                captures: [],
            },
            {
                op: 'call',
                origin: 'origin',
                out: { id: 'called', type: irPlain(result) },
                callee: 'fn',
                args: [],
            },
            {
                op: 'bind',
                origin: 'origin',
                value: 'called',
                pattern: { kind: 'drop', type: result },
            },
            {
                op: 'constant',
                origin: 'origin',
                out: { id: 'unused', type: irPlain(irUnit()) },
                value: null,
            },
        ],
        'unused',
    );
    program.units[0]!.functions.push({
        id: 'fn',
        origin: 'origin',
        type: fnType,
        captures: [],
        parameters: [],
        body: {
            origin: 'origin',
            instructions: [trap(irCon('FunctionResultHasNoStorage'))],
            result: 'fatal',
            cleanup: [],
            diverges: true,
        },
    });
    return program;
};
const concrete = (program: TypedProgram, target = cTestTarget('test'), optimize = true) =>
    compileConcreteProgram(program, target, [{ unit: 'entry', arguments: [] }], {
        optimization: { optimize },
    });
function fatal(run: () => unknown): BackendDiagnostic {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(BackendDiagnostic);
        return error as BackendDiagnostic;
    }
    throw Error('The fatal trap returned normally');
}

describe('fatal typed IR traps', () => {
    it('verifies divergence, retains dead output, and reports source', () => {
        const program = terminal();
        verifyTypedProgram(program);
        for (const optimize of [false, true]) {
            const optimized = prepareProgram(program, { optimize });
            expect(optimized.body.units[0]!.entry.instructions[0]!.op).toBe('trap');
            expect(factsOf(optimized).instructions[0]!.effects).toBe('unknown');
            const error = fatal(() => executeTypedProgram(optimized.body));
            expect(error.code).toBe(diagnostic.code);
            expect(error.message).toBe(diagnostic.message);
            expect(error.node).toBe('trap-origin');
            expect(error.source).toEqual(diagnostic.source);
        }
        expect(printTypedProgram(program)).toContain('deferred.type');
        const invalid = structuredClone(program);
        invalid.units[0]!.entry.cleanup = [
            { kind: 'drop-place', slot: { place: 'local', path: [] } },
        ];
        expect(() => verifyTypedProgram(invalid)).toThrow('never returns');
    });

    it('joins a divergent arm without demanding its nominal layout', () => {
        const program = joined();
        verifyTypedProgram(program);
        for (const optimize of [false, true]) {
            const lowered = concrete(program, cTestTarget('test'), optimize);
            expect(lowered.analysis.entries[0]!.values.some((v) => v.value === 'fatal')).toBe(
                false,
            );
            expect(
                lowered.analysis.layouts.some(
                    (l) => l.type.tag === 'con' && l.type.name === 'NoStorageLayout',
                ),
            ).toBe(false);
            expect(printConcreteProgram(lowered)).toContain('trap "deferred.type"');
        }
    });

    it('keeps a declared function result without representing the trap output', () => {
        const program = trappingFunction();
        const lowered = concrete(program);
        expect(lowered.analysis.variants).toHaveLength(1);
        expect(lowered.analysis.variants[0]!.values.some((v) => v.value === 'fatal')).toBe(false);
        expect(
            lowered.analysis.layouts.some(
                (l) => l.type.tag === 'con' && l.type.name === 'FunctionResultHasNoStorage',
            ),
        ).toBe(false);
        const linear = lowerLinearProgram(program);
        verifyLinearProgram(linear);
        expect(fatal(() => runJs(linear)).code).toBe(diagnostic.code);
    });

    it('does not enter a source handler', () => {
        const steps: string[] = [];
        const error = fatal(() =>
            executeTypedProgram(inTry(), { onStep: (_origin, op) => steps.push(op) }),
        );
        expect(error.code).toBe(diagnostic.code);
        expect(steps).toEqual(['try', 'trap']);
    });

    it('preserves prior output through reference and value-passing JS execution', () => {
        let referenceOutput = '';
        const error = fatal(() =>
            executeTypedProgram(printingTrap(), {
                stdout: (text) => (referenceOutput += text),
            }),
        );
        expect(error.code).toBe(diagnostic.code);
        expect(referenceOutput).toBe('before\n');

        const linear = lowerLinearProgram(printingTrap());
        verifyLinearProgram(linear);
        expect(printLinearProgram(linear)).toContain('trap "deferred.type"');
        let linearOutput = '';
        const linearError = fatal(() =>
            runJs(linear, { stdout: (text) => (linearOutput += text) }),
        );
        expect(linearError.code).toBe(diagnostic.code);
        expect(linearError.source).toEqual(diagnostic.source);
        expect(linearOutput).toBe('before\n');
    });

    it('runs through generic TypeScript with a structured fatal result', () => {
        const compiled = compileTs(printingTrap());
        const build = buildTs([{ name: 'trap', source: compiled.code }], ['bun']);
        try {
            for (const run of build.runs) {
                expect(run.result).toEqual({
                    trap: diagnostic.code,
                    diagnostic,
                });
                expect(run.files).toEqual({});
                expect(run.stdout).toBe('before\n');
            }
        } finally {
            build.cleanup();
        }
    });
});

const executable = (name: string) =>
    spawnSync(name, [name === 'go' ? 'version' : '--version'], { encoding: 'utf8' }).status === 0;

describe('fatal concrete backend traps', () => {
    it.skipIf(!executable('clang'))('reports and terminates native C without a result', () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-fatal-c-'));
        try {
            const source = emitC(concrete(printingTrap(), detectTarget('native')));
            const input = join(directory, 'program.c');
            const output = join(directory, 'program');
            writeFileSync(input, source);
            const built = spawnSync(
                'clang',
                [
                    '-std=c11',
                    '-Wall',
                    '-Wextra',
                    '-Werror',
                    '-pedantic',
                    input,
                    '-o',
                    output,
                    '-lm',
                ],
                // Injected include paths make SDK headers answer to -pedantic.
                {
                    encoding: 'utf8',
                    env: { ...process.env, CPATH: undefined, C_INCLUDE_PATH: undefined },
                },
            );
            expect(built.status, built.stderr).toBe(0);
            const run = spawnSync(output, [], { encoding: 'utf8' });
            expect(run.status).toBe(1);
            expect(run.stdout).toBe('before\n');
            expect(run.stderr).toContain(
                `laminar trap [${diagnostic.code}]: ${diagnostic.message}`,
            );
            expect(run.stderr).toContain('sample.lm:12-19');
            expect(run.stdout).not.toContain('\u001e');
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it.skipIf(!executable('go'))(
        'reports and terminates Go without a checked result',
        () => {
            const directory = mkdtempSync(join(tmpdir(), 'laminar-fatal-go-'));
            try {
                const source = emitGo(concrete(printingTrap(), goTarget('test')));
                const input = join(directory, 'main.go');
                const output = join(directory, 'program');
                writeFileSync(input, source);
                const formatted = spawnSync('gofmt', ['-w', input], { encoding: 'utf8' });
                expect(formatted.status, formatted.stderr).toBe(0);
                const built = spawnSync('go', ['build', '-o', output, input], {
                    encoding: 'utf8',
                    cwd: directory,
                    timeout: 60_000,
                });
                expect(built.status, built.stderr).toBe(0);
                const run = spawnSync(output, [], { encoding: 'utf8' });
                expect(run.status).not.toBe(0);
                expect(run.stdout).toBe('before\n');
                expect(run.stderr).toContain(
                    `laminar trap [${diagnostic.code}]: ${diagnostic.message}`,
                );
                expect(run.stderr).toContain('sample.lm:12-19');
                expect(run.stderr).toContain('panic');
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        },
        90_000,
    );
});
