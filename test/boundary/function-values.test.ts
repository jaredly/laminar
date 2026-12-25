// Phases 1 and 2 of docs/done/ts-boundary-functions-plan.md: function types on the reference
// interface (ABI 3). Validation and fingerprints only: generated declarations are covered in
// test/boundary/function-bindings.test.ts and running programs are phase 3.
//
//   1. positions      every accepted place, kind, ownership and direction, and its wire shape
//   2. recursion      cycles through a function field, and types only a function parameter reaches
//   3. rejections     each with its own code and path
//   4. hidden effects a hosted operation declares the effects of the functions it receives
//   5. tasks          the validator's test is the TypeScript backend's
//   6. fingerprints   every part of a function type is ABI, and nothing else moves
//   7. other ABIs     function types cross only on ABI 3, and no other profile is affected by it
import { describe, expect, it } from 'bun:test';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { planReferenceBoundary, planTsBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { usesTasks } from '@/src/execution-behavior.ts';
import {
    validateBoundary,
    type BoundaryDiagnostic,
    type BoundaryProfile,
    type ValidatedBoundary,
    type WireFunctionShape,
    type WireShape,
    type WireTypeId,
} from '@/src/boundary/index.ts';
import { wireLabeler } from '@/src/boundary/fingerprint.ts';
import { uninhabitedNodes } from '@/src/boundary/wire-graph.ts';
import { wasmTarget, tsTarget, type TargetConfig } from '@/src/backend/target.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { boundaryEffectAliases, cNativeTarget, goNativeTarget } from './helpers.ts';

const STDOUT = boundaryEffectAliases.get('Stdout')!;
const SLEEP = boundaryEffectAliases.get('Sleep')!;

type Options = {
    /** Declarations inside `impl Probe`. */
    types?: string;
    /** `name :: signature` of hosted operations, with a body. */
    hosted?: Readonly<Record<string, string>>;
    /** Exported wrappers, outside `Probe`. */
    exports?: Readonly<Record<string, string>>;
    abi?: number;
    profile?: BoundaryProfile;
    suspendingEffects?: readonly string[];
};

const targets: Partial<Record<BoundaryProfile, TargetConfig>> = {
    'c-native': cNativeTarget,
    'go-native': goNativeTarget,
    'wasm-direct-node': wasmTarget(),
    'ts-browser': tsTarget('function-values', { features: ['browser'] }),
};

function validate(options: Options) {
    const hosted = Object.entries(options.hosted ?? {});
    const exported = Object.entries(options.exports ?? {});
    const profile = options.profile ?? 'ts-node';
    const abiVersion = options.abi ?? 3;
    const probe = `type Probe = {}
impl Probe {
${options.types ?? ''}
${hosted.map(([, source]) => source).join('\n')}
}
${exported.map(([, source]) => source).join('\n')}
`;
    const built = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': probe },
        operations: hosted.map(([name]) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: exported.map(([name]) => ({ name })),
        profile,
        target: targets[profile] ?? tsTarget('function-values'),
        abiVersion,
        ownerId: 'fixture',
        effectAliases: boundaryEffectAliases,
        ...(options.suspendingEffects ? { suspendingEffects: options.suspendingEffects } : {}),
    });
    return validateBoundary(built.program, {
        ...built.spec,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion,
                hosted: built.operations.map((operation, index) => ({
                    operation: operation.id,
                    symbol: profile === 'go-native' ? `Host${index}` : `host_${index}`,
                })),
                exports: built.exports.map((entry, index) => ({
                    definition: entry.definition,
                    symbol: profile === 'go-native' ? `App${index}` : `app_${index}`,
                })),
            },
        },
    });
}

const accepted = (options: Options): ValidatedBoundary => {
    const result = validate(options);
    if (!result.ok)
        throw Error(result.diagnostics.map((entry) => `${entry.code} ${entry.message}`).join('\n'));
    return result.value;
};

