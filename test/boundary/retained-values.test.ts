// Stage 1 of docs/plans/platform-retained-value-bindings.md: versioned reference interface
// planning. ABI 3 (TypeScript profiles only) is accepted by validation, keeps the semantic
// argument modes and the nominal identity and runtime container of every type, and yields a
// deterministic `ReferenceBoundaryPlan` that is not forced through the structural wire copy. ABI 1
// and 2 are unchanged. Emission is stage 2 (test/ts/retained-values.test.ts); the program factory and ownership bridging are later.
//
//   1. planning       recursive `Node(Msg)`, distinct nominals of one layout, Option, opaque
//                     values, lists, vectors, bytes, tuples and every argument mode
//   2. determinism    repeated and reordered planning give identical plans; no positional state
//   3. conventions    ABI 3 conventions, fingerprints and the generator version
//   4. negative       unavailable profiles, unsupported signatures and the ABI 1/2 refusals
//   5. legacy ABIs    ABI 1/2 validation and planning are unchanged by the reference shapes
import { describe, expect, it } from 'bun:test';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { selectPlatformAdapter, type LocalPlatform } from '@/src/platform/manifest.ts';
import {
    abiFingerprint,
    conventionsFor,
    DEFAULT_GENERATOR_VERSION,
    emitBoundary,
    REFERENCE_CONVENTIONS,
    REFERENCE_HELPER_API_VERSION,
    REFERENCE_LAYOUT_VERSION,
    SUPPORTED_ABI_VERSIONS,
    validateBoundary,
    type BoundaryProfile,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture, type BoundaryFixture } from './fixture.ts';
import { planReferenceBoundary, planTsBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { hostInterpreterSource } from '@/src/boundary-targets.ts';
import type {
    ReferenceBoundaryPlan,
    ReferenceCallPlan,
    ReferenceDeclarationPlan,
    ReferenceTypePlan,
} from '@/src/backend/boundary-plan.ts';
import { tsTarget } from '@/src/backend/target.ts';
import type { SourceUnit } from '@/src/sources.ts';
import { cNativeTarget, goNativeTarget } from './helpers.ts';

// ---------------------------------------------------------------------------------------------
// The fixture: a tea-ui shaped interface plus distinct nominals, Option, an opaque value, lists,
// vectors, bytes, tuples, and every supported argument mode.
// ---------------------------------------------------------------------------------------------

const MODULE = `type Err = [Bad(String)]
type Probe := {}
impl Probe {
    type Id := {n: Int}
    type Tag := {n: Int}
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    type opaque Token := String
    type Model := {items: Vector(Int), tags: List(String), note: Option(String), pair: (Int, String), raw: Vector(U8)}
    type Step := {status: Int, model: Model, view: Node(Msg)}
    step :: (Model, Msg) => Step
    fn step(m, g) { Step.{status: 0, model: m, view: Text("x")} }
    take :: (mut Model) => Int
    fn take(mut m) { 0 }
    give :: (Model) => mut Model
    fn give(m) { dup(m) }
    view :: (Node(Msg)) => Node(Msg)
    fn view(n) { n }
    retag :: (Id) => Tag
    fn retag(i) { Tag.{n: i.n} }
    token :: (Token) => Token
    fn token(t) { t }
    pair :: ((Int, String)) => (Int, String)
    fn pair(p) { p }
    maybe :: (Option(Int)) => Option(String)
    fn maybe(o) { None }
    maybeText :: (Option(String)) => Option(String)
    fn maybeText(o) { o }
    vec :: (Vector(Int)) => List(Int)
    fn vec(v) { [] }
    bytes :: (Vector(U8)) => Vector(U8)
    fn bytes(b) { b }
    fail :: (Model) ={Err}> Step
    fn fail(m) { Step.{status: 1, model: dup(m), view: Text("x")} }
}
platformStep :: (Probe.Model, Probe.Msg) => Probe.Step
fn platformStep(m, g) { Probe.step(m, g) }
appTake :: (mut Probe.Model) => Int
fn appTake(mut m) { Probe.take(m) }
appGive :: (Probe.Model) => mut Probe.Model
fn appGive(m) { Probe.give(m) }
appView :: (Probe.Node(Probe.Msg)) => Probe.Node(Probe.Msg)
fn appView(n) { Probe.view(n) }
appRetag :: (Probe.Id) => Probe.Tag
fn appRetag(i) { Probe.retag(i) }
appToken :: (Probe.Token) => Probe.Token
fn appToken(t) { Probe.token(t) }
appPair :: ((Int, String)) => (Int, String)
fn appPair(p) { Probe.pair(p) }
appMaybe :: (Option(Int)) => Option(String)
fn appMaybe(o) { Probe.maybe(o) }
appMaybeText :: (Option(String)) => Option(String)
fn appMaybeText(o) { Probe.maybeText(o) }
appVec :: (Vector(Int)) => List(Int)
fn appVec(v) { Probe.vec(v) }
appBytes :: (Vector(U8)) => Vector(U8)
fn appBytes(b) { Probe.bytes(b) }
appFail :: (Probe.Model) => [Ok(Probe.Step), Bad(String)]
fn appFail(m) { try { Ok(Probe.fail(m)) } catch { Bad(e) -> Bad(e) } }
`;
/** One hosted operation and one wrapper over `Node(Msg)`. A hosted impl must be all hosted. */
const SMALL_MODULE = `type Probe := {}
impl Probe {
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    view :: (Node(Msg)) => Node(Msg)
    fn view(n) { n }
}
appView :: (Probe.Node(Probe.Msg)) => Probe.Node(Probe.Msg)
fn appView(n) { Probe.view(n) }
`;
const SMALL = { module: SMALL_MODULE, hosted: ['view'], exports: ['appView'] } as const;
/** A module whose only hosted operation is `op` and whose only wrapper is `wrap`. */
const single = (types: string, op: string, wrap: string, name: string) => ({
    module: `type Probe := {}
impl Probe {
${types}
    ${op}
}
${wrap}
`,
    hosted: [name],
    exports: [`app${name[0]!.toUpperCase()}${name.slice(1)}`],
});
const PAIR = single(
    '',
    'pair :: ((Int, String)) => (Int, String)\n    fn pair(p) { p }',
    'appPair :: ((Int, String)) => (Int, String)\nfn appPair(p) { Probe.pair(p) }',
    'pair',
);
const TOKEN = single(
    '    type opaque Token := String',
    'token :: (Token) => Token\n    fn token(t) { t }',
    'appToken :: (Probe.Token) => Probe.Token\nfn appToken(t) { Probe.token(t) }',
    'token',
);
const VEC = single(
    '',
    'vec :: (Vector(Int)) => List(Int)\n    fn vec(v) { [] }',
    'appVec :: (Vector(Int)) => List(Int)\nfn appVec(v) { Probe.vec(v) }',
    'vec',
);
const HOSTED = [
    'step',
    'take',
    'give',
    'view',
    'retag',
    'token',
    'pair',
    'maybe',
    'maybeText',
    'vec',
    'bytes',
    'fail',
];
const EXPORTS = [
    'platformStep',
    'appTake',
    'appGive',
    'appView',
    'appRetag',
    'appToken',
    'appPair',
    'appMaybe',
    'appMaybeText',
    'appVec',
    'appBytes',
    'appFail',
];

type Options = {
    abi?: number;
    profile?: BoundaryProfile;
    module?: string;
    hosted?: readonly string[];
    exports?: readonly string[];
    reverse?: boolean;
};

const targetFor = (profile: BoundaryProfile) =>
    profile === 'c-native'
        ? cNativeTarget
        : profile === 'go-native'
          ? goNativeTarget
          : tsTarget('reference-plan', profile === 'ts-browser' ? { features: ['browser'] } : {});

function fixture(options: Options = {}): BoundaryFixture {
    const abi = options.abi ?? 3;
    const profile = options.profile ?? 'ts-node';
    const hosted = options.hosted ?? HOSTED;
    const exported = options.exports ?? EXPORTS;
    const order = <T>(items: readonly T[]) => (options.reverse ? [...items].reverse() : items);
    const built = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': options.module ?? MODULE },
        operations: order(hosted).map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: order(exported).map((name) => ({ name })),
        profile,
        target: targetFor(profile),
        abiVersion: abi,
        ownerId: 'fixture',
        ...(profile === 'ts-node' || profile === 'ts-browser'
            ? {
                  assembly: {
                      root: '/assembly',
                      profile,
                      declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
                  },
              }
            : {}),
    });
    built.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: abi,
            hosted: built.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: `host_${order(hosted)[index]}`,
            })),
            exports: built.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: order(exported)[index]!,
            })),
        },
    };
    return built;
}

