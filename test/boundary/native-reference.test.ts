// Phase 3 of docs/plans/c-go-abi3-plan.md: `c-native` and `go-native` accept the reference
// interface (ABI 3). Validation, conventions and fingerprints only.
//
//   1. shared rules   C and Go describe a signature exactly as TypeScript does, and refuse the same
//   2. own rules      what only a TypeScript entry, or only a copying Go entry, cannot do
//   3. conventions    one meaning of "by reference", with versions for each language
//   4. emission       a clear diagnostic for what is not generated
import { describe, expect, it } from 'bun:test';
import { emitGoBoundarySource } from '@/src/backends/go/boundary.ts';
import { planReferenceBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { tsTarget, type TargetConfig } from '@/src/backend/target.ts';
import { compileBoundary, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import {
    C_REFERENCE_VERSIONS,
    emitBoundary,
    GO_REFERENCE_VERSIONS,
    REFERENCE_CONVENTIONS,
    TS_REFERENCE_VERSIONS,
    validateBoundary,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { BackendDiagnostic } from '@/src/core/errors.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { boundaryEffectAliases, cNativeTarget, goNativeTarget } from './helpers.ts';

const targets = {
    'ts-node': tsTarget('native-reference'),
    'c-native': cNativeTarget,
    'go-native': goNativeTarget,
} satisfies Record<string, TargetConfig>;
type Profile = keyof typeof targets;
const NATIVE = ['c-native', 'go-native'] as const;

type Interface = {
    /** Declarations inside `impl Probe`, hosted operations among them. */
    probe?: string;
    hosted?: readonly string[];
    /** One exported wrapper `f`. */
    entry: string;
};

function validate({ probe = '', hosted = [], entry }: Interface, profile: Profile, abi = 3) {
    const built = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': 'import Probe\n()',
            '/Probe.lm': `type Probe = {}\nimpl Probe {\n${probe}\n}\n${entry}\n`,
        },
        operations: hosted.map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: [{ name: 'f' }],
        profile,
        target: targets[profile],
        abiVersion: abi,
        ownerId: 'fixture',
        effectAliases: boundaryEffectAliases,
    });
    return validateBoundary(built.program, {
        ...built.spec,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: abi,
                hosted: built.operations.map(({ id }, index) => ({
                    operation: id,
                    symbol: `Host${index}`,
                })),
                exports: built.exports.map(({ definition }) => ({ definition, symbol: 'App' })),
            },
        },
    });
}

function accepted(input: Interface, profile: Profile, abi = 3): ValidatedBoundary {
    const result = validate(input, profile, abi);
    if (!result.ok)
        throw Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'));
    return result.value;
}

const codes = (input: Interface, profile: Profile, abi = 3): string[] => {
    const result = validate(input, profile, abi);
    return result.ok ? [] : result.diagnostics.map((entry) => entry.code);
};

const entry = (signature: string, body = '(x) { 0 }'): Interface => ({
    entry: `f :: ${signature}\nfn f${body}`,
});

/** Every kind of value, every ownership and both directions. */
const RICH: Interface = {
    probe: `    type Id = {n: Int}
    type Msg = [Add(String), Done, Remove(Int)]
    type View(m) = [Text(String), Column(List(View(m))), Button(String, m), On((mut ~Model) ={![]}> ())]
    type opaque Token = String
    type Model = {items: Vector(Int), tags: List(String), note: Option(Id), pair: (Int, String), raw: Vector(U8), token: Token}
    alias Err = [Bad(Model)]
    step :: (mut ~Model, Msg, mut Model) ={Err}> mut Model
    fn step(mut ~m, g, mut o) { o }
    pick :: ((Int) ={![]}> Int, (mut ~(Int, String)) ={![]}> ()) => Option((Int) ={![]}> Int)
    fn pick(g, h) { None }`,
    hosted: ['step', 'pick'],
    entry: `f :: (mut ~Probe.Model, Probe.Msg, mut Probe.Model) => Probe.View(Probe.Msg)
fn f(mut ~m, g, mut o) { Text("x") }`,
};

describe('C and Go describe a reference interface as TypeScript does', () => {
    for (const profile of NATIVE)
        it(`gives ${profile} the types, ownership, errors and effects of ts-node`, () => {
            const native = accepted(RICH, profile);
            const ts = accepted(RICH, 'ts-node');
            expect(native.wireTypes).toEqual(ts.wireTypes);
            expect(native.ownership).toEqual(ts.ownership);
            expect(native.errors).toEqual(ts.errors);
            expect(native.effects).toEqual(ts.effects);
            const tags = new Set([...native.wireTypes.nodes.values()].map((n) => n.shape.tag));
            for (const tag of [
                'tuple',
                'vector',
                'list',
                'opaque',
                'union',
                'fn',
                'bytes',
            ] as const)
                expect(tags).toContain(tag);
            expect(native.roots[0]!.ownership.parameters).toEqual(['borrowed', 'shared', 'owned']);
            // The graph itself says which container each position has.
            expect(native.roots[0]!.containers).toBeUndefined();
        });

    const refused: [string, Interface, string][] = [
        ['a Char', entry('(Char) => Int'), 'boundary/unsupported-type'],
        ['an owned lens', entry('(own ~Int) => ()', '(own ~x) { () }'), 'boundary/lens'],
        [
            'a lens result',
            entry('(mut ~{a: Int}) => mut ~Int', '(mut ~x) { ~x.a }'),
            'boundary/lens',
        ],
        ['a read-only borrow', entry('(~String) => Int', '(~x) { 0 }'), 'boundary/lens'],
        [
            'a function that can throw',
            entry('((Int) ={[Bad(String)], ![]}> Int) => Int'),
            'boundary/function-throws',
        ],
        [
            'a function whose effects are open',
            entry('((Int) ={}> Int) => Int'),
            'boundary/function-effects',
        ],
        [
            'a function that names `!Async`',
            entry('((Int) ={!Async}> Int) => Int'),
            'boundary/async-function',
        ],
    ];
    for (const [name, input, code] of refused)
        it(`refuses ${name} on every profile`, () => {
            for (const profile of ['ts-node', ...NATIVE] as const)
                expect(codes(input, profile)).toContain(code);
        });

    it('keeps refusing by copy what only a reference carries', () => {
        for (const profile of NATIVE)
            for (const abi of [1, 2]) {
                expect(codes(entry('((Int, Int)) => Int'), profile, abi)).toContain(
                    'boundary/unsupported-tuple',
                );
                expect(codes(entry('(Option(Int)) => Int'), profile, abi)).toContain(
                    'boundary/unsupported-nominal',
                );
                expect(codes(entry('(mut ~Int) => Int', '(mut ~x) { 0 }'), profile, abi)).toContain(
                    'boundary/lens',
                );
            }
    });
});