/** `code @ path` of every problem, in order. */
const problems = (options: Options): string[] => {
    const result = validate(options);
    return result.ok ? [] : result.diagnostics.map(problem);
};
const problem = (entry: BoundaryDiagnostic): string =>
    `${entry.code} @ ${entry.path?.join(' / ') ?? ''}`;

/** An exported wrapper `f` with this signature and body. */
const wrapper = (signature: string, body: string): Options => ({
    exports: { f: `f :: ${signature}\nfn f${body}` },
});
/** A hosted operation `f` with this signature and stub body. */
const operation = (signature: string, body: string): Options => ({
    hosted: { f: `f :: ${signature}\nfn f${body}` },
});

const shapeOf = (boundary: ValidatedBoundary, id: WireTypeId): WireShape =>
    boundary.wireTypes.nodes.get(id)!.shape;
const fnOf = (boundary: ValidatedBoundary, id: WireTypeId): WireFunctionShape => {
    const shape = shapeOf(boundary, id);
    if (shape.tag !== 'fn') throw Error(`${shape.tag} is not a function`);
    return shape;
};
const functions = (boundary: ValidatedBoundary): WireFunctionShape[] =>
    [...boundary.wireTypes.nodes.values()].flatMap((node) =>
        node.shape.tag === 'fn' ? [node.shape] : [],
    );

const VIEW = `    type View(s) = [Text(String), Column(List(View(s))), Button(String, (mut ~s) ={![]}> ())]
    type Model = {n: Int}`;
const viewWrapper = (name = 'f') => ({
    [name]: `${name} :: (Probe.Model) => Probe.View(Probe.Model)\nfn ${name}(m) { Text("x") }`,
});

// ---------------------------------------------------------------------------------------------
// 1. Accepted positions
// ---------------------------------------------------------------------------------------------

