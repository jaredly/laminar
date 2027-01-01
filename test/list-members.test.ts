import { describe, expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from './backend/checked-source.ts';
import { backendAvailable, expectRun } from './backend/backends.ts';
import { cTestTarget } from './backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { builtinInfoByName, builtinInfoByTarget } from '../src/frontend/builtin-docs.ts';
import { analyzeDocument } from '../src/language-service/analyze.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import { builtinAt, completionAt, signatureAt } from '../src/language-service/queries.ts';
import { semanticTokens } from '../src/language-service/semantic-tokens.ts';
import { MemoryModuleHost } from '../src/module-graph.ts';
import { analyzeProgram } from './module-check.ts';

const source = { id: '/workspace/main.lm', path: '/workspace/main.lm' };
const standalone = (text: string) =>
    analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 1, text),
        source,
        configurationRevision: 1,
    });

const mainProgram = `{
    let xs = [1, 2, 3, 4]
    let base = 10
    let mut mapped = List.map(xs, fn (n) { n * base })
    let mut kept = List.filterMap(xs, fn (n) {
        if n == 2 { Some(n) } else { if n == 4 { Some(n * 10) } else { None } }
    })
    let mut emptyMap = List.map([], fn (n: Int) { n + 1 })
    let mut emptyFilter = List.filterMap([], fn (n: Int) { Some(n) })
    let mut okMapped = List.tryMap(xs, fn (n) {
        if n == 3 { Result.Err(0 - n) } else { Result.Ok(n * base) }
    })
    (
        mapped,
        kept,
        emptyMap,
        emptyFilter,
        List.all(xs, fn (n) { n > 0 }),
        List.all(xs, fn (n) { n < 3 }),
        List.all([], fn (n: Int) { false }),
        match okMapped {
            Result.Ok(vs) -> vs
            Result.Err(e) -> [e]
        },
        xs
    )
}`;

const mainExpected = [[10, 20, 30, 40], [2, 40], [], [], true, false, true, [-3], [1, 2, 3, 4]];

const orderProgram = `{
    let mut mapped = List.map([3, 1, 2], fn (n) { n * 10 })
    let mut filtered = List.filterMap([3, 0, 1], fn (n) {
        if n == 0 { None } else { Some(n) }
    })
    let mut tried = List.tryMap([3, 1, 2], fn (n) { Result.Ok(n * 10) })
    (
        mapped,
        filtered,
        match tried {
            Result.Ok(vs) -> vs
            Result.Err(_) -> []
        }
    )
}`;
const orderExpected = [
    [30, 10, 20],
    [3, 1],
    [30, 10, 20],
];

const earlyExitProgram = `{
    let allResult = try {
        List.all([0, 1], fn (n) {
            if n == 1 { throw Boom } else { false }
        })
    } catch {
        Boom -> true
        _ -> true
    }
    let mut tryResult = try {
        List.tryMap([1, 2, 3], fn (n) {
            if n == 2 { Result.Err(20) } else {
                if n == 3 { throw Boom } else { Result.Ok(n) }
            }
        })
    } catch {
        Boom -> Result.Err(99)
        _ -> Result.Err(99)
    }
    let firstError = match tryResult {
        Result.Ok(_) -> 0
        Result.Err(e) -> e
    }
    let mut afterFirst = List.tryMap([1, 2, 3], fn (n) {
        if n == 2 { Result.Err(20) } else {
            if n == 3 { Result.Err(30) } else { Result.Ok(n) }
        }
    })
    let secondError = match afterFirst {
        Result.Ok(_) -> 0
        Result.Err(e) -> e
    }
    (allResult, firstError, secondError)
}`;
const earlyExitExpected = [false, 20, 20];

const longProgram = `fn range(n: Int, acc: List(Int)) {
    if n == 0 { acc } else { range(n - 1, [n, ...acc]) }
}
fn sum(xs: List(Int), acc: Int) {
    match xs {
        [] -> acc
        [x, ...rest] -> sum(rest, acc + x)
    }
}
{
    let xs = range(2000, [])
    let mapped = List.map(xs, fn (n) { n + 1 })
    let mut filtered = List.filterMap(mapped, fn (n) {
        if n - 1 == 1 || n - 1 == 2000 { Some(n) } else { None }
    })
    let mut tried = List.tryMap(mapped, fn (n) { Result.Ok(n) })
    let total = match tried {
        Result.Ok(vs) -> sum(vs, 0)
        Result.Err(_) -> 0
    }
    (filtered, total, List.all(xs, fn (n) { n > 0 }))
}`;
// 1 + ... + 2000, then each element is incremented by the map.
const longExpected = [[2, 2001], (2000 * 2001) / 2 + 2000, true];

