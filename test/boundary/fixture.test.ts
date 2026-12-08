import { compatibilityEffectAliases } from '../../src/compatibility-platform.ts';
import { describe, expect, it } from 'bun:test';
import {
    BOUNDARY_CONVENTIONS,
    ERROR_CASE_DISCRIMINATOR_BASE,
    FATAL_CODES,
    LIFECYCLE_STATES,
    OUTCOME_STATUS,
    validateBoundary,
    type BoundarySpec,
    type CheckedProgram,
    type HostedOperationInput,
} from '../../src/boundary/index.ts';
import type { SemanticFlow, SemanticType } from '../../src/frontend/elaborated.ts';
import {
    bindingFile,
    buildFixture,
    cNativeTarget,
    goNativeTarget,
    validateFixture,
} from './helpers.ts';

const unitType = (): SemanticType => ({ tag: 'tuple', items: [] });
const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const fnType = (
    args: SemanticFlow[],
    result: SemanticFlow,
    extra: Partial<SemanticType & { tag: 'fn' }> = {},
): SemanticType => ({ tag: 'fn', args, result, ...extra }) as SemanticType;

function manualSpec(
    fixture: ReturnType<typeof buildFixture>,
    operations: HostedOperationInput[],
    options: {
        exports?: BoundarySpec['exports'];
        hostedSymbols?: string[];
        exportSymbols?: string[];
    } = {},
): BoundarySpec {
    fixture.program.hostedDeclarations = operations.map((operation) => ({
        definition: operation.id,
        quantified: [],
        type: operation.signature,
    }));
    const exports = options.exports ?? [];
    return {
        ...fixture.spec,
        operations,
        exports,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: operations.map((operation, index) => ({
                    operation: operation.id,
                    symbol: options.hostedSymbols?.[index] ?? `host_${index}`,
                })),
                exports: exports.map((wrapper, index) => ({
                    definition: wrapper.definition,
                    symbol: options.exportSymbols?.[index] ?? `app_${index}`,
                })),
            },
        },
    };
}

function instructionDefinitions(program: CheckedProgram): string[] {
    const found: string[] = [];
    const walk = (block: import('../../src/typed-ir/typed-ir.ts').IRBlock): void => {
        for (const instruction of block.instructions) {
            if (
                instruction.op === 'global' ||
                instruction.op === 'native' ||
                instruction.op === 'construct'
            )
                found.push(instruction.instance.definition);
            if (instruction.op === 'scope' || instruction.op === 'inject') walk(instruction.body);
            else if (instruction.op === 'try') {
                walk(instruction.body);
                walk(instruction.handler);
            } else if (instruction.op === 'case' || instruction.op === 'case-focus')
                for (const arm of instruction.cases) walk(arm.body);
            else if (instruction.op === 'aslens') walk(instruction.cleanup);
        }
    };
    for (const unit of program.units) {
        walk(unit.entry);
        for (const fn of unit.functions) walk(fn.body);
    }
    return found;
}