describe('function types cross the reference interface', () => {
    it('describes kind, effects, ownership and types of a parameter', () => {
        const boundary = accepted(
            wrapper('((mut Int, String) ={!Stdout}> mut Bool) => Int', '(g) { 1 }'),
        );
        const root = boundary.roots[0]!;
        expect(fnOf(boundary, root.wire.parameters[0]!)).toEqual({
            tag: 'fn',
            kind: 'reusable',
            effects: [STDOUT],
            parameters: [
                { ownership: 'owned', type: 'int' },
                { ownership: 'shared', type: 'string' },
            ],
            result: { ownership: 'owned', type: 'bool' },
        });
        expect(root.ownership.parameters).toEqual(['shared']);
    });

    it('accepts parameters and results of wrappers and of hosted operations', () => {
        const signature = '((Int) ={![]}> Int) => (Int) ={![]}> Int';
        for (const entry of [
            wrapper(signature, '(g) { g }'),
            operation(signature, '(g) { g }'),
        ] as Options[]) {
            const boundary = accepted(entry);
            const wire = (boundary.roots[0] ?? boundary.operations[0])!.wire;
            // One type, one node, whichever way it crosses.
            expect(wire.parameters[0]).toBe(wire.result);
            expect(fnOf(boundary, wire.result).kind).toBe('reusable');
        }
    });

    it('accepts a function inside every kind of data', () => {
        const F = '(Int) ={![]}> Int';
        const positions: [string, string][] = [
            ['a record field', `{run: ${F}}`],
            ['a structural union payload', `[Run(${F}), Idle]`],
            ['a list', `List(${F})`],
            ['a vector', `Vector(${F})`],
            ['a tuple', `(Int, ${F})`],
            ['an option', `Option(${F})`],
            ['a nominal record', 'Probe.Handler'],
            ['a nominal sum', 'Probe.Action'],
            ['a type argument', `Probe.Box(${F})`],
        ];
        for (const [name, type] of positions) {
            const boundary = accepted({
                types: `    type Handler = {run: ${F}}
    type Action = [Run(${F}), Idle]
    type Box(a) = {held: a}`,
                ...wrapper(`(${type}) => ${type}`, '(x) { x }'),
            });
            expect([name, functions(boundary).length]).toEqual([name, 1]);
        }
    });

    it('accepts a `once` function and records its kind', () => {
        const boundary = accepted(
            wrapper('(mut once (Int) ={![]}> Int) => mut once (Int) ={![]}> Int', '(mut g) { g }'),
        );
        const root = boundary.roots[0]!;
        expect(fnOf(boundary, root.wire.parameters[0]!).kind).toBe('once');
        expect(root.ownership).toEqual({ parameters: ['owned'], result: 'owned' });
    });

    it('accepts functions that take and return functions', () => {
        const boundary = accepted(
            wrapper('(((Int) ={![]}> Int) ={![]}> (String) ={![]}> ()) => Int', '(g) { 1 }'),
        );
        const outer = fnOf(boundary, boundary.roots[0]!.wire.parameters[0]!);
        expect(fnOf(boundary, outer.parameters[0]!.type).result.type).toBe('int');
        expect(fnOf(boundary, outer.result.type).parameters[0]!.type).toBe('string');
    });

    it('treats `mut ~T` inside a function as a call-scoped borrow', () => {
        const boundary = accepted({
            types: '    type Model = {n: Int}',
            ...wrapper('((mut ~Probe.Model) ={![]}> ()) => Int', '(g) { 1 }'),
        });
        const [parameter] = fnOf(boundary, boundary.roots[0]!.wire.parameters[0]!).parameters;
        expect(parameter!.ownership).toBe('borrowed');
        expect(shapeOf(boundary, parameter!.type).tag).toBe('record');
    });

    it('lets an entry call the function it is given when its effects are stated', () => {
        const quiet = accepted(wrapper('((Int) ={![]}> Int) => Int', '(g) { g(1) }'));
        expect(quiet.roots[0]!.effects).toMatchObject({ names: [], includes: [] });
        const loud = accepted(wrapper('((Int) ={!Stdout}> Int) => Int', '(g) { g(1) }'));
        expect(loud.roots[0]!.effects).toMatchObject({ names: [STDOUT], includes: [] });
        // And hands its effects on to a function that calls it.
        const wrapped = accepted(
            wrapper('((Int) ={!Stdout}> Int) => (Int) ={}> Int', '(g) { fn (n) { g(n) } }'),
        );
        expect(fnOf(wrapped, wrapped.roots[0]!.wire.result).effects).toEqual([STDOUT]);
    });

    it('takes the inferred effects of a returned function, which are all it has', () => {
        const boundary = accepted(wrapper('(Int) => (Int) ={}> Int', '(n) { fn (m) { m + n } }'));
        expect(fnOf(boundary, boundary.roots[0]!.wire.result).effects).toEqual([]);
    });

    it('is the same on ts-browser', () => {
        const entry = wrapper('((Int) ={![]}> Int) => Int', '(g) { 1 }');
        expect(functions(accepted({ ...entry, profile: 'ts-browser' }))).toEqual(
            functions(accepted(entry)),
        );
    });

    it('still carries an opaque value without looking inside it', () => {
        const boundary = accepted({
            types: '    type opaque Hidden = {run: (Int) ={!Stdout}> Int}',
            ...operation('(Hidden) => Hidden', '(h) { h }'),
        });
        expect([...boundary.wireTypes.nodes.values()].map((node) => node.shape.tag)).toEqual([
            'opaque',
        ]);
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Recursion
// ---------------------------------------------------------------------------------------------

describe('recursive types around a function', () => {
    it('describes View(s), whose state is reached only through the handler', () => {
        const boundary = accepted({
            types: VIEW,
            exports: { f: 'f :: () => Probe.View(Probe.Model)\nfn f() { Text("x") }' },
        });
        const view = boundary.roots[0]!.wire.result;
        const [handler] = functions(boundary);
        const model = handler!.parameters[0]!;
        expect(model.ownership).toBe('borrowed');
        expect(shapeOf(boundary, model.type)).toMatchObject({ tag: 'record' });
        expect(boundary.wireTypes.cyclic.has(view)).toBe(true);
        // The handler hangs off the cycle, and so does the state only it mentions.
        expect(boundary.wireTypes.cyclic.has(model.type)).toBe(false);
        const { order } = boundary.wireTypes;
        expect(order.indexOf(model.type)).toBeLessThan(order.indexOf(view));
    });

    it('accepts a cycle that only a function closes', () => {
        for (const [name, field] of [
            ['a parameter', '(Machine) ={![]}> Int'],
            ['a borrowed parameter', '(mut ~Machine) ={![]}> ()'],
            ['a result', '() ={![]}> Machine'],
        ] as const) {
            const boundary = accepted({
                types: `    type Machine = {step: ${field}}`,
                ...wrapper('(Probe.Machine) => Probe.Machine', '(m) { m }'),
            });
            const root = boundary.roots[0]!.wire.result;
            expect([name, boundary.wireTypes.cyclic.size]).toEqual([name, 2]);
            expect(boundary.wireTypes.cyclic.has(root)).toBe(true);
            // A function always has a value, so the record does too.
            expect(uninhabitedNodes(boundary.wireTypes.nodes).size).toBe(0);
        }
    });

    it('keeps instantiations over different function types apart', () => {
        // `typeKey` calls these arguments equal: it ignores kind, effects and ownership.
        const arguments_ = [
            '(Int) ={![]}> Int',
            '(Int) ={!Stdout}> Int',
            '(mut Int) ={![]}> Int',
            '(Int) ={![]}> mut Int',
        ];
        const boundary = accepted({
            types: '    type Tree(a) = [Leaf(a), Branch(List(Tree(a)))]',
            ...wrapper(
                `(${arguments_.map((type) => `Probe.Tree(${type})`).join(', ')}) => Int`,
                '(a, b, c, d) { 1 }',
            ),
        });
        expect(new Set(boundary.roots[0]!.wire.parameters).size).toBe(arguments_.length);
        expect(functions(boundary)).toHaveLength(arguments_.length);
        const label = wireLabeler(boundary.wireTypes);
        expect(new Set(boundary.roots[0]!.wire.parameters.map(label)).size).toBe(arguments_.length);
    });

    it('gives a recursive type one identity whichever signature reaches it first', () => {
        const boundary = accepted({
            types: VIEW,
            exports: {
                ...viewWrapper(),
                g: 'g :: ((Probe.View(Probe.Model)) ={![]}> ()) => Int\nfn g(h) { 1 }',
            },
        });
        const [f, g] = boundary.roots;
        expect(fnOf(boundary, g!.wire.parameters[0]!).parameters[0]!.type).toBe(f!.wire.result);
    });
});

// ---------------------------------------------------------------------------------------------
// 3. Rejections
// ---------------------------------------------------------------------------------------------

describe('functions that cannot cross say why, and where', () => {
    const cases: [string, Options, string[]][] = [
        [
            'a linear function',
            wrapper('(mut linear (Int) ={![]}> Int) => Int', '(mut g) { g(1) }'),
            ['boundary/function-linear @ parameter 0'],
        ],
        [
            'a linear function returned by a function in a field',
            wrapper('({make: () ={![]}> mut linear () ={![]}> ()}) => Int', '(r) { 1 }'),
            ['boundary/function-linear @ parameter 0 / field "make" / result'],
        ],
        [
            'a throwing function',
            wrapper('((Int) ={[Bad, Worse(Int)], ![]}> Int) => Int', '(g) { 1 }'),
            ['boundary/function-throws @ parameter 0'],
        ],
        [
            'a function that needs dependencies',
            wrapper('(List((Int) ={log: Int, ![]}> Int)) => Int', '(g) { 1 }'),
            ['boundary/unsupported-needs @ parameter 0 / element'],
        ],
        [
            'an open effect row on a parameter the entry never calls',
            wrapper('((Int) ={}> Int) => Int', '(g) { 1 }'),
            ['boundary/function-effects @ parameter 0'],
        ],
        [
            'an open effect row the entry passes on',
            wrapper('((Int) ={}> Int) ={}> Int', '(g) { g(1) }'),
            [
                'boundary/unresolved-parameter @ signature',
                'boundary/function-effects @ parameter 0',
            ],
        ],
        [
            'a named effect variable',
            wrapper('((Int) ={!e}> Int) ={!e}> Int', '(g) { g(1) }'),
            ['boundary/function-effects @ parameter 0'],
        ],
        [
            'an open effect row in a type argument',
            {
                types: '    type Box(a) = {held: a}',
                ...wrapper('(Probe.Box((Int) ={}> Int)) => Int', '(b) { 1 }'),
            },
            ['boundary/function-effects @ parameter 0 / field "held"'],
        ],
        [
            // A result may leave its effects to inference, but this argument is taken, not given.
            'an open effect row a nominal turns round',
            {
                types: `    type Sink(a) = [Sink2(Sink(a)), Take((a) ={![]}> ())]`,
                ...wrapper('() => Probe.Sink((Int) ={}> Int)', '() { Take(fn (g) ()) }'),
            },
            ['boundary/function-effects @ result / case "Take" / payload 0 / parameter 0'],
        ],
        [
            'an owned lens',
            wrapper('((own ~Int) ={![]}> ()) => Int', '(g) { 1 }'),
            ['boundary/lens @ parameter 0 / parameter 0'],
        ],
        [
            'a read-only lens',
            wrapper('((~Int) ={![]}> ()) => Int', '(g) { 1 }'),
            ['boundary/lens @ parameter 0 / parameter 0'],
        ],
        [
            'a lens result',
            wrapper('((mut ~Int) ={![]}> mut ~Int) => Int', '(g) { 1 }'),
            ['boundary/lens @ parameter 0 / result'],
        ],
        [
            'an unsupported type in a function',
            wrapper('((Int, Char) ={![]}> (Int, Char)) => Int', '(g) { 1 }'),
            [
                'boundary/unsupported-type @ parameter 0 / parameter 1',
                'boundary/unsupported-type @ parameter 0 / result / item 1',
            ],
        ],
        [
            'a suspending effect',
            {
                ...wrapper('((Int) ={!Sleep}> Int) => Int', '(g) { 1 }'),
                suspendingEffects: [SLEEP],
            },
            ['boundary/suspending @ parameter 0'],
        ],
    ];
    for (const [name, options, expected] of cases)
        it(name, () => expect(problems(options)).toEqual(expected));

    it('names the errors and the way to state effects', () => {
        const message = (options: Options) => {
            const result = validate(options);
            return result.ok
                ? ''
                : `${result.diagnostics[0]!.message} ${result.diagnostics[0]!.help}`;
        };
        expect(
            message(wrapper('((Int) ={[Bad, Worse(Int)], ![]}> Int) => Int', '(g) { 1 }')),
        ).toContain('can throw Bad, Worse');
        expect(message(wrapper('((Int) ={}> Int) => Int', '(g) { 1 }'))).toContain('={![]}>');
    });

    it('rejects type variables a function mentions', () => {
        expect(problems(wrapper('((a) ={![]}> Int) => Int', '(g) { 1 }'))).toEqual([
            'boundary/unresolved-parameter @ signature',
            'boundary/unresolved-parameter @ parameter 0 / parameter 0',
        ]);
        // Unannotated dependency and error rows are variables too.
        expect(problems(wrapper('((Int) => Int) => Int', '(g) { 1 }'))).toEqual([
            'boundary/unresolved-parameter @ signature',
            'boundary/unresolved-parameter @ parameter 0',
            'boundary/unresolved-parameter @ parameter 0',
            'boundary/function-effects @ parameter 0',
        ]);
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Hosted operations and the effects they receive
// ---------------------------------------------------------------------------------------------

describe('a hosted operation declares the effects of functions it receives', () => {
    const LOUD = '() ={!Stdout}> ()';
    const take = (type: string, effects: string, types = '') => ({
        types,
        ...operation(`(${type}) ={${effects}}> Int`, '(x) { 1 }'),
    });

    it('wherever they are', () => {
        const cases: [string, string, string?][] = [
            [LOUD, 'parameter 0'],
            [`{run: ${LOUD}}`, 'parameter 0 / field "run"'],
            [`[Idle, Run(Int, ${LOUD})]`, 'parameter 0 / case "Run" / payload 1'],
            [`List(${LOUD})`, 'parameter 0 / element'],
            [`Vector(${LOUD})`, 'parameter 0 / element'],
            [`(Int, ${LOUD})`, 'parameter 0 / item 1'],
            [`() ={![]}> ${LOUD}`, 'parameter 0 / result'],
            // The host gives the outer function a callback, and is handed the inner one there.
            [`((${LOUD}) ={![]}> ()) ={![]}> ()`, 'parameter 0 / parameter 0 / parameter 0'],
            [
                'Tree',
                'parameter 0 / case "Leaf" / payload 0',
                `    type Tree = [Branch(List(Tree)), Leaf(${LOUD})]`,
            ],
        ];
        for (const [type, path, types] of cases) {
            expect(problems(take(type, '![]', types))).toEqual([
                `boundary/hidden-effects @ ${path}`,
            ]);
            expect(problems(take(type, '!Stdout', types))).toEqual([]);
        }
    });

    it('names the missing effects as the source spells them', () => {
        const result = validate(take('() ={![Stdout, Sleep]}> ()', '!Stdout'));
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.diagnostics[0]!.message).toContain('Clock.Sleep');
            expect(result.diagnostics[0]!.message).not.toContain('Stdout');
        }
    });

    it('but not of a function it supplies, or of an opaque value', () => {
        expect(problems(operation(`() ={![]}> ${LOUD}`, '() { fn () { () } }'))).toEqual([]);
        expect(problems(take(`(${LOUD}) ={![]}> ()`, '![]'))).toEqual([]);
        expect(problems(take('Hidden', '![]', `    type opaque Hidden = {run: ${LOUD}}`))).toEqual(
            [],
        );
    });

    it('and an exported wrapper is not asked, since the program sees what it calls', () => {
        expect(problems(wrapper(`(${LOUD}) ={![]}> Int`, '(g) { 1 }'))).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------
// 5. Production declarations, and programs that use tasks
// ---------------------------------------------------------------------------------------------

/** A platform whose hosted operation takes and gives functions, and that offers tasks. */
function platform(main: string, host: string) {
    const unit = (path: string, text: string) => ({ id: path, path, text });
    const service = (name: string, effect: string) => ({
        service: name,
        version: 1,
        effects: [effect],
    });
    return preparePlatformProject({
        root: unit(
            '/app/main.lm',
            `app { pf: platform "../pf" }
import pf.Host
import pf.Task
import pf.Channel
import pf.Clock
fn unused() { ${main} }
fn runMain() { () }
runMain()`,
        ),
        contract: unit(
            '/pf/platform.lm',
            'platform "test:functions"\nrequires {}\nexposes [Host, Task, Channel, Clock]',
        ),
        config: unit(
            '/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'test:functions',
                modules: ['Host', 'Task', 'Channel', 'Clock'],
                entries: ['runMain'],
                adapters: {
                    'ts-node': {
                        abiVersion: 3,
                        runtimeServices: {
                            schemaVersion: 1,
                            operations: {
                                'Task.launch': service('task.spawn', 'Task.Fork'),
                                'Channel.make': service('channel.new', 'Channel.Transfer'),
                                'Channel.put': service('channel.send', 'Channel.Transfer'),
                                'Channel.take': service('channel.receive', 'Channel.Transfer'),
                                'Clock.pause': service('clock.sleep', 'Clock.Pause'),
                            },
                            slots: {},
                        },
                    },
                },
            }),
        ),
        host: new MemoryModuleHost({
            '/pf/Host.lm': `import Clock\ntype Host = {}\nimpl Host {\n effect Draw\n hosted use :: ${host}\n}`,
            '/pf/Task.lm': `type Task = {}
impl Task {
 effect Fork
 hosted launch :: (mut () ={!e}> mut ()) ={![Fork,e]}> mut ()
}`,
            '/pf/Channel.lm': `type Channel = {}
impl Channel {
 effect Transfer
 hosted make :: () ={!Transfer}> mut Chan(a)
 hosted put :: (Chan(a), mut a) ={!Transfer}> mut ()
 hosted take :: (Chan(a)) ={!Transfer}> mut a
}`,
            '/pf/Clock.lm':
                'type Clock = {}\nimpl Clock {\n effect Pause\n hosted pause :: (Int) ={!Pause}> mut ()\n}',
        }),
        profile: 'ts-node',
        target: tsTarget('function-values'),
        typeErrors: 'strict',
    });
}
const platformProblems = (main: string, host: string): string[] => {
    const { program, spec } = platform(main, host);
    const result = validateBoundary(program, spec);
    return result.ok ? [] : result.diagnostics.map(problem);
};

describe('hosted declarations without a body', () => {
    it('are held to the same rules', () => {
        expect(platformProblems('()', '(() ={!Draw}> ()) ={!Draw}> (Int) ={![]}> Int')).toEqual([]);
        expect(platformProblems('()', '(() ={!Draw}> ()) ={![]}> ()')).toEqual([
            'boundary/hidden-effects @ parameter 0',
        ]);
        expect(platformProblems('()', '(() ={}> ()) ={!Draw}> ()')).toEqual([
            'boundary/function-effects @ parameter 0',
        ]);
    });
});

describe('programs that use tasks or channels', () => {
    const FN = '(() ={![]}> ()) ={!Draw}> (Int) ={![]}> Int';
    const programs: [string, string, boolean][] = [
        ['nothing', '()', false],
        ['a spawned task', 'Task.launch(fn () { () })', true],
        ['spawn as a value', 'let start = Task.launch\n start(fn () { () })', true],
        ['a new channel', 'let c = Channel.make()\n Channel.put(c, 1)', true],
        ['a service inside a closure', 'let f = fn () { Clock.pause(1) }\n f()', true],
    ];
    for (const [name, main, tasks] of programs)
        it(`${name}: validation agrees with the TypeScript backend`, () => {
            // `unused` is never called: the backend compiles the whole program one way.
            const { program, exports } = platform(main, FN);
            expect(usesTasks(program)).toBe(tasks);
            for (const optimize of [false, true]) {
                const { code } = lowerTs(program, {
                    optimization: { optimize },
                    exports: exports.map((entry) => ({
                        name: 'runMain',
                        definition: entry.definition,
                    })),
                });
                expect(code.includes('suspending:true')).toBe(tasks);
            }
            expect(platformProblems(main, FN)).toEqual([]);
        });

    it('cross as before when no function does', () => {
        expect(platformProblems('Task.launch(fn () { () })', '(Int) ={!Draw}> Int')).toEqual([]);
    });

    it('reject a function whose effects include a suspending runtime service effect', () => {
        const { program, spec } = platform(
            'Task.launch(fn () { () })',
            '(() ={!Draw}> ()) ={!Draw}> (Int) ={!Clock.Pause}> Int',
        );
        const result = validateBoundary(program, spec);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.diagnostics.map(problem)).toEqual(['boundary/suspending @ result']);
        expect(result.diagnostics[0]!.message).toContain('Clock.Pause');
        expect(result.diagnostics[0]!.help.join(' ')).toContain('Clock.Pause');
    });
});

// ---------------------------------------------------------------------------------------------
// 6. Fingerprints
// ---------------------------------------------------------------------------------------------

describe('fingerprints of function types', () => {
    const print = (type: string, types = '') =>
        accepted({ types, ...wrapper(`(mut ${type}) => Int`, '(mut g) { 1 }') }).abiFingerprint;

    it('change with every part of the calling convention', () => {
        const types = '    type A = {n: Int}\n    type B = {n: Int}';
        const variants = [
            '(Probe.A) ={![]}> Int',
            '(Probe.B) ={![]}> Int',
            '(Probe.A) ={![]}> String',
            '(Probe.A, Int) ={![]}> Int',
            '(mut Probe.A) ={![]}> Int',
            '(mut ~Probe.A) ={![]}> Int',
            '(Probe.A) ={![]}> mut Int',
            'once (Probe.A) ={![]}> Int',
            '(Probe.A) ={!Stdout}> Int',
            '(Probe.A) ={!Sleep}> Int',
            '(Probe.A) ={![Stdout, Sleep]}> Int',
        ];
        const prints = variants.map((type) => print(type, types));
        expect(new Set(prints).size).toBe(variants.length);
        expect(variants.map((type) => print(type, types))).toEqual(prints);
        // An effect row is a set.
        expect(print('(Probe.A) ={![Sleep, Stdout]}> Int', types)).toBe(prints.at(-1)!);
    });

    it('change with a function inside a recursive type, and with the state it reaches', () => {
        const view = (handler: string, model = '{n: Int}') =>
            accepted({
                types: `    type View(s) = [Text(String), Column(List(View(s))), Button(String, ${handler})]
    type Model = ${model}`,
                exports: viewWrapper(),
            }).abiFingerprint;
        const prints = [
            view('(mut ~s) ={![]}> ()'),
            view('(mut s) ={![]}> ()'),
            view('(mut ~s) ={!Stdout}> ()'),
            view('(mut ~s, Int) ={![]}> ()'),
            view('(mut ~s) ={![]}> Int'),
            view('(mut ~s) ={![]}> ()', '{n: String}'),
        ];
        expect(new Set(prints).size).toBe(prints.length);
        expect(view('(mut ~s) ={![]}> ()')).toBe(prints[0]!);
    });

    it('do not depend on the order entries were validated in', () => {
        const exports = {
            ...viewWrapper(),
            g: 'g :: ((Probe.View(Probe.Model)) ={![]}> ()) => Int\nfn g(h) { 1 }',
        };
        const graph = (boundary: ValidatedBoundary) => {
            const label = wireLabeler(boundary.wireTypes);
            return [...boundary.wireTypes.nodes.keys()].map(label).sort();
        };
        const reversed = Object.fromEntries(Object.entries(exports).reverse());
        expect(graph(accepted({ types: VIEW, exports }))).toEqual(
            graph(accepted({ types: VIEW, exports: reversed })),
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 7. Every other ABI and profile
// ---------------------------------------------------------------------------------------------

describe('function types cross only on the reference interface', () => {
    const plain = wrapper('((Int) ={![]}> Int) => Int', '(g) { 1 }');

    it('is accepted by default on ABI 3', () => {
        expect(problems(plain)).toEqual([]);
    });

    it('is refused unchanged on ABI 1 and 2, C, Go and Wasm', () => {
        for (const profile of [
            'ts-node',
            'ts-browser',
            'c-native',
            'go-native',
            'wasm-direct-node',
        ] as const)
            for (const abi of profile === 'wasm-direct-node' ? [1] : [1, 2])
                expect(problems({ ...plain, profile, abi })).toEqual([
                    'boundary/function-field @ parameter 0',
                ]);
    });

    it('plans and prints a function on the reference interface, and keeps the copy planner out', () => {
        const boundary = accepted(plain);
        const plan = planReferenceBoundary(boundary);
        expect(plan.exports[0]!.signature.parameters[0]).toMatchObject({
            mode: 'shared',
            plan: { kind: 'fn', call: 'reusable' },
        });
        expect(() => planTsBoundary(boundary)).toThrow('planReferenceBoundary');
    });

    it('moves no fingerprint of an interface without functions', () => {
        const data: Options = {
            types: '    type Tree(a) = [Leaf(a), Branch(List(Tree(a)))]',
            ...wrapper('(Probe.Tree(Int), Vector(Int), (Int, String)) => Int', '(t, v, p) { 1 }'),
        };
        const boundary = accepted(data);
        expect([...boundary.wireTypes.nodes.values()].some((node) => node.shape.tag === 'fn')).toBe(
            false,
        );
        expect(accepted(data).abiFingerprint).toBe(boundary.abiFingerprint);
    });
});