const pureCallbackProgram = `{
    try {
        List.map([1], fn (n) { if n == 1 { throw Boom } else { n + 1 } })
    } catch {
        Boom -> [7]
        _ -> [8]
    }
}`;

const backends = (['reference', 'ts', 'wasm', 'native', 'go'] as const).filter(
    (name) => name === 'reference' || name === 'ts' || name === 'wasm' || backendAvailable(name),
);

describe('keyed walkers of Vector and List', () => {
    const keyed = ['walkKeyedShared', 'walkKeyedOwned', 'walkKeyed', 'walkKeyedMut'];
    it('ships each keyed walker of Vector and List with a tooltip that says it passes a key', () => {
        for (const owner of ['Vector', 'List'])
            for (const member of keyed) {
                const info = builtinInfoByName(`${owner}.${member}`);
                expect(info?.kind).toBe('function');
                expect(info?.description).toContain('key and element');
            }
        expect(builtinInfoByName('Range.walkKeyedShared')).toBeUndefined();
    });
    it('completes the keyed walkers after the owner, and not the plain ones as keyed', () => {
        const text = 'fn work() { Vector.walk }\n';
        const analysis = standalone(text);
        const unit = analysis.units[0]!;
        const names = completionAt(analysis, unit, text.indexOf('Vector.walk') + 'Vector.'.length)
            .map(({ name }) => name)
            .filter((name) => name.startsWith('walk'));
        for (const member of keyed) expect(names).toContain(member);
        expect(names).toContain('walkShared');
    });
});