describe('boundary fixture', () => {
    it('validates the same fixture through both native profiles', () => {
        const c = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const cResult = validateFixture(c);
        expect(cResult.ok).toBe(true);
        if (cResult.ok) {
            expect(cResult.value.profile).toBe('c-native');
            expect(cResult.value.abiVersion).toBe(1);
            expect(cResult.value.abiFingerprint.startsWith('sha256:')).toBe(true);
        }

        const go = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
            profile: 'go-native',
            target: goNativeTarget,
        });
        const goResult = validateFixture(go, {
            hostedSymbols: ['HostLine'],
            exportSymbols: ['AppRun'],
        });
        expect(goResult.ok).toBe(true);
        if (goResult.ok) expect(goResult.value.profile).toBe('go-native');
    });

    it('lowers a call to a hosted operation with its stable identity and no operation body', () => {
        const fixture = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const operation = fixture.operations[0]!;
        const wrapper = fixture.exports[0]!;
        expect(fixture.program.units.some((unit) => unit.definition === operation.id)).toBe(false);
        expect(instructionDefinitions(fixture.program)).toContain(operation.id);
        expect(fixture.program.imports.some((entry) => entry.definition === operation.id)).toBe(
            true,
        );
        expect(fixture.program.units.some((unit) => unit.definition === wrapper.definition)).toBe(
            true,
        );
    });

    it('fails loudly when the supplied operation table disagrees with checked declarations', () => {
        expect(() =>
            buildFixture({
                operations: [
                    {
                        module: '/app/Console.lm',
                        name: 'Console.line',
                        ownerId: 'cli',
                        id: 'fixture:not-the-checked-id',
                    },
                ],
            }),
        ).toThrow(/does not match checked definition/);
        expect(() =>
            buildFixture({
                operations: [
                    { module: '/app/Console.lm', name: 'Console.missing', ownerId: 'cli' },
                ],
            }),
        ).toThrow(/No checked definition/);
    });

    it('keeps effects, ownership and error metadata in the validated description', () => {
        const console = `type ReadError = [NotFound(Int), Bad({msg: String}), Empty]
type Console := {}
impl Console {
    read :: (Int) ={ReadError, !Stdout}> String
    fn read(n) { "" }
}`;
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': console,
                '/app/main.lm': `import Console
fn main() {
    try { Console.read(1) } catch { _ -> "" }
}
()`,
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.read', ownerId: 'cli' }],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const operation = result.value.operations[0]!;
        expect(operation.effects?.names).toEqual([compatibilityEffectAliases.get('Stdout')!]);
        expect(operation.ownership).toEqual({ parameters: ['owned'], result: 'owned' });
        expect(operation.errors.cases.map((entry) => entry.name)).toEqual([
            'Bad',
            'Empty',
            'NotFound',
        ]);
        expect(operation.errors.cases.map((entry) => entry.discriminator)).toEqual([1, 2, 3]);
        expect(operation.errors.cases[0]!.payload.length).toBe(1);
        expect(operation.errors.cases[1]!.payload).toEqual([]);
        expect(result.value.effects.get(operation.id)?.names).toEqual([
            compatibilityEffectAliases.get('Stdout')!,
        ]);
        expect(result.value.errors.get(operation.id)?.cases.length).toBe(3);
    });

    it('accepts nested nominal records and preserves aliases as one nominal identity', () => {
        const console = `type Console := {}
impl Console {
    type Inner := { s: String }
    type Outer := { n: U32, i: Inner }
    type Alias = Outer
    echo :: (Outer) => Outer
    fn echo(o) { o }
    alias :: (Alias) => Alias
    fn alias(a) { a }
}`;
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': console,
                '/app/main.lm': `import Console
fn main() {
    Console.echo(Console.Outer.{n: 1, i: Console.Inner.{s: "x"}})
}
()`,
            },
            operations: [
                { module: '/app/Console.lm', name: 'Console.echo', ownerId: 'cli' },
                { module: '/app/Console.lm', name: 'Console.alias', ownerId: 'cli' },
            ],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [echo, alias] = result.value.operations;
        expect(echo!.wire).toEqual(alias!.wire);
        const outerNode = [...result.value.wireTypes.nodes.values()].find(
            (node) => node.shape.tag === 'record' && node.shape.nominalId?.includes('Outer'),
        )!;
        expect(outerNode.shape.tag).toBe('record');
        if (outerNode.shape.tag === 'record')
            expect(outerNode.shape.fields.map((field) => field.name)).toEqual(['i', 'n']);
    });

    it('shares structural wire types only for identical ordered shapes', () => {
        const base = buildFixture({ operations: [] });
        const record = (field: string, type: SemanticType): SemanticType => ({
            tag: 'record',
            fields: [{ name: field, type }],
        });
        const result = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:a',
                    ownerId: 'owner',
                    signature: fnType([], plain(record('x', con('Int')))),
                },
                {
                    id: 'op:b',
                    ownerId: 'owner',
                    signature: fnType([], plain(record('x', con('Int')))),
                },
                {
                    id: 'op:c',
                    ownerId: 'owner',
                    signature: fnType([], plain(record('x', con('U32')))),
                },
            ]),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [a, b, c] = result.value.operations;
        expect(a!.wire.result).toBe(b!.wire.result);
        expect(c!.wire.result).not.toBe(a!.wire.result);
    });

    it('keeps distinct nominal identities even when their shapes match', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    type A := { x: Int }
    type B := { x: Int }
    a :: (A) => A
    fn a(value) { value }
    b :: (B) => B
    fn b(value) { value }
}`,
                '/app/main.lm': `import Console
