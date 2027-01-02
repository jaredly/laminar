import { emitWasm } from '../src/backends/wasm/emit.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { wasmTarget } from '../src/backend/target.ts';
import { isHostService } from '../src/host-services.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { linearNatives } from '../src/linear-ir/lower-linear.ts';
import { checkSource, compileLinear, compileTs } from './backend/checked-source.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import {
    checkConventions,
    checkReads,
    requireImport,
    runtimeImports,
    usesHost,
    type RuntimeImport,
} from '../src/runtime-imports.ts';
import { runsAsync, type BackendName } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';
import { runTestHost } from './platforms/test-host.ts';
import { Solver, fn, plain, reads, con } from '../src/frontend/types.ts';

/** Only the full compiler includes the bundled libraries, which some probes go through. */
const typed = (source: string) =>
    /Int\.parse|String\.compare/.test(source) ? checkSource(source) : typedProgram(source);

const compile = (source: string, target = cTestTarget('test')) => {
    const p = typed(checkedEntry(source));
    return compileConcreteProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]);
};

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
    // only the bundled number library names these
    intMin: 'Int.parse("-1")',
    intMax: 'Int.parse("1")',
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
    sqrt: 'Float.sqrt(2.0)',
    floatToBits: 'Float.toBits(1.0)',
    floatFromBits: 'Float.fromBits(Float.toBits(1.0))',
    u64MulHigh: 'U64.mulHigh(U64.fromInteger(2), U64.fromInteger(3))',
    sin: 'Float.sin(1.0)',
    cos: 'Float.cos(1.0)',
    panic: '{if false { panic("never") } else { () }}',
    assert: 'assert(true)',
    assertEqual: 'assertEqual(1, 1)',
    heapsize: 'heapsize()',
    fst: '{let mut x = (1, 2)\n fst(~x) := true\n x}',
    dup: '{let x = 1\n dup(~x)}',
    array: 'Vector.array(2, 0)',
    swapElements: '{let mut v = [:1, 2:]\n Vector.swapElements(~v, 0, 1)}',
    slice: '{let mut v = [:1, 2:]\n let s = ~Vector.slice(~v, 0, 1)\n Vector.size(~s)}',
    vectorPush: '{let mut v = [:1, 2:]\n v.push(3)\n v}',
    vectorTakeLast: '{let mut v = [:1, 2:]\n vectorTakeLast(~v)}',
    vectorMove: '{let mut v = [:1, 2:]\n vectorMove(~v, 0, 1)\n v}',
    size: '{let mut v = [:1:]\n Vector.size(~v)}',
    '[]': '{let mut v = [:1:]\n dup(~v[0])}',
    '[::]': '[::]',
    '[:push:]': '[:1:]',
    // no source names these: a loop that takes elements out of a vector uses them
    '[:reverse:]': 'for mut x in [:1, 2:] { () }',
    '[:pop:]': 'for mut x in [:1, 2:] { () }',
    mapNew: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n m }',
    mapSize: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.size(~m) }',
    mapContains:
        'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.contains(~m, 1) }',
    mapGet: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.get(~m, 1) }',
    mapInsert: '{ let mut m = Map.empty()\n Map.insert(~m, 1, 2) }',
    mapRemove:
        'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let mut m = fresh()\n Map.remove(~m, 1) }',
    mapClear: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let mut m = fresh()\n Map.clear(~m) }',
    mapKeys: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.keys(~m) }',
    mapValues: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.values(~m) }',
    mapEntries: 'fn fresh(): Map(Int, Int) { Map.empty() }\n{ let m = fresh()\n Map.entries(~m) }',
    setNew: 'fn fresh(): Set(Int) { Set.empty() }\n{ let s = fresh()\n s }',
    setSize: 'fn fresh(): Set(Int) { Set.empty() }\n{ let s = fresh()\n Set.size(~s) }',
    setContains: 'fn fresh(): Set(Int) { Set.empty() }\n{ let s = fresh()\n Set.contains(~s, 1) }',
    setInsert: '{ let mut s = Set.empty()\n Set.insert(~s, 1) }',
    setRemove: '{ let mut s = Set.empty()\n Set.remove(~s, 1) }',
    setClear: 'fn fresh(): Set(Int) { Set.empty() }\n{ let mut s = fresh()\n Set.clear(~s) }',
    setToList: 'fn fresh(): Set(Int) { Set.empty() }\n{ let s = fresh()\n Set.toList(~s) }',
    charList: 'String.charList("ab")',
    stringCharCount: 'String.charCount("é😀")',
    stringByteCount: 'String.byteCount("é😀")',
    stringSplit: 'String.split("a,b", ",")',
    stringJoin: 'String.join(["a", "b"], ",")',
    stringStripPrefix: 'String.stripPrefix("abc", "a")',
    stringToUtf8: 'String.toUtf8("é")',
    stringFromUtf8: '{ let mut b = String.toUtf8("é")\n String.fromUtf8(~b) }',
    stringBuilderNew: 'StringBuilder.empty()',
    stringBuilderAppend: '{ let mut b = StringBuilder.empty()\n StringBuilder.append(~b, 1) }',
    stringBuilderTake: '{ let mut b = StringBuilder.empty()\n StringBuilder.take(~b) }',
    stringBuilderByteCount: '{ let b = StringBuilder.empty()\n StringBuilder.byteCount(~b) }',
    // only the bundled ordering library names it
    stringCompare: 'String.compare("a", "b")',
    getInput: 'getInput("")',
    print: 'print("x")',
    write: 'write("x")',
    sleep: 'sleep(0)',
    chanNew: 'chanNew()',
    // a send and a receive need each other, and a task to be the other side
    chanSend: '{let ch = chanNew()\n Task.detach(~async chanSend(ch, 1))\n chanRecv(ch)}',
    // no source names it: it is what a send of something linear becomes
    chanSendLinear:
        'type linear Job = Int\n{let ch = chanNew()\n Task.detach(~async chanSend(ch, Job.(1)))\n let mut job = chanRecv(ch)\n match job { mut Job.(n) -> n }}',
    chanRecv: '{let ch = chanNew()\n Task.detach(~async chanSend(ch, 1))\n chanRecv(ch)}',
    // only the compiler's `Task` library names these
    taskStart: 'Task.detach(~async (fn () { () })())',
    taskWait: 'Task.race(~[async (fn () { () })(), async (fn () { () })()])',
    taskWaitAll: 'Task.all(~[async (fn () { () })(), async (fn () { () })()])',
    taskEnd: 'Task.cancel(~async (fn () { () })())',
    taskDetach: 'Task.detach(~async (fn () { () })())',
};
/** Library natives are probed by their runtime names in a minimal environment. */
const libraryProbes = new Set(['vectorTakeLast', 'vectorMove']);
const runtimeEnvironment = () => new Map(builtinTypes());