describe('List members', () => {
    it('ships map, filterMap, all and tryMap with the same tooltips as native members', () => {
        for (const name of ['List.map', 'List.filterMap', 'List.all', 'List.tryMap']) {
            const info = builtinInfoByName(name);
            expect(info?.kind).toBe('function');
            expect(info?.signature).toContain('List(');
            expect(info?.description).toBeTruthy();
        }
        expect(builtinInfoByName('List.map')?.signature).toContain('![]');
        expect(builtinInfoByName('List.map')?.signature).not.toContain('!e');
        expect(builtinInfoByName('Result')).toMatchObject({
            kind: 'type',
            signature: 'type Result(a, e)',
        });
        expect(builtinInfoByName('Result')?.description).toContain('Err');
        const text = 'fn work() { List.map([1], fn (n) { n + 1 }) }\n';
        const analysis = standalone(text);
        const unit = analysis.units[0]!;
        expect(builtinAt(unit, text.indexOf('map') + 1)?.info).toMatchObject({
            name: 'List.map',
            kind: 'function',
        });
        const completion = completionAt(
            analysis,
            unit,
            text.indexOf('List.map') + 'List.'.length,
        ).find(({ name }) => name === 'map');
        expect(completion).toMatchObject({
            type: expect.stringContaining('List('),
            documentation: expect.stringContaining('pure callback'),
        });
        const offset = text.indexOf('List.map') + 'List.'.length + 1;
        const occurrence = analysis.occurrences.find(
            (one) => one.sourceId === unit.id && one.span.start <= offset && offset < one.span.end,
        );
        expect(occurrence && builtinInfoByTarget(occurrence.target)?.name).toBe('List.map');
        const callOffset = text.indexOf('fn (n)') + 4;
        expect(signatureAt(analysis, unit, callOffset)?.parameters).toHaveLength(2);
        expect(
            semanticTokens(analysis, unit).find(
                (token) =>
                    token.span.start === text.indexOf('map') &&
                    token.modifiers.includes('defaultLibrary'),
            ),
        ).toBeDefined();
    });

    it('resolves qualified calls, method calls, first-class references and imports without a loader', () => {
        const files = {
            '/app/Lists.lm': `type Lists = []
impl Lists {
    fn doubled(xs: List(Int)): List(Int) {
        let result = List.map(xs, fn (n) { n * 2 })
        result
    }
    fn positive(xs: List(Int)): List(Int) {
        let result = xs.filterMap(fn (n) {
            if n > 0 { Some(n) } else { None }
        })
        result
    }
    fn allPositive(xs: List(Int)): Bool { xs.all(fn (n) { n > 0 }) }
    fn labelled(xs: List(Int)): Result(List(String), String) {
        let result = xs.tryMap(fn (n) {
            if n > 0 { Result.Ok("\${n}") } else { Result.Err("bad") }
        })
        result
    }
}`,
        };
        const text = `import Lists
{
    let xs = [2, 0, 3]
    let first = List.map([1, 2], fn (n) { n + 1 })
    let apply = List.map
    let second = apply([3], fn (n) { n * 2 })
    let method = xs.filterMap(fn (n) { if n > 0 { Some(n) } else { None } })
    let wanted = Lists.doubled([1, 2])
    let kept = Lists.positive([1, 0, 2])
    let all = Lists.allPositive([1, 2])
    let failed = match Lists.labelled([1, 0]) {
        Result.Ok(_) -> "ok"
        Result.Err(e) -> e
    }
    let ok = match Lists.labelled([1, 2]) {
        Result.Ok(vs) -> vs
        Result.Err(_) -> []
    }
    (first, second, method, wanted, kept, all, failed, ok)
}`;
        const root = { id: '/app/main.lm', path: '/app/main.lm', text };
        const host = new MemoryModuleHost(files);
        const checked = analyzeProgram(root, { host });
        expect(checked.graph.order).toHaveLength(2);
        const program = checkSource(text, { host, source: root });
        expect(executeTypedProgram(program)).toEqual([
            [2, 3],
            [6],
            [2, 3],
            [2, 4],
            [1, 2],
            true,
            'bad',
            ['1', '2'],
        ]);
    });

    it('checks and executes the members on the reference evaluator', () => {
        expect(executeTypedProgram(checkSource(mainProgram))).toEqual(mainExpected);
        expect(executeTypedProgram(checkSource(orderProgram))).toEqual(orderExpected);
        expect(executeTypedProgram(checkSource(earlyExitProgram))).toEqual(earlyExitExpected);
        expect(executeTypedProgram(checkSource(longProgram))).toEqual(longExpected);
        expect(executeTypedProgram(checkSource(pureCallbackProgram))).toEqual([7]);
    });

    it('keeps list results independent and owned while leaving shared inputs usable', () => {
        const program = `{
    let xs = [1, 2, 3]
    let mut rows = List.map(xs, fn (n) { "\${n}!" })
    let mut kept = List.filterMap(xs, fn (n) {
        if n == 2 { Some("\${n}*") } else { None }
    })
    let mut tried = List.tryMap(xs, fn (n) { Result.Ok(n + 10) })
    (xs, rows, kept, match tried { Result.Ok(vs) -> vs
        Result.Err(_) -> [] })
}`;
        expect(executeTypedProgram(checkSource(program))).toEqual([
            [1, 2, 3],
            ['1!', '2!', '3!'],
            ['2*'],
            [11, 12, 13],
        ]);
    });

    it('keeps callbacks pure and propagates checked errors', () => {
        try {
            checkSource(`{
    inject log = fn (s: String) { () }
    List.map([1], fn (n) { #log("x")
        n })
}`);
            throw Error('accepted an effectful callback');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).diagnostics[0]?.message).toContain('dependencies');
        }
        expect(executeTypedProgram(checkSource(pureCallbackProgram))).toEqual([7]);
    });

    it('shares the prelude Result identity with Schema.decode', () => {
        const program = `type Item = {name: String}
impl Item { derive schema }
{
    let schema = Item.schema()
    let inputs = [
        Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("hello")}]),
        Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("world")}]),
    ]
    let mut decoded = List.tryMap(inputs, fn (input) { Schema.decode(schema, input) })
    match decoded {
        Result.Ok(items) -> match items {
            [first, second, ..._] -> "\${first.name}-\${second.name}"
            _ -> ""
        }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`;
        expect(executeTypedProgram(checkSource(program))).toBe('hello-world');
    });

    it('leaves programs that do not use List members unchanged and drops unused bundled code', () => {
        expect(checkSource('Bool.not(false)').units).toHaveLength(1);
        const sourceText = `fn main() {
    let mut ys = List.map([1, 2, 3], fn (n) { n * 2 })
    ys
}
main()`;
        const program = checkSource(sourceText);
        expect(program.units.length).toBeGreaterThan(1);
        const c = compileSource(sourceText, { target: cTestTarget('test') }).code;
        const go = compileSource(sourceText, { target: goTarget('test') }).code;
        for (const text of [c, go]) {
            expect(text).toContain('mapLoop');
            expect(text).not.toContain('filterMapLoop');
            expect(text).not.toContain('allLoop');
            expect(text).not.toContain('tryMapLoop');
        }
    });

    for (const backend of backends)
        it(`${backend} executes the List members`, async () => {
            await expectRun(backend, mainProgram, { expected: mainExpected });
            await expectRun(backend, orderProgram, { expected: orderExpected });
            await expectRun(backend, earlyExitProgram, { expected: earlyExitExpected });
            await expectRun(backend, longProgram, { expected: longExpected });
        }, 120_000);
});