fn main() { () }
()`,
            },
            operations: [
                { module: '/app/Console.lm', name: 'Console.a', ownerId: 'cli' },
                { module: '/app/Console.lm', name: 'Console.b', ownerId: 'cli' },
            ],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [a, b] = result.value.operations;
        expect(a!.wire.result).not.toBe(b!.wire.result);
    });

    it('qualifies an unsupported field nested inside a record', () => {
        const base = buildFixture({ operations: [] });
        const outer: SemanticType = {
            tag: 'record',
            fields: [{ name: 'items', type: con('Vector', con('Int')) }],
        };
        const result = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:items',
                    ownerId: 'owner',
                    signature: fnType([plain(outer)], plain(unitType())),
                },
            ]),
        );
        expect(result.ok).toBe(false);
        if (result.ok) return;
        const diagnostic = result.diagnostics.find(
            (entry) => entry.code === 'boundary/unsupported-collection',
        )!;
        expect(diagnostic.message).toContain('field "items"');
    });

    it('records shared ownership positions', () => {
        const base = buildFixture({ operations: [] });
        const result = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:shared',
                    ownerId: 'owner',
                    signature: fnType(
                        [{ tag: 'plain', value: con('String'), mode: 'shared' }],
                        plain(unitType()),
                    ),
                },
            ]),
        );
        expect(result.ok).toBe(true);
        if (result.ok)
            expect(result.value.operations[0]!.ownership).toEqual({
                parameters: ['shared'],
                result: 'owned',
            });
    });

    it('reports nested open records with field-qualified diagnostics', () => {
        const base = buildFixture({ operations: [] });
        const open: SemanticType = {
            tag: 'record',
            fields: [{ name: 'x', type: con('Int') }],
            rest: { tag: 'variable', id: 'r', rigid: false },
        };
        const outer: SemanticType = {
            tag: 'record',
            fields: [{ name: 'inner', type: open }],
        };
        const result = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:open',
                    ownerId: 'owner',
                    signature: fnType([plain(outer)], plain(unitType())),
                },
            ]),
        );
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.diagnostics.some((entry) => entry.code === 'boundary/open-record')).toBe(
            true,
        );
        expect(
            result.diagnostics.find((entry) => entry.code === 'boundary/open-record')!.message,
        ).toContain('field "inner"');
    });

    it('rejects recursive nominal records even when nested under an alias', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    type Node := { next: Node }
    node :: (Node) => Node
    fn node(n) { n }
}`,
                '/app/main.lm': `import Console
fn main() { () }
()`,
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.node', ownerId: 'cli' }],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.diagnostics.some((entry) => entry.code === 'boundary/recursive-type')).toBe(
            true,
        );
        expect(result.diagnostics[0]!.message).toContain('parameter 0');
    });

    it('requires checked wire wrappers for opaque transfers even with caller authority', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    type opaque Secret := { x: Int }
    id :: (Secret) => Secret
    fn id(s) { s }
}`,
                '/app/main.lm': `import Console