/** A target that does not run `async` still compiles the channel operations. */
const withoutTasks: Record<string, string> = {
    chanSend: '{let ch = chanNew()\n if false { chanSend(ch, 1) } else { () }}',
    chanSendLinear:
        'type linear Job = Int\nfn send(ch) { chanSend(ch, Job.(1)) }\n{let ch = chanNew()\n if false { send(ch) } else { () }}',
    chanRecv: '{let ch = chanNew()\n if false { chanRecv(ch) + 1 } else { 0 }}',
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

for (const entry of runtimeImports) {
    // Host services are only reachable through a selected platform that declares them; the
    // test-only legacy selection supplies the former bare names for these probes.
    for (const style of isHostService(entry.name) ? ['direct', 'first-class'] : ['direct'])
        it(`implements ${entry.name} ${style} on every claimed backend`, () => {
            const written = (probe: string) =>
                style === 'direct'
                    ? probe
                    : `{let mut invoke = ${entry.name}\n${probe.replaceAll(new RegExp(`\\b${entry.name}\\b`, 'g'), 'invoke')}}`;
            const source = written(probes[entry.name]!);
            const compiled = (backend: BackendName) =>
                runsAsync(backend)
                    ? source
                    : written(withoutTasks[entry.name] ?? probes[entry.name]!);
            const program = (text: string) =>
                libraryProbes.has(entry.name)
                    ? typedProgram(checkedEntry(text), { environment: runtimeEnvironment() })
                    : typed(checkedEntry(text));
            const concrete = (text: string, target = cTestTarget('test')) => {
                const p = program(text);
                return compileConcreteProgram(p, target, [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]);
            };
            // A probe through a library shows nothing unless the library's code reaches the native.
            if (entry.name === 'stringCompare')
                expect(JSON.stringify(concrete(source).code)).toContain('native/stringCompare');
            if (entry.backends.includes('wasm')) {
                const p = program(source);
                const wasm = compileConcreteProgram(
                    p,
                    wasmTarget({ stdin: entry.capability === 'stdin' }),
                    [{ unit: p.units.at(-1)!.id, arguments: [] }],
                );
                expect(runWasm(emitWasm(wasm)).results[0]).toMatchObject({
                    name: returned(null).name,
                });
            }
            if (entry.backends.includes('reference'))
                expect(referenceRun(program(source), 'line\n').result).toMatchObject({
                    name: returned(null).name,
                });
            if (
                isHostService(entry.name) &&
                (linearNatives as readonly string[]).includes(entry.name)
            )
                expect(() => compileLinear(checkedEntry(source))).not.toThrow();
            if (entry.backends.includes('ts'))
                expect(() => compileTs(program(compiled('ts')))).not.toThrow();
            if (entry.backends.includes('c')) expect(() => emitC(concrete(source))).not.toThrow();
            if (entry.backends.includes('go'))
                expect(() => emitGo(concrete(compiled('go'), goTarget('test')))).not.toThrow();
        });
}

it('diagnoses unknown imports and missing capabilities', () => {
    expect(() => requireImport('native/launch', 'c')).toThrow(
        'No runtime import registered for launch',
    );
    const browser = cTestTarget('test');
    expect(() => emitC(compile('heapsize()', browser))).not.toThrow();
});

it('marks result lines only for programs that use host I/O', () => {
    expect(usesHost(['native/print'])).toBe(true);
    expect(usesHost(['native/heapsize'])).toBe(false);
    expect(emitC(compile('"x"'))).not.toContain("putchar('\\x1e');");
    expect(emitGo(compile('sleep(0)', goTarget('test')))).toContain('fmt.Print("\\x1e")');
    expect(emitGo(compile('"x"', goTarget('test')))).not.toContain('bufio');
});

it('captures reference host output and input through the test platform', () => {
    expect(
        runTestHost('{Console.print("a")\n Console.getInput("? ")}', { stdin: 'b\n' }),
    ).toMatchObject({
        result: returned('b'),
        output: 'a\n? ',
    });
});

it('runs the test platform Random.below with a deterministic xorshift32 seed', () => {
    expect(
        runTestHost('(Random.below(10), Random.below(10), Random.below(10))', { seed: 7 }).result,
    ).toEqual(returned([3, 5, 7]));
    expect(
        runTestHost('try { Random.below(0) } catch { InvalidRandomBound(n) -> n }', { seed: 7 })
            .result,
    ).toEqual(returned(0));
});

it('direct Wasm line input is opt-in and writes prompts before reading', () => {
    const source = 'getInput("? ")';
    expect(() => emitWasm(compile(source, wasmTarget()))).toThrow(/has no wasm implementation/);
    expect(() => wasmTarget({ runtime: 'wasm-browser', stdin: true })).toThrow(
        /Unsupported direct Wasm feature/,
    );
    const bytes = emitWasm(compile(source, wasmTarget({ stdin: true })));
    let output = '';
    const result = runWasm(bytes, {
        stdout: (fragment) => {
            output += fragment;
        },
        stdin: () => {
            expect(output).toBe('? ');
            return 'café';
        },
    });
    expect(result.results).toEqual([returned('café')]);
});
