import { emitWasm } from '../src/backends/wasm/emit.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { wasmTarget } from '../src/backend/target.ts';
import { isHostService } from '../src/host-services.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { linearNatives } from '../src/linear-ir/lower-linear.ts';
import { compileLinear, compileTs } from '../src/compiler.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import {
    checkConventions,
    checkReads,
    requireImport,
    runtimeImports,
    type RuntimeImport,
} from '../src/runtime-imports.ts';
import { referenceRun } from './backend/reference-run.ts';
import { Solver, fn, plain, reads, con } from '../src/frontend/types.ts';

const compile = (source: string, target = wasm32Emscripten('test')) => {
    const p = typedProgram(checkedEntry(source));
    return compileConcreteProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]);
};

const directory = mkdtempSync(join(tmpdir(), 'laminar-import-probe-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** One call per registered import, so every backend claim is exercised. */
const probes: Record<string, string> = {
    '+': '1 + 2',
    '-': '1 - 2',
    '*': '1 * 2',
    '/': '1 / 2',
    '==': '1 == 2',
    '%': '5 % 3',
    not: 'not true',
    '!=': '1 != 2',
    '<': '1 < 2',
    '>': '1 > 2',
    '>=': '1 >= 2',
    '<=': '1 <= 2',
    '~-': '{let x = 1\n -x}',
    toFloat: 'Float.fromInt(1)',
    charCode: "Char.code('a')",
    charFromCode: 'Char.fromCode(97)',
    bitAnd: 'bitAnd(U8.fromInteger(3), U8.fromInteger(1))',
    bitOr: 'bitOr(U8.fromInteger(3), U8.fromInteger(1))',
    bitXor: 'bitXor(U8.fromInteger(3), U8.fromInteger(1))',
    bitNot: 'bitNot(U8.fromInteger(1))',
    bitShiftLeft: 'bitShiftLeft(U8.fromInteger(1), 1)',
    bitShiftRight: 'bitShiftRight(U8.fromInteger(1), 1)',
    bitRotateLeft: 'bitRotateLeft(U8.fromInteger(1), 1)',
    bitRotateRight: 'bitRotateRight(U8.fromInteger(1), 1)',
    toU8: 'U8.fromInteger(1)',
    toU32: 'U32.fromInteger(1)',
    toU64: 'U64.fromInteger(1)',
    toInt: 'Int.fromInteger(U8.fromInteger(1))',
    round: 'Float.round(1.5)',
    floor: 'Float.floor(1.5)',
    ceil: 'Float.ceil(1.5)',
    trunc: 'Float.trunc(1.5)',
    panic: '{if false then panic("never") else ()}',
    assert: 'assert(true)',
    assertEqual: 'assertEqual(1, 1)',
    heapsize: 'heapsize()',
    fst: '{let x = (1, 2)\n fst(~x) := true\n x}',
    dup: '{let x = 1\n dup(~x)}',
    array: 'Vector.array(2, 0)',
    swapElements: '{let v = [:1, 2:]\n Vector.swapElements(0, 1, ~v)}',
    slice: '{let v = [:1, 2:]\n let s = ~Vector.slice(0, 1, ~v)\n Vector.size(~s)}',
    readBytes: '{writeFile("probe.bin", [:0:])\n readBytes("probe.bin")}',
    writeBytes: '{let v = [:U8.fromInteger(0):]\n writeBytes("probe.bin", ~v)}',
    size: '{let v = [:1:]\n Vector.size(~v)}',
    '[]': '{let v = [:1:]\n dup(~v[0])}',
    '[::]': '[::]',
    '[:push:]': '[:1:]',
    charList: 'String.charList("ab")',
    getInput: 'getInput("> ")',
    print: 'print("x")',
    write: 'write("x")',
    writeFile: 'writeFile("probe.bin", [:0:])',
    // only dual mode rewrites spawn into a detached call
    spawn: '// laminar: dual\nspawn(fn () { () })',
    sleep: 'sleep(0)',
    chanNew: 'chanNew()',
    // a send and a receive need each other, and a task to be the other side
    chanSend:
        '// laminar: dual\n{let ch = chanNew()\n spawn(fn () {chanSend(ch, 1)})\n chanRecv(ch)}',
    chanRecv:
        '// laminar: dual\n{let ch = chanNew()\n spawn(fn () {chanSend(ch, 1)})\n chanRecv(ch)}',
    listen: 'listen(0)',
    accept: 'accept(0)',
    recv: 'recv(0)',
    send: 'send(0, "x")',
    closeHandle: 'closeHandle(0)',
    waitKey: 'waitKey(0)',
    random: 'random(2)',
};

it('derives source signatures from the registry, in registry order', () => {
    expect([...builtinTypes().keys()]).toEqual(runtimeImports.map((i) => i.name));
    expect(Object.keys(probes).sort()).toEqual(runtimeImports.map((i) => i.name).sort());
});

it('rejects conventions that disagree with the signature', () => {
    const lying: RuntimeImport = { ...runtimeImports[0]!, arguments: ['lens', 'owned'] };
    expect(() => checkConventions(lying, lying.signature(new Solver()))).toThrow(
        'conventions disagree',
    );
    expect(() =>
        checkConventions(
            { ...runtimeImports[0]!, result: 'lens' },
            fn([plain(con('Float')), plain(con('Float'))], plain(con('Float'))),
        ),
    ).toThrow('conventions disagree');
});

it('rejects a reads parameter whose generic type a native could keep', () => {
    const keeps = (s: Solver) => {
        const a = s.fresh();
        return fn([reads(a)], plain(con('Vector', a)));
    };
    const entry: RuntimeImport = {
        ...runtimeImports.find((i) => i.name === '==')!,
        signature: keeps,
    };
    expect(() => checkReads(entry, keeps(new Solver()))).toThrow('may keep');
    const owned = (s: Solver) => {
        const a = s.fresh();
        return fn([plain(a)], plain(con('Vector', a)));
    };
    expect(() => checkReads(entry, owned(new Solver()))).not.toThrow();
    runtimeImports.forEach((i) => checkReads(i, i.signature(new Solver())));
});

for (const entry of runtimeImports)
    for (const style of isHostService(entry.name) ? ['direct', 'first-class'] : ['direct'])
        it(`implements ${entry.name} ${style} on every claimed backend`, () => {
            const probe = probes[entry.name]!;
            const dual = probe.startsWith('// laminar: dual');
            const source =
                style === 'direct'
                    ? probe
                    : `${dual ? '// laminar: dual\n' : ''}{let ${dual ? 'mut ' : ''}invoke = ${entry.name}\n${probe.replace('// laminar: dual\n', '').replaceAll(new RegExp(`\\b${entry.name}\\b`, 'g'), 'invoke')}}`;
            if (entry.backends.includes('wasm'))
                expect(runWasm(emitWasm(compile(source, wasmTarget()))).results[0]).toMatchObject({
                    name: returned(null).name,
                });
            if (entry.backends.includes('reference'))
                expect(
                    referenceRun(
                        typedProgram(
                            checkedEntry(
                                source.replaceAll(
                                    '"probe.bin"',
                                    JSON.stringify(join(directory, 'probe.bin')),
                                ),
                            ),
                        ),
                        'line\n',
                    ).result,
                ).toMatchObject({ name: returned(null).name });
            if (
                isHostService(entry.name) &&
                (linearNatives as readonly string[]).includes(entry.name)
            )
                expect(() => compileLinear(checkedEntry(source))).not.toThrow();
            if (entry.backends.includes('ts'))
                expect(() => compileTs(typedProgram(checkedEntry(source)))).not.toThrow();
            if (entry.backends.includes('c')) expect(() => emitC(compile(source))).not.toThrow();
            if (entry.backends.includes('go'))
                expect(() => emitGo(compile(source, goTarget('test')))).not.toThrow();
        });

it('diagnoses unknown imports and missing capabilities', () => {
    expect(() => requireImport('native/launch', 'c')).toThrow(
        'No runtime import registered for launch',
    );
    const browser = wasm32Emscripten('test', 'emscripten-browser');
    expect(() => emitC(compile('getInput("> ")', browser))).toThrow(
        'Runtime import getInput needs stdin, which the emscripten-browser runtime does not provide',
    );
    expect(() => emitC(compile('print("x")', browser))).not.toThrow();
});

it('marks result lines only for programs that use host I/O', () => {
    expect(emitC(compile('print("x")'))).toContain("putchar('\\x1e');");
    expect(emitC(compile('"x"'))).not.toContain("putchar('\\x1e');");
    expect(emitGo(compile('print("x")', goTarget('test')))).toContain('fmt.Print("\\x1e")');
    const go = emitGo(compile('getInput("> ")', goTarget('test')));
    expect(go).toContain('"bufio"');
    expect(emitGo(compile('"x"', goTarget('test')))).not.toContain('bufio');
});

it('captures reference host output and input', () => {
    expect<unknown>(
        referenceRun(typedProgram(checkedEntry('{print("a")\n getInput("? ")}')), 'b\n'),
    ).toEqual({
        result: returned('b'),
        output: 'a\n? ',
    });
});