describe('rules of one language stay with it', () => {
    it('lets a native entry throw, which a TypeScript entry cannot', () => {
        const divide = entry('(Int) => Int', '(n) { 10 / n }');
        for (const profile of NATIVE) {
            const errors = accepted(divide, profile).roots[0]!.errors.cases;
            expect(errors.map(({ name }) => name)).toEqual(['DivisionByZero']);
        }
        expect(codes(divide, 'ts-node')).toEqual(['boundary/wrapper-throws']);
    });

    /** An entry that borrows a resource of the host, through the production path. */
    const lending = (profile: (typeof NATIVE)[number], abiVersion: number): string[] => {
        const root = '/app/pf';
        const result = preparePlatformProject({
            root: {
                id: '/app/main.lm',
                path: '/app/main.lm',
                text: `app { pf: platform "./pf" }
import pf.Canvas
look :: (mut ~Canvas) => Int
fn look(mut ~c) { Canvas.read(~c) }
fn main() { 0 }
`,
            },
            contract: {
                id: `${root}/platform.lm`,
                path: `${root}/platform.lm`,
                text: `platform "local:canvas"\nrequires {\n    main :: () => Int\n}\nexposes [Canvas]\n`,
            },
            config: {
                id: `${root}/platform.json`,
                path: `${root}/platform.json`,
                text: JSON.stringify({
                    schemaVersion: 2,
                    id: 'local:canvas',
                    adapters: { [profile]: { abiVersion } },
                }),
            },
            host: new MemoryModuleHost({
                [`${root}/Canvas.lm`]:
                    'type resource Canvas\nimpl Canvas {\n    hosted read :: (mut ~Canvas) => Int\n}\n',
            }),
            modules: ['Canvas'],
            exports: ['look'],
            profile,
            target: targets[profile],
            typeErrors: 'strict',
        }).validate();
        return result.ok ? [] : result.diagnostics.map((d) => d.code);
    };

    it('lends a resource to a Go entry by reference, which the copying entry cannot', () => {
        expect(lending('go-native', 2)).toEqual(['boundary/unsupported-lending']);
        expect(lending('go-native', 3)).toEqual([]);
        expect(lending('c-native', 2)).toEqual([]);
        expect(lending('c-native', 3)).toEqual([]);
    });
});

describe('reference conventions of C and Go', () => {
    const versions = {
        'ts-node': TS_REFERENCE_VERSIONS,
        'c-native': C_REFERENCE_VERSIONS,
        'go-native': GO_REFERENCE_VERSIONS,
    };
    const model = entry('({items: List(Int)}) => Int');

    it('share what "by reference" means and version what each language publishes', () => {
        for (const profile of ['ts-node', ...NATIVE] as const)
            expect(accepted(model, profile).conventions).toEqual({
                ...REFERENCE_CONVENTIONS,
                reference: versions[profile],
            });
    });

    it('fingerprint ABI 3 apart from the copying ABIs, and each profile apart', () => {
        const prints = NATIVE.flatMap((profile) =>
            [1, 2, 3].map((abi) => accepted(model, profile, abi).abiFingerprint),
        );
        expect(new Set(prints).size).toBe(6);
    });
});

describe('emission is refused until it exists', () => {
    const message = (run: () => unknown): string => {
        try {
            run();
        } catch (error) {
            if (error instanceof BackendDiagnostic) return `${error.code}: ${error.message}`;
            throw error;
        }
        return 'emitted';
    };

    it('says so on go-native, from every way in', () => {
        const boundary = accepted(RICH, 'go-native');
        for (const run of [
            () => emitBoundary(boundary, defaultBoundaryTargets),
            () => compileBoundary(boundary, {}),
            () => emitGoBoundarySource(boundary),
        ])
            expect(message(run)).toMatch(
                /^unsupported-boundary-abi: Boundary ABI 3 .* checked on go-native, but no code is generated/,
            );
        expect(() => planReferenceBoundary(boundary)).toThrow('go-native');
    });

    // What C builds, and the rest of what it refuses, is in `c-reference-entries.test.ts` and
    // `c-hosted-operations.test.ts`.
    it('says so on c-native for a type that holds functions', () => {
        const boundary = accepted(entry('((Int) ={![]}> Int) => Int'), 'c-native');
        expect(message(() => emitBoundary(boundary, defaultBoundaryTargets))).toBe(
            'unsupported-boundary-abi: A type that holds functions cannot be published yet on c-native',
        );
        expect(() => compileBoundary(boundary, {})).toThrow('compileReferenceBoundary');
        expect(() => planReferenceBoundary(boundary)).toThrow('c-native');
    });
});