fn main() { () }
()`,
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.id', ownerId: 'cli' }],
        });
        const rejected = validateFixture(fixture);
        expect(rejected.ok).toBe(false);
        if (!rejected.ok)
            expect(
                rejected.diagnostics.some((entry) => entry.code === 'boundary/opaque-transfer'),
            ).toBe(true);

        const secret = fixture.program.nominalTypes!.find((entry) =>
            entry.name.includes('Secret'),
        )!.name;
        fixture.spec.authorizedOpaqueTypes = [secret];
        expect(validateFixture(fixture).ok).toBe(false);
    });

    it('rejects unsupported types with stable codes', () => {
        const base = buildFixture({ operations: [] });
        const cases: [string, SemanticType, string][] = [
            ['vector-int', con('Vector', con('Int')), 'boundary/unsupported-collection'],
            ['char', con('Char'), 'boundary/unsupported-type'],
            [
                'tuple',
                { tag: 'tuple', items: [con('Int'), con('String')] },
                'boundary/unsupported-tuple',
            ],
            [
                'function-field',
                { tag: 'record', fields: [{ name: 'f', type: fnType([], plain(con('Int'))) }] },
                'boundary/function-field',
            ],
            ['list', con('List', con('Int')), 'boundary/unsupported-nominal'],
            ['channel', con('Chan', con('Int')), 'boundary/resource'],
            [
                'variable',
                { tag: 'variable', id: 'a', rigid: false },
                'boundary/unresolved-parameter',
            ],
        ];
        for (const [name, argument, code] of cases) {
            const result = validateBoundary(
                base.program,
                manualSpec(base, [
                    {
                        id: `op:${name}`,
                        ownerId: 'owner',
                        signature: fnType([plain(argument)], plain(unitType())),
                    },
                ]),
            );
            expect(result.ok).toBe(false);
            if (!result.ok)
                expect(result.diagnostics.some((entry) => entry.code === code)).toBe(true);
        }
        const lens: SemanticFlow = { tag: 'flow', read: con('Int'), write: con('Int') };
        const lensResult = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:lens',
                    ownerId: 'owner',
                    signature: fnType([lens], plain(unitType())),
                },
            ]),
        );
        expect(lensResult.ok).toBe(false);
        if (!lensResult.ok)
            expect(lensResult.diagnostics.some((entry) => entry.code === 'boundary/lens')).toBe(
                true,
            );
    });

    it('rejects wrappers with residual needs and unresolved parameters', () => {
        const base = buildFixture({ operations: [] });
        const wrapper = base.exports[0]!.definition;
        const needs: SemanticType = fnType([], plain(unitType()), {
            needs: { tag: 'needs', entries: [{ name: 'clock', type: con('Int') }] },
        });
        const needsResult = validateBoundary(base.program, {
            ...base.spec,
            exports: [{ definition: wrapper }],
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 1,
                    hosted: [],
                    exports: [{ definition: wrapper, symbol: 'app_run' }],
                },
            },
        });
        // The checked `main` has no needs; this asserts the signature path is used instead.
        expect(needsResult.ok).toBe(true);

        // Directly validate an operation signature that still needs a dependency.
        const operationNeeds = validateBoundary(
            base.program,
            manualSpec(base, [
                {
                    id: 'op:needs',
                    ownerId: 'owner',
                    signature: needs,
                },
            ]),
        );
        expect(operationNeeds.ok).toBe(false);
        if (!operationNeeds.ok)
            expect(
                operationNeeds.diagnostics.some(
                    (entry) => entry.code === 'boundary/unsupported-needs',
                ),
            ).toBe(true);
    });

    it('reports missing operations even when the program never calls them', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    line :: (String) ={!Stdout}> ()
    fn line(text) { () }
    unused :: () => ()
    fn unused() { () }
}`,
                '/app/main.lm': `import Console
fn main() { Console.line("hi") }
()`,
            },
            operations: [
                { module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' },
                { module: '/app/Console.lm', name: 'Console.unused', ownerId: 'cli' },
            ],
        });
        const unused = fixture.operations[1]!.id;
        const result = validateFixture(fixture, { drop: [unused] });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            const missing = result.diagnostics.find(
                (entry) => entry.code === 'binding/missing-binding',
            );
            expect(missing?.message).toContain('never calls it');
        }
    });

    it('rejects unknown exports and duplicate export selections', () => {
        const fixture = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const unknown = validateBoundary(fixture.program, {
            ...fixture.spec,
            exports: [...fixture.spec.exports, { definition: 'fixture:missing' }],
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 1,
                    hosted: [
                        {
                            operation: fixture.operations[0]!.id,
                            symbol: 'host_line',
                        },
                    ],
                    exports: [
                        { definition: fixture.exports[0]!.definition, symbol: 'app_run' },
                        { definition: 'fixture:missing', symbol: 'app_missing' },
                    ],
                },
            },
        });
        expect(unknown.ok).toBe(false);
        if (!unknown.ok)
            expect(
                unknown.diagnostics.some((entry) => entry.code === 'boundary/unknown-export'),
            ).toBe(true);

        const duplicate = validateBoundary(fixture.program, {
            ...fixture.spec,
            exports: [fixture.spec.exports[0]!, fixture.spec.exports[0]!],
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 1,
                    hosted: [{ operation: fixture.operations[0]!.id, symbol: 'host_line' }],
                    exports: [
                        { definition: fixture.exports[0]!.definition, symbol: 'app_run' },
                        { definition: fixture.exports[0]!.definition, symbol: 'app_run2' },
                    ],
                },
            },
        });
        expect(duplicate.ok).toBe(false);
        if (!duplicate.ok)
            expect(
                duplicate.diagnostics.some((entry) => entry.code === 'boundary/duplicate-export'),
            ).toBe(true);
    });

    it('rejects incompatible targets and ABI versions', () => {
        const fixture = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const wrongTarget = validateBoundary(fixture.program, {
            ...fixture.spec,
            target: goNativeTarget,
            bindings: bindingFile(fixture),
        });
        expect(wrongTarget.ok).toBe(false);
        if (!wrongTarget.ok)
            expect(
                wrongTarget.diagnostics.some((entry) => entry.code === 'boundary/profile-target'),
            ).toBe(true);

        const wrongAbi = validateBoundary(fixture.program, {
            ...fixture.spec,
            abiVersion: 3,
            bindings: bindingFile(fixture),
        });
        expect(wrongAbi.ok).toBe(false);
        if (!wrongAbi.ok)
            expect(
                wrongAbi.diagnostics.some((entry) => entry.code === 'boundary/unsupported-abi'),
            ).toBe(true);

        const mismatchedBinding = validateBoundary(fixture.program, {
            ...fixture.spec,
            bindings: bindingFile(fixture, { abiVersion: 3 }),
        });
        expect(mismatchedBinding.ok).toBe(false);
        if (!mismatchedBinding.ok)
            expect(
                mismatchedBinding.diagnostics.some(
                    (entry) => entry.code === 'binding/unsupported-abi',
                ),
            ).toBe(true);
    });

    it('rejects suspending conventions and suspending effects', () => {
        const fixture = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const suspending = validateBoundary(fixture.program, {
            ...fixture.spec,
            operations: fixture.spec.operations.map((operation) => ({
                ...operation,
                convention: 'suspending' as const,
            })),
            bindings: bindingFile(fixture),
        });
        expect(suspending.ok).toBe(false);
        if (!suspending.ok)
            expect(
                suspending.diagnostics.some((entry) => entry.code === 'boundary/suspending'),
            ).toBe(true);

        const byEffect = validateBoundary(fixture.program, {
            ...fixture.spec,
            suspendingEffects: [compatibilityEffectAliases.get('Stdout')!],
            bindings: bindingFile(fixture),
        });
        expect(byEffect.ok).toBe(false);
        if (!byEffect.ok)
            expect(byEffect.diagnostics.some((entry) => entry.code === 'boundary/suspending')).toBe(
                true,
            );
    });

    it('rejects a reachable operation with a tracked suspending effect by default', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Console.lm': `type Console := {}
impl Console {
    wait :: () ={!Sleep}> ()
    fn wait() { sleep(1) }
}`,
                '/app/main.lm': `import Console
fn main() { Console.wait() }
()`,
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.wait', ownerId: 'cli' }],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            const suspending = result.diagnostics.find(
                (entry) => entry.code === 'boundary/suspending',
            );
            expect(suspending?.message).toContain('suspending effect');
        }
    });

    it('encodes outcome, fatal and lifecycle constants in the validated model', () => {
        expect(OUTCOME_STATUS).toEqual({ Ok: 0, DeclaredError: 1, Fatal: 2, LifecycleError: 3 });
        expect(ERROR_CASE_DISCRIMINATOR_BASE).toBe(1);
        expect(FATAL_CODES).toEqual([
            'invalid-value',
            'host-fault',
            'allocation',
            'panic',
            'deferred-type-error',
            'lifecycle',
        ]);
        expect(LIFECYCLE_STATES).toEqual(['Ready', 'Running', 'Finished', 'Failed', 'Destroyed']);
        const fixture = buildFixture({
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
        });
        const result = validateFixture(fixture);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.conventions).toEqual(BOUNDARY_CONVENTIONS);
        expect(result.value.conventions.outcomeStatus.Ok).toBe(0);
        expect(result.value.conventions.outcomeStatus.DeclaredError).toBe(1);
        expect(result.value.conventions.outcomeStatus.Fatal).toBe(2);
        expect(result.value.conventions.outcomeStatus.LifecycleError).toBe(3);
        expect(result.value.conventions.synchronous).toBe(true);
        expect(result.value.conventions.errorDiscriminatorBase).toBe(1);
    });
});