const validated = (options: Options = {}): ValidatedBoundary => {
    const result = fixture(options).validate();
    if (!result.ok)
        throw Error(JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    return result.value;
};

const codes = (options: Options): string[] => {
    const result = fixture(options).validate();
    return result.ok ? ['ok'] : [...new Set(result.diagnostics.map((entry) => entry.code))];
};

/** The plan of one exported wrapper, by its foreign symbol. */
const exportOf = (plan: ReferenceBoundaryPlan, symbol: string): ReferenceCallPlan => {
    const found = plan.exports.find((entry) => entry.symbol === symbol);
    if (!found) throw Error(`no export ${symbol}`);
    return found;
};
const hostOf = (plan: ReferenceBoundaryPlan, symbol: string): ReferenceCallPlan => {
    const found = plan.hosts.find((entry) => entry.symbol === symbol);
    if (!found) throw Error(`no host ${symbol}`);
    return found;
};
const declarationOf = (
    plan: ReferenceBoundaryPlan,
    use: ReferenceTypePlan,
): ReferenceDeclarationPlan => {
    if (use.kind !== 'named') throw Error(`${use.kind} is not a named use`);
    const found = plan.declarations.find((entry) => entry.fingerprint === use.fingerprint);
    if (!found) throw Error(`no declaration ${use.fingerprint}`);
    return found;
};
const named = (use: ReferenceTypePlan) => {
    if (use.kind !== 'named') throw Error(`${use.kind} is not named`);
    return use;
};
const nominalName = (declaration: ReferenceDeclarationPlan) => declaration.nominal.split('.').pop();

// ---------------------------------------------------------------------------------------------
// 1. Planning
// ---------------------------------------------------------------------------------------------

describe('reference interface planning', () => {
    const boundary = validated();
    const plan = planReferenceBoundary(boundary);

    it('plans every wrapper and operation in validated order, tagged with the layout versions', () => {
        expect(plan.abiVersion).toBe(3);
        expect(plan.layoutVersion).toBe(REFERENCE_LAYOUT_VERSION);
        expect(plan.helperApiVersion).toBe(REFERENCE_HELPER_API_VERSION);
        expect(plan.exports.map((entry) => entry.symbol)).toEqual(EXPORTS);
        expect(plan.hosts.map((entry) => entry.symbol)).toEqual(HOSTED.map((n) => `host_${n}`));
    });

    it('plans recursive Node(Msg) as one declaration whose recursion is a named use', () => {
        const view = exportOf(plan, 'appView').signature;
        const node = named(view.parameters[0]!.plan);
        // Result and parameter are the same instantiation: one fingerprint, one declaration.
        expect(named(view.result.plan).fingerprint).toBe(node.fingerprint);
        const declaration = declarationOf(plan, node);
        if (declaration.kind !== 'union') throw Error('Node is a sum');
        expect(declaration.recursive).toBe(true);
        expect(declaration.cases.map((entry) => entry.name)).toEqual(['Button', 'Column', 'Text']);
        // Runtime tags are the case names themselves, never numbered discriminators.
        expect(declaration.cases.map((entry) => entry.tag)).toEqual(['Button', 'Column', 'Text']);
        const column = declaration.cases.find((entry) => entry.name === 'Column')!;
        const children = column.payload[0]!;
        if (children.kind !== 'list') throw Error('Column holds a list');
        // The recursion is a reference to the declaration being defined, not an expansion.
        expect(named(children.element).fingerprint).toBe(node.fingerprint);
        const button = declaration.cases.find((entry) => entry.name === 'Button')!;
        expect(button.payload.map((item) => item.kind)).toEqual(['string', 'named']);
        const msg = declarationOf(plan, button.payload[1]!);
        if (msg.kind !== 'union') throw Error('Msg is a sum');
        expect(msg.recursive).toBeUndefined();
        expect(msg.cases.map((entry) => `${entry.tag}/${entry.payload.length}`)).toEqual([
            'Add/1',
            'Done/0',
            'Remove/1',
        ]);
    });

    it('keeps nominal records distinct when their layouts are identical', () => {
        const retag = exportOf(plan, 'appRetag').signature;
        const id = named(retag.parameters[0]!.plan);
        const tag = named(retag.result.plan);
        expect(id.fingerprint).not.toBe(tag.fingerprint);
        const [idDecl, tagDecl] = [declarationOf(plan, id), declarationOf(plan, tag)];
        expect([nominalName(idDecl), nominalName(tagDecl)]).toEqual(['Id', 'Tag']);
        if (idDecl.kind !== 'record' || tagDecl.kind !== 'record') throw Error('records');
        expect(idDecl.fields).toEqual(tagDecl.fields.map((field) => ({ ...field })));
        // The program boxes a declared record under a case named like the type.
        expect(idDecl.tag).toBe(idDecl.nominal);
        expect(tagDecl.tag).toBe(tagDecl.nominal);
        expect(idDecl.tag).not.toBe(tagDecl.tag);
    });

    it('plans a nominal record with its fields, tuples, vectors, bytes and Option in layout form', () => {
        const step = exportOf(plan, 'platformStep').signature;
        expect(step.parameters.map((p) => p.plan.kind)).toEqual(['named', 'named']);
        const stepDecl = declarationOf(plan, step.result.plan);
        if (stepDecl.kind !== 'record') throw Error('Step is a record');
        expect(stepDecl.fields.map((field) => `${field.name}:${field.plan.kind}`)).toEqual([
            'model:named',
            'status:int',
            'view:named',
        ]);
        const model = declarationOf(plan, stepDecl.fields.find((f) => f.name === 'model')!.plan);
        if (model.kind !== 'record') throw Error('Model is a record');
        const field = (name: string) => model.fields.find((entry) => entry.name === name)!.plan;
        expect(field('items')).toMatchObject({ kind: 'vector', element: { kind: 'int' } });
        expect(field('tags')).toMatchObject({ kind: 'list', element: { kind: 'string' } });
        expect(field('raw').kind).toBe('bytes');
        const pair = field('pair');
        if (pair.kind !== 'tuple') throw Error('pair is a tuple');
        expect(pair.items.map((item) => item.kind)).toEqual(['int', 'string']);
        const note = declarationOf(plan, field('note'));
        if (note.kind !== 'union') throw Error('Option is a sum');
        expect(note.nominal).toBe('Option');
        expect(
            note.cases.map((entry) => `${entry.tag}/${entry.payload.map((p) => p.kind)}`),
        ).toEqual(['None/', 'Some/string']);
    });

    it('distinguishes instantiations of Option and keeps both as named sums', () => {
        const maybe = exportOf(plan, 'appMaybe').signature;
        const some = named(maybe.parameters[0]!.plan);
        const text = named(maybe.result.plan);
        expect(some.fingerprint).not.toBe(text.fingerprint);
        const sameText = named(exportOf(plan, 'appMaybeText').signature.result.plan);
        expect(sameText.fingerprint).toBe(text.fingerprint);
    });

    it('carries an opaque nominal without publishing any layout', () => {
        const token = exportOf(plan, 'appToken').signature;
        const use = named(token.parameters[0]!.plan);
        expect(use.declaration).toBe('opaque');
        const declaration = declarationOf(plan, use);
        expect(declaration).toEqual({
            kind: 'opaque',
            fingerprint: use.fingerprint,
            nominal: declaration.nominal,
        });
        expect(nominalName(declaration)).toContain('Token');
        // Nothing of the String it wraps is described anywhere in the plan.
        expect(JSON.stringify(declaration)).not.toContain('"fields"');
    });

    it('keeps List and Vector distinct and treats Vector(U8) as bytes', () => {
        const vec = exportOf(plan, 'appVec').signature;
        expect(vec.parameters[0]!.plan).toMatchObject({ kind: 'vector', element: { kind: 'int' } });
        expect(vec.result.plan).toMatchObject({ kind: 'list', element: { kind: 'int' } });
        expect(vec.parameters[0]!.plan.fingerprint).not.toBe(vec.result.plan.fingerprint);
        const bytes = exportOf(plan, 'appBytes').signature;
        expect(bytes.parameters[0]!.plan.kind).toBe('bytes');
        expect(bytes.result.plan.kind).toBe('bytes');
    });

    it('plans a top-level tuple', () => {
        const pair = exportOf(plan, 'appPair').signature;
        expect(pair.parameters[0]!.plan).toMatchObject({
            kind: 'tuple',
            items: [{ kind: 'int' }, { kind: 'string' }],
        });
        expect(pair.result.plan.fingerprint).toBe(pair.parameters[0]!.plan.fingerprint);
    });

    it('retains the semantic mode of every argument and result', () => {
        const mode = (call: ReferenceCallPlan) => [
            call.signature.parameters.map((p) => p.mode),
            call.signature.result.mode,
        ];
        expect(mode(exportOf(plan, 'platformStep'))).toEqual([['shared', 'shared'], 'shared']);
        expect(mode(exportOf(plan, 'appTake'))).toEqual([['owned'], 'shared']);
        expect(mode(exportOf(plan, 'appGive'))).toEqual([['shared'], 'owned']);
        expect(mode(hostOf(plan, 'host_take'))).toEqual([['owned'], 'shared']);
        expect(mode(hostOf(plan, 'host_give'))).toEqual([['shared'], 'owned']);
        // The plan's modes are the validated ownership model, not a re-derivation.
        for (const root of boundary.roots)
            expect(
                exportOf(plan, root.binding.symbol).signature.parameters.map((p) => p.mode),
            ).toEqual([...root.ownership.parameters]);
    });

    it('plans a checked error payload by reference through the hosted protocol', () => {
        const fail = hostOf(plan, 'host_fail').signature;
        expect(
            fail.errors.cases.map((entry) => `${entry.name}:${entry.payload.map((p) => p.kind)}`),
        ).toEqual(['Bad:string']);
        expect(fail.errors.fingerprint).toMatch(/^[0-9a-f]+$/);
        expect(exportOf(plan, 'appFail').signature.errors.cases).toEqual([]);
        // The wrapper's data-returning result holds the declared Step by reference.
        const result = exportOf(plan, 'appFail').signature.result.plan;
        if (result.kind !== 'union') throw Error('structural union result');
        expect(result.cases.map((entry) => entry.name)).toEqual(['Bad', 'Ok']);
        expect(result.cases[1]!.payload[0]!.kind).toBe('named');
    });

    it('declares each nominal once, sorted by name then fingerprint', () => {
        const names = plan.declarations.map((entry) => entry.nominal);
        expect(new Set(plan.declarations.map((entry) => entry.fingerprint)).size).toBe(
            plan.declarations.length,
        );
        const sorted = [...plan.declarations].sort((a, b) =>
            a.nominal === b.nominal
                ? a.fingerprint < b.fingerprint
                    ? -1
                    : 1
                : a.nominal < b.nominal
                  ? -1
                  : 1,
        );
        expect(plan.declarations).toEqual(sorted);
        // Option(Int) and Option(String): the field and the wrapper result share one instantiation.
        expect(names.filter((name) => name === 'Option')).toHaveLength(2);
        expect(plan.declarations.map((entry) => entry.kind)).toContain('opaque');
    });

    it('plans a call-scoped resource borrow as a resource, not shareable data', () => {
        const prepared = resourceProject();
        const resource = planReferenceBoundary(prepared);
        const look = exportOf(resource, 'look').signature;
        expect(look.parameters).toHaveLength(1);
        expect(look.parameters[0]!.mode).toBe('borrowed');
        expect(look.parameters[0]!.plan).toMatchObject({
            kind: 'resource',
            ownerId: 'local:resources',
        });
        const create = hostOf(resource, 'create').signature;
        expect(create.result).toMatchObject({ mode: 'owned', plan: { kind: 'resource' } });
        expect(resource.declarations).toEqual([]);
    });

    it('accepts ts-browser as well as ts-node', () => {
        const browser = validated({ profile: 'ts-browser' });
        expect(planReferenceBoundary(browser)).toEqual(
            planReferenceBoundary(validated({ profile: 'ts-node' })),
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Determinism
// ---------------------------------------------------------------------------------------------

describe('reference plan determinism', () => {
    it('is identical across repeated planning and independent validations', () => {
        const first = planReferenceBoundary(validated());
        expect(planReferenceBoundary(validated())).toEqual(first);
        const boundary = validated();
        expect(JSON.stringify(planReferenceBoundary(boundary))).toBe(
            JSON.stringify(planReferenceBoundary(boundary)),
        );
    });

    it('does not depend on the order operations and wrappers were supplied in', () => {
        const forward = planReferenceBoundary(validated());
        const reversed = planReferenceBoundary(validated({ reverse: true }));
        expect(reversed.declarations).toEqual(forward.declarations);
        // Signatures follow the supplied order, but each is the same plan.
        const bySymbol = (list: readonly ReferenceCallPlan[]) =>
            Object.fromEntries(list.map((entry) => [entry.symbol, entry.signature]));
        expect(bySymbol(reversed.exports)).toEqual(bySymbol(forward.exports));
        expect(bySymbol(reversed.hosts)).toEqual(bySymbol(forward.hosts));
        expect(reversed.exports.map((entry) => entry.symbol)).toEqual([...EXPORTS].reverse());
    });

    it('depends only on the types: one signature planned alone matches its plan in a larger boundary', () => {
        const all = planReferenceBoundary(validated());
        const alone = planReferenceBoundary(validated(SMALL));
        expect(exportOf(alone, 'appView')).toEqual(exportOf(all, 'appView'));
        const node = named(exportOf(alone, 'appView').signature.result.plan);
        expect(declarationOf(alone, node)).toEqual(declarationOf(all, node));
    });

    it('is the same plan for the same types reached through different signatures', () => {
        const plan = planReferenceBoundary(validated());
        const viaView = named(exportOf(plan, 'appView').signature.parameters[0]!.plan);
        const step = declarationOf(plan, exportOf(plan, 'platformStep').signature.result.plan);
        if (step.kind !== 'record') throw Error('Step is a record');
        const viewField = named(step.fields.find((field) => field.name === 'view')!.plan);
        expect(viewField).toEqual(viaView);
    });
});

// ---------------------------------------------------------------------------------------------
// 3. Conventions, fingerprints, generator version
// ---------------------------------------------------------------------------------------------

describe('reference interface conventions and fingerprints', () => {
    it('declares copy-free reference conventions for ABI 3 and keeps copying ones for ABI 1/2', () => {
        const reference = validated().conventions;
        expect(reference).toMatchObject({
            copies: 'none',
            representation: 'runtime-reference',
            ownedArguments: 'transfer',
            inputs: 'runtime-reference',
            outputs: 'runtime-reference',
            reference: {
                layoutVersion: REFERENCE_LAYOUT_VERSION,
                helperApiVersion: REFERENCE_HELPER_API_VERSION,
            },
        });
        const legacy = validated({ ...SMALL, abi: 1 }).conventions;
        expect(legacy).toMatchObject({
            copies: 'deep-copy-at-boundary',
            representation: 'wire-copy',
            ownedArguments: 'defensive-copy',
            inputs: 'borrowed-for-synchronous-call',
            outputs: 'producer-owned',
        });
        expect(legacy.reference).toBeUndefined();
        expect(validated({ ...SMALL, abi: 2 }).conventions).toEqual(legacy);
        expect(conventionsFor('ts-browser', undefined, 3).entryPolicy).toBe('repeatable');
        expect(conventionsFor('ts-node', 'repeatable', 3).copies).toBe('none');
        expect(conventionsFor('ts-node').copies).toBe('deep-copy-at-boundary');
    });

    it('advances the generator version and rejects every earlier one', () => {
        expect(DEFAULT_GENERATOR_VERSION).toBe(5);
        expect(validated(SMALL).generatorVersion).toBe(5);
        for (const generatorVersion of [1, 2, 3, 4]) {
            const built = fixture(SMALL);
            const result = validateBoundary(built.program, { ...built.spec, generatorVersion });
            expect(result.ok).toBe(false);
            if (!result.ok)
                expect(result.diagnostics.map((entry) => entry.code)).toContain(
                    'boundary/unsupported-generator',
                );
        }
        expect(SUPPORTED_ABI_VERSIONS).toEqual([1, 2, 3]);
    });

    it('fingerprints ABI 3 differently from ABI 1 and 2 for the same program', () => {
        const prints = [1, 2, 3].map((abi) => validated({ ...SMALL, abi }).abiFingerprint);
        expect(new Set(prints).size).toBe(3);
        expect(validated(SMALL).abiFingerprint).toBe(validated(SMALL).abiFingerprint);
        expect(validated({ ...SMALL, profile: 'ts-browser' }).abiFingerprint).not.toBe(prints[2]);
    });

    it('changes the fingerprint with the runtime layout and helper API versions', () => {
        const boundary = validated(SMALL);
        const input = {
            profile: boundary.profile,
            target: boundary.target,
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            conventions: boundary.conventions,
            operations: boundary.operations,
            roots: boundary.roots,
            wireTypes: boundary.wireTypes,
            bindings: boundary.bindings,
        };
        expect(abiFingerprint(input)).toBe(boundary.abiFingerprint);
        const bump = (key: 'layoutVersion' | 'helperApiVersion') =>
            abiFingerprint({
                ...input,
                conventions: {
                    ...REFERENCE_CONVENTIONS,
                    entryPolicy: boundary.conventions.entryPolicy,
                    reference: { ...REFERENCE_CONVENTIONS.reference!, [key]: 99 },
                },
            });
        expect(bump('layoutVersion')).not.toBe(boundary.abiFingerprint);
        expect(bump('helperApiVersion')).not.toBe(boundary.abiFingerprint);
        expect(bump('layoutVersion')).not.toBe(bump('helperApiVersion'));
        // Owned-argument and representation rules are fingerprinted too.
        expect(
            abiFingerprint({
                ...input,
                conventions: { ...boundary.conventions, ownedArguments: 'defensive-copy' },
            }),
        ).not.toBe(boundary.abiFingerprint);
        expect(
            abiFingerprint({
                ...input,
                conventions: { ...boundary.conventions, representation: 'wire-copy' },
            }),
        ).not.toBe(boundary.abiFingerprint);
    });

    it('changes the fingerprint with nominal identity, container, ownership and nominal sums', () => {
        const print = (module: string) =>
            validated({ module, hosted: ['f'], exports: ['g'] }).abiFingerprint;
        const base = (type: string, mode = '') =>
            `type Probe := {}
impl Probe {
    type A := {n: Int}
    type B := {n: Int}
    type Q := {items: ${type}}
    f :: (${mode}${type === 'A' ? 'A' : 'Q'}) => Int
    fn f(${mode ? 'mut ' : ''}x) { 0 }
}
g :: (${mode}${type === 'A' ? 'Probe.A' : 'Probe.Q'}) => Int
fn g(${mode ? 'mut ' : ''}x) { Probe.f(x) }
`;
        // Two nominal records with the same layout are different types.
        const sameLayout = (name: string) =>
            `type Probe := {}
impl Probe {
    type A := {n: Int}
    type B := {n: Int}
    f :: (${name}) => Int
    fn f(x) { 0 }
}
g :: (Probe.${name}) => Int
fn g(x) { Probe.f(x) }
`;
        expect(print(sameLayout('A'))).not.toBe(print(sameLayout('B')));
        // List versus Vector is a different runtime container, hence a different ABI.
        expect(print(base('List(Int)'))).not.toBe(print(base('Vector(Int)')));
        // The owned/shared mode is part of the convention.
        expect(print(base('Vector(Int)'))).not.toBe(print(base('Vector(Int)', 'mut ')));
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Negative tests: unavailable profiles and signatures
// ---------------------------------------------------------------------------------------------

describe('reference interface is unavailable where it cannot exist', () => {
    for (const profile of ['c-native', 'go-native'] as const)
        it(`refuses ABI 3 on ${profile}`, () => {
            const result = fixture({ ...SMALL, profile }).validate();
            expect(result.ok).toBe(false);
            if (result.ok) return;
            const refusal = result.diagnostics.find(
                (entry) => entry.code === 'boundary/unsupported-abi',
            );
            expect(refusal?.message).toContain('ts-node and ts-browser');
            expect(refusal?.message).toContain(profile);
        });

    it('refuses an ABI number that does not exist', () => {
        expect(codes({ ...SMALL, abi: 4 })).toContain('boundary/unsupported-abi');
        expect(codes({ ...SMALL, abi: 0 })).toContain('boundary/unsupported-abi');
    });

    it('refuses a binding file that names a different ABI than the selection', () => {
        const built = fixture(SMALL);
        const result = validateBoundary(built.program, { ...built.spec, abiVersion: 2 });
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.map((entry) => entry.code)).toContain(
                'binding/unsupported-abi',
            );
    });

    it('refuses a platform adapter that selects ABI 3 on a non-TypeScript profile', () => {
        const source: SourceUnit = {
            id: '/pf/platform.json',
            path: '/pf/platform.json',
            text: '{}',
        };
        const platform = (profile: BoundaryProfile, abiVersion: number) =>
            ({
                id: 'local:x',
                root: '/pf',
                adapters: [{ id: `x/${profile}`, profile, abiVersion }],
            }) as unknown as LocalPlatform;
        expect(() => selectPlatformAdapter(platform('c-native', 3), source)).toThrow(
            'only on the ts-node and ts-browser profiles, not c-native',
        );
        expect(() => selectPlatformAdapter(platform('go-native', 3), source)).toThrow(
            'only on the ts-node and ts-browser profiles, not go-native',
        );
        expect(selectPlatformAdapter(platform('ts-node', 3), source).abiVersion).toBe(3);
        expect(selectPlatformAdapter(platform('ts-browser', 3), source).abiVersion).toBe(3);
        expect(selectPlatformAdapter(platform('c-native', 2), source).abiVersion).toBe(2);
        expect(() => selectPlatformAdapter(platform('ts-node', 4), source)).toThrow(
            'Unsupported host ABI',
        );
    });

    it('does not plan the reference interface through the copying paths, and emits it separately', () => {
        const boundary = validated(SMALL);
        // Stage 2: emission exists and has its own generator (test/ts/retained-values.test.ts).
        const emitted = emitBoundary(boundary, defaultBoundaryTargets, { hostInterpreterSource });
        expect(emitted.files.map((file) => file.path)).toContain('laminar_generated/bindings.ts');
        expect(() => planTsBoundary(boundary)).toThrow('planReferenceBoundary');
        const legacy = validated({ ...SMALL, abi: 1 });
        expect(() => planReferenceBoundary(legacy)).toThrow('no reference interface');
    });
});

describe('reference interface keeps refusing signatures it cannot bridge', () => {
    const PRELUDE = `type Pt := {x: Int, y: Int}
type Bag := {name: String, nums: Vector(Int)}
`;
    /** Outcome of an exported wrapper `f` (or a hosted operation `f` behind a wrapper). */
    function outcome(source: string, hosted: boolean, abi: number): string[] {
        const inside = hosted ? `${PRELUDE}${source}`.replace(/^(?=.)/gm, '    ') + '\n' : '';
        const outside = hosted ? 'viaHost :: (Int) => Int\nfn viaHost(n) { n }\n' : source;
        const module = `type Probe := {}\nimpl Probe {\n${inside}}\n${hosted ? '' : PRELUDE}${outside}`;
        return codes({
            module,
            abi,
            hosted: hosted ? ['f'] : [],
            exports: [hosted ? 'viaHost' : 'f'],
        });
    }

    const wrappers: [string, string, string][] = [
        ['an owned lens parameter', 'f :: (own ~Pt) => ()\nfn f(own ~p) { () }', 'boundary/lens'],
        [
            'an escaping lens result',
            'f :: (mut ~Bag) => mut ~String\nfn f(mut ~b) { ~b.name }',
            'boundary/lens',
        ],
        ['an unresolved generic', 'f :: (a) => a\nfn f(x) { x }', 'boundary/unresolved-parameter'],
        ['a Char', 'f :: (Char) => Int\nfn f(c) { 1 }', 'boundary/unsupported-type'],
        [
            'a Char inside a tuple',
            'f :: ((Int, Char)) => Int\nfn f(c) { 1 }',
            'boundary/unsupported-type',
        ],
        [
            'a wrapper that can throw a checked error',
            'f :: (Int) => Int\nfn f(n) { 10 / n }',
            'boundary/wrapper-throws',
        ],
    ];
    for (const [name, source, code] of wrappers)
        it(`ABI 3 exported wrapper: ${name} -> ${code}`, () => {
            expect(outcome(source, false, 3)).toContain(code);
        });

    it('ABI 3 admits a call-scoped borrow of storage (stage 3) and ABI 1/2 still refuse it', () => {
        const borrow = 'f :: (mut ~Pt) => ()\nfn f(mut ~p) { p.x := 1\n () }';
        expect(outcome(borrow, false, 3)).not.toContain('boundary/lens');
        expect(outcome(borrow, true, 3)).not.toContain('boundary/lens');
        for (const abi of [1, 2]) {
            expect(outcome(borrow, false, abi)).toContain('boundary/lens');
            expect(outcome(borrow, true, abi)).toContain('boundary/lens');
        }
    });

    it('ABI 3 admits reusable functions (phase 2) and ABI 1/2 still refuse them', () => {
        const wrappers_ = [
            'f :: ((Int) ={![]}> Int) => Int\nfn f(g) { g(1) }',
            'f :: (Int) ={![]}> (Int) ={![]}> Int\nfn f(n) { fn (m) { m + n } }',
        ];
        for (const source of wrappers_) {
            expect(outcome(source, false, 3)).not.toContain('boundary/function-field');
            for (const abi of [1, 2])
                expect(outcome(source, false, abi)).toContain('boundary/function-field');
        }
    });

    it('ABI 3 hosted operation: owned lenses and lens results stay rejected', () => {
        expect(
            outcome('f :: (mut ~Bag) => mut ~String\nfn f(mut ~b) { ~b.name }', true, 3),
        ).toContain('boundary/lens');
        expect(outcome('f :: (own ~Pt) => ()\nfn f(own ~p) { () }', true, 3)).toContain(
            'boundary/lens',
        );
    });

    it('ABI 3 hosted operation: admits a function and keeps rejecting Char', () => {
        expect(outcome('f :: ((Int) ={![]}> Int) => Int\nfn f(g) { g(1) }', true, 3)).not.toContain(
            'boundary/function-field',
        );
        expect(outcome('f :: (Char) => Int\nfn f(c) { 1 }', true, 3)).toContain(
            'boundary/unsupported-type',
        );
    });

    it('reports an unproductive recursive type as before', () => {
        const module = `type Probe := {}
impl Probe {
    type Loop := [Only(Loop)]
    f :: (Loop) => Int
    fn f(l) { 1 }
}
g :: (Probe.Loop) => Int
fn g(l) { Probe.f(l) }
`;
        expect(codes({ module, hosted: ['f'], exports: ['g'] })).toContain(
            'boundary/recursive-type',
        );
    });

    it('reports an owned resource at a wrapper under ABI 3 as before', () => {
        const owned = resourceProject({
            extra: 'drop :: (mut Canvas) => ()\nfn drop(mut c) { Canvas.release(c) }',
            exports: ['look', 'drop', 'platformRun'],
            check: true,
        });
        expect(owned).toContain('boundary/resource-placement');
    });

    it('rejects resource handles on ABI 1 and leaves ABI 2 as the lowest resource ABI', () => {
        expect(resourceProject({ abi: 1, check: true })).toContain('boundary/resource-abi');
        expect(resourceProject({ abi: 2, check: true })).toEqual(['ok']);
        expect(resourceProject({ abi: 3, check: true })).toEqual(['ok']);
    });
});

// ---------------------------------------------------------------------------------------------
// 5. ABI 1 and 2 are unchanged
// ---------------------------------------------------------------------------------------------

describe('ABI 1 and 2 keep their structural wire boundary', () => {
    it('still refuses tuples and opaque values, which only the reference interface carries', () => {
        for (const abi of [1, 2]) {
            expect(codes({ ...PAIR, abi })).toContain('boundary/unsupported-tuple');
            expect(codes({ ...TOKEN, abi })).toContain('boundary/opaque-transfer');
        }
        expect(codes({ ...PAIR, abi: 3 })).toEqual(['ok']);
        expect(codes({ ...TOKEN, abi: 3 })).toEqual(['ok']);
    });

    it('still folds List and Vector into one wire list and records the container per position', () => {
        for (const abi of [1, 2]) {
            const boundary = validated({ ...VEC, abi });
            const shapes = new Set([...boundary.wireTypes.nodes.values()].map((n) => n.shape.tag));
            expect(shapes.has('list')).toBe(true);
            expect(shapes.has('vector')).toBe(false);
            expect(shapes.has('tuple')).toBe(false);
            expect(shapes.has('opaque')).toBe(false);
            const root = boundary.roots[0]!;
            expect([...root.containers!.values()].sort()).toEqual(['list', 'vector']);
            const ts = planTsBoundary(boundary);
            expect(ts.exports[0]!.signature.parameters[0]!.kind).toBe('list');
            expect(ts.exports[0]!.signature.result.kind).toBe('list');
            // The copying emitter still produces code under the (now bumped) generator version.
            const emitted = emitBoundary(boundary, defaultBoundaryTargets, {
                hostInterpreterSource,
            });
            expect(emitted.abiVersion).toBe(abi);
            expect(emitted.generatorVersion).toBe(5);
        }
    });

    it('keeps the reference graph apart: the same signature has distinct node ids under ABI 3', () => {
        const wire = validated({ ...VEC, abi: 1 });
        const reference = validated({ ...VEC, abi: 3 });
        const tags = (boundary: ValidatedBoundary) =>
            [...boundary.wireTypes.nodes.values()].map((node) => node.shape.tag).sort();
        expect(tags(wire)).toEqual(['int', 'list']);
        expect(tags(reference)).toEqual(['int', 'list', 'vector']);
        expect(reference.roots[0]!.containers).toBeUndefined();
    });

    it('validates and emits the same boundary on ABI 1 and 2 with only the ABI differing', () => {
        const [one, two] = [1, 2].map((abi) => validated({ ...SMALL, abi }));
        expect(one!.conventions).toEqual(two!.conventions);
        expect(one!.roots[0]!.ownership).toEqual(two!.roots[0]!.ownership);
        expect(planTsBoundary(one!)).toEqual(planTsBoundary(two!));
        const [first, second] = [one!, two!].map((boundary) =>
            emitBoundary(boundary, defaultBoundaryTargets, { hostInterpreterSource }),
        );
        expect(first!.files.find((f) => f.path.endsWith('program.ts'))!.text).toBe(
            second!.files.find((f) => f.path.endsWith('program.ts'))!.text,
        );
    });
});

// ---------------------------------------------------------------------------------------------
// A platform project with a resource, to check ABI selection through the production path.
// ---------------------------------------------------------------------------------------------

const PACKAGE = '/app/pf';
const CANVAS = `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (mut ~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
}
`;

type ResourceOptions = {
    abi?: number;
    extra?: string;
    exports?: readonly string[];
    check?: boolean;
};

function resourceValidation(options: ResourceOptions) {
    const exports = options.exports ?? ['look', 'platformRun'];
    const app = `import pf.Canvas

look :: (mut ~Canvas) => Int
fn look(mut ~c) { Canvas.read(~c) }
${options.extra ?? ''}

fn main() {
    let mut canvas = Canvas.create(7)
    let seen = Canvas.read(~canvas)
    Canvas.release(canvas)
    seen
}

fn platformRun() { main() }
`;
    const prepared = preparePlatformProject({
        root: {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: `app { pf: platform "./pf" }\n${app}`,
        },
        contract: {
            id: `${PACKAGE}/platform.lm`,
            path: `${PACKAGE}/platform.lm`,
            text: `platform "local:resources"\nrequires {\n    main :: () => Int\n}\nexposes [Canvas]\n`,
        },
        config: {
            id: `${PACKAGE}/platform.json`,
            path: `${PACKAGE}/platform.json`,
            text: JSON.stringify({
                schemaVersion: 1,
                id: 'local:resources',
                root: '.',
                adapters: [
                    {
                        id: 'local:resources/ts-node',
                        profile: 'ts-node',
                        abiVersion: options.abi ?? 3,
                        operations: {
                            'Canvas.create': 'create',
                            'Canvas.read': 'read',
                            'Canvas.release': 'release',
                        },
                        exports: Object.fromEntries(exports.map((name) => [name, name])),
                        assembly: {
                            module: 'host/ts',
                            entry: 'driver.ts',
                            operations: 'host.ts',
                        },
                    },
                ],
            }),
        },
        host: new MemoryModuleHost({ [`${PACKAGE}/Canvas.lm`]: CANVAS }),
        modules: ['Canvas'],
        exports: [...exports],
        profile: 'ts-node',
        target: tsTarget('reference-plan-resource'),
        typeErrors: 'strict',
        assembly: {
            root: PACKAGE,
            profile: 'ts-node',
            declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        },
    });
    return prepared.validate();
}

function resourceProject(options: { check: true } & ResourceOptions): string[];
function resourceProject(options?: ResourceOptions): ValidatedBoundary;
function resourceProject(options: ResourceOptions = {}): ValidatedBoundary | string[] {
    const result = resourceValidation(options);
    if (options.check)
        return result.ok ? ['ok'] : [...new Set(result.diagnostics.map((entry) => entry.code))];
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return result.value;
}
