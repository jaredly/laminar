// Characterization of `analyzeProgram` behavior that the module-check split (docs/done/
// break-up-analyze-program.md, phase 1) must keep. Each test pins what the code does today.
import { describe, expect, it } from 'bun:test';
import { analyzeProgram, checkProgramTests, MemoryModuleHost } from './module-check.ts';
import { CompileError } from './backend/checked-source.ts';
import { settleRejection } from '../src/frontend/unit-check.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import type { SourceOptions } from '../src/check-options.ts';
import type { Diagnostic } from '../src/diagnostics.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });

function run(text: string, files: Record<string, string> = {}, options: SourceOptions = {}) {
    return analyzeProgram(root(text), { host: new MemoryModuleHost(files), ...options });
}

/** The error a check throws, which must be a `CompileError`. */
function thrown(action: () => unknown): CompileError {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        return error as CompileError;
    }
    throw new Error('expected the check to throw');
}

function interfaceOf(checked: ReturnType<typeof run>, path: string) {
    const found = [...checked.interfaces.values()].find((iface) => iface.source.path === path);
    if (!found) throw new Error(`no interface for ${path}`);
    return found;
}

const other = 'type Other := Int\n';
const clash = 'import Other\ntype Other := Bool\n';
// Its `unknown-effect` is unrecoverable, so checking it throws and it publishes no interface.
const unknownEffect = 'f :: () ={!Nope}> Int\nfn f() { 1 }\n';

describe("an unavailable dependency hides a unit's import errors (fact 5)", () => {
    it('strict: a dependency whose imports conflict publishes nothing, so the importer reports nothing', () => {
        // Dep's own import conflict is what is reported; root's identical conflict is dropped.
        const dep = `import Other\ntype Dep := Int\ntype Other := Bool\n`;
        const error = thrown(() =>
            run('import Dep\nimport Other\ntype Other := Bool\n1', {
                '/app/Dep.lm': dep,
                '/app/Other.lm': other,
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toEqual(['import-conflict']);
        expect(error.diagnostics[0]!.primary?.sourceId).toBe('/app/Dep.lm');
    });

    it('strict control: without the failed dependency, the same conflict is reported in the importer', () => {
        const error = thrown(() => run(clash, { '/app/Other.lm': other }));
        expect(error.diagnostics.map((d) => [d.code, d.primary?.sourceId])).toEqual([
            ['import-conflict', '/app/main.lm'],
        ]);
    });

    it('deferred: a dependency that throws publishes no interface, so the importer reports only the throw', () => {
        const error = thrown(() =>
            run(
                'import Dep\nimport Other\ntype Other := Bool\n1',
                {
                    '/app/Dep.lm': `type Dep := Int\n${unknownEffect}`,
                    '/app/Other.lm': other,
                },
                { typeErrors: 'defer' },
            ),
        );
        expect(error.diagnostics.map((d) => [d.code, d.primary?.sourceId])).toEqual([
            ['unknown-effect', '/app/Dep.lm'],
        ]);
    });
});

describe('deferral keeps import errors before the thrown ones (fact 6)', () => {
    const source = `import Other\ntype Other := Bool\n${unknownEffect}1`;

    it('deferred: the import conflict precedes the unrecoverable error that is thrown', () => {
        const error = thrown(() =>
            run(source, { '/app/Other.lm': other }, { typeErrors: 'defer' }),
        );
        expect(error.diagnostics.map((d) => d.code)).toEqual(['import-conflict', 'unknown-effect']);
        expect(error.diagnostics.map((d) => d.primary?.span.start)).toEqual([0, 42]);
    });

    it('strict: the same unit reports only the import conflict, since its body is never checked', () => {
        const error = thrown(() => run(source, { '/app/Other.lm': other }));
        expect(error.diagnostics.map((d) => d.code)).toEqual(['import-conflict']);
    });
});

describe('withdrawing a leaking type makes another export leak (deferred and strict)', () => {
    // `Mid` is public and its backing exposes the private `Hidden`. `get` takes `Mid`, which is
    // reachable only while `Mid` is published, so withdrawing `Mid` makes `get` leak too.
    const mod = `type Mod := Int
type Hidden := Int
impl Mod {
    type Mid := {h: Hidden}
    fn get(m: Mid) { m }
}
`;

    it('deferred: both paths are withdrawn, with one diagnostic and a single onTypeErrors call', () => {
        const reports: CompileError[] = [];
        const checked = run(
            'import Mod\n1',
            { '/app/Mod.lm': mod },
            {
                typeErrors: 'defer',
                onTypeErrors: (error) => reports.push(error),
            },
        );
        const iface = interfaceOf(checked, '/app/Mod.lm');
        expect([...iface.exports.keys()]).toEqual(['']);
        expect([...iface.poisoned.keys()]).toEqual(['Mid', 'get']);
        const leak = iface.poisoned.get('Mid')!;
        expect(leak.code).toBe('private-type-leak');
        expect(leak.message).toBe('Public `Mod.Mid` exposes private nominal type `Hidden`');
        // `get` is withdrawn for the same cause, which is `Mid`'s diagnostic, not its own.
        expect(iface.poisoned.get('get')).toEqual(leak);
        expect(reports).toHaveLength(1);
        expect(reports[0]!.diagnostics.map((d) => d.code)).toEqual(['private-type-leak']);
    });

    it('strict: the first leak throws, and nothing about the second is reported', () => {
        const error = thrown(() => run('import Mod\n1', { '/app/Mod.lm': mod }));
        expect(error.diagnostics.map((d) => [d.code, d.primary?.sourceId])).toEqual([
            ['private-type-leak', '/app/Mod.lm'],
        ]);
    });
});

describe('schemaMembers', () => {
    it('maps a public alias to the schema member of the type it names', () => {
        const settings = `type Settings := {title: String}
impl Settings {
    derive schema
    alias Alias = Settings
}
`;
        const checked = run('import Settings\n1', { '/app/Settings.lm': settings });
        const members = interfaceOf(checked, '/app/Settings.lm').schemaMembers;
        const schema = declarationIdentity('/app/Settings.lm', ['Settings', 'schema']);
        expect(members.size).toBe(2);
        expect(members.get(declarationIdentity('/app/Settings.lm', ['Settings']))).toBe(schema);
        expect(members.get(declarationIdentity('/app/Settings.lm', ['Settings', 'Alias']))).toBe(
            schema,
        );
    });

    it('maps an opaque type to its own schema member, with an abstract capability', () => {
        const token = `type opaque Token := {title: String}
impl Token {
    derive schema
}
type opaque Plain := Int
`;
        const checked = run('import Token\n1', { '/app/Token.lm': token });
        const iface = interfaceOf(checked, '/app/Token.lm');
        const type = declarationIdentity('/app/Token.lm', ['Token']);
        expect(iface.schemaMembers).toEqual(
            new Map([[type, declarationIdentity('/app/Token.lm', ['Token', 'schema'])]]),
        );
        const definition = iface.checked.types.get(type)!;
        expect(definition).toMatchObject({ kind: 'abstract', opaque: true });
        expect(definition.kind === 'abstract' && definition.capabilities.schema).toBe(true);
        expect(iface.schemaMembers.has(declarationIdentity('/app/Token.lm', ['Plain']))).toBe(
            false,
        );
    });
});

describe('rootScope', () => {
    const contract = 'type Contract := Int\nimpl Contract { fn helper() { 1 } }\n';
    const files = {
        '/app/Other.lm': 'type Other := Int\nimpl Other { fn helper() { 1 } }\n',
        '/app/Contract.lm': contract,
    };
    const contractSource = { id: '/app/Contract.lm', path: '/app/Contract.lm', text: contract };

    it('leaves out names from a compiler-only import, and keeps ordinary imports', () => {
        const checked = run('import Other\n1', files, {
            rootImports: [{ source: contractSource, alias: 'Contract' }],
        });
        expect([...checked.rootScope.types.keys()]).toEqual(['Other']);
        expect([...checked.rootScope.values.keys()]).toEqual(['Other.helper']);
    });

    it('control: the same module, imported as an ordinary import, is in scope', () => {
        const checked = run('import Contract\n1', files);
        expect([...checked.rootScope.types.keys()]).toEqual(['Contract']);
        expect([...checked.rootScope.values.keys()]).toEqual(['Contract.helper']);
    });
});

describe("rejects blocks see the file's own names, imports and built-ins", () => {
    const passes = (text: string, files: Record<string, string> = {}) =>
        checkProgramTests(root(text), { host: new MemoryModuleHost(files) }).map((test) => {
            const failure = 'failure' in test ? test.failure : undefined;
            return failure ? failure.code : 'pass';
        });

    it('uses a name the file defines', () => {
        expect(
            passes('fn helper(x: Int) { x }\nrejects "type-mismatch" {\n    { helper("a") }\n}'),
        ).toEqual(['pass']);
    });

    it('uses an imported name, and a wrong use is accepted, which shows the name was bound', () => {
        const module = {
            '/app/Other.lm': 'type Other := Int\nimpl Other { fn pick(x: Int) { x } }',
        };
        expect(
            passes('import Other\nrejects "type-mismatch" {\n    { Other.pick("a") }\n}', module),
        ).toEqual(['pass']);
        expect(
            passes('import Other\nrejects "type-mismatch" {\n    { Other.pick(1) }\n}', module),
        ).toEqual(['accepted']);
    });

    it('uses a built-in name at its built-in type, so the built-in keeps its plain name', () => {
        expect(passes('rejects "mode-mismatch" {\n    { fst(1) }\n}')).toEqual(['pass']);
        expect(passes('rejects "type-mismatch" {\n    { fst(1) }\n}')).toEqual(['wrong-code']);
    });

    it('redefining a built-in inside a block is refused by the checker as duplicate-definition', () => {
        // Recorded for phase 1: the phase plan says a block "may redefine a built-in". Today the
        // checker reports the redefinition, so the block fails with the wrong code.
        const [test] = checkProgramTests(
            root('rejects "type-mismatch" {\n    fn fst(x) { 1 + "a" }\n}'),
            { host: new MemoryModuleHost({}) },
        );
        const failure = 'failure' in test! ? test.failure : undefined;
        expect(failure?.code).toBe('wrong-code');
        expect(failure?.message).toContain('duplicate-definition: Definition fst already exists');
    });
});

describe('elaborateSignature changes no later result', () => {
    const text = `fn helper(x: Int) { x }
rejects "type-mismatch" {
    { helper("a") }
}
rejects "type-mismatch" {
    { signatureOf + 1 }
}
`;
    /** Each `rejects` block of the program, settled, as a failure code or `pass`. */
    function settled(elaborate: boolean) {
        const checked = run(text);
        if (elaborate) checked.root.elaborateSignature('(Int) => Int');
        return {
            blocks: checked.root.tests.map((test) => {
                if (!('rejects' in test)) throw new Error('expected only rejects blocks');
                const result = settleRejection(
                    text,
                    test.rejects,
                    test.checker,
                    test.outer,
                    test.scope,
                    test.transform,
                );
                return result.failure ? result.failure.code : 'pass';
            }),
            values: [...checked.root.interface.values.keys()],
        };
    }

    it('gives the same settled blocks and interface after the signature is elaborated', () => {
        const before = settled(false);
        expect(before.blocks).toEqual(['pass', 'wrong-code']);
        expect(settled(true)).toEqual(before);
    });
});

describe('a leak marks only a type that the leaking file declares', () => {
    // `Token.leak` exposes the private `Hidden` of Token. Withdrawn exports stay in the published
    // values, so `Use` can call `leak` on a `Token`, and its own `Hidden` is a different type.
    const token = `type Hidden := String
type opaque Token := Hidden
impl Token {
    fn make(text) { wrap(text) }
    fn leak(token) { let Token.(Hidden.(text)) = token
        Hidden.(text) }
}
fn wrap(text) { Token.(Hidden.(text)) }
`;
    const leakOf = (diagnostics: Diagnostic[], message: string) =>
        diagnostics.find((d) => d.message === message)!;

    it('deferred: a leak of another file gets no declared-here mark, though this file declares the name', () => {
        const checked = run(
            'import Use\n1',
            {
                '/app/Token.lm': token,
                '/app/Use.lm':
                    'import Token as T\ntype Hidden := Int\ntype Use := Int\nimpl Use { fn go(t: T) { t.leak() } }\n',
            },
            { typeErrors: 'defer' },
        );
        const leak = leakOf(
            checked.diagnostics,
            'Public `Use.go` exposes private nominal type `Hidden`',
        );
        expect(leak.related.map((r) => [r.sourceId, r.label])).toEqual([
            ['/app/main.lm', 'imported here'],
        ]);
    });

    it('deferred: a leak of a type this file declares is marked in this file', () => {
        const checked = run(
            'import Use\n1',
            {
                '/app/Use.lm':
                    'type Hidden := Int\ntype Use := Int\nimpl Use { fn go(h: Hidden) { h } }\n',
            },
            { typeErrors: 'defer' },
        );
        const leak = leakOf(
            checked.diagnostics,
            'Public `Use.go` exposes private nominal type `Hidden`',
        );
        expect(leak.related.map((r) => [r.sourceId, r.label])).toEqual([
            ['/app/Use.lm', 'private nominal type declared here'],
            ['/app/main.lm', 'imported here'],
        ]);
    });
});

describe('a module with more errors than one report shows', () => {
    const leaking = (name: string, count: number) =>
        [
            `type ${name} := Int`,
            'type Hidden := Int',
            `impl ${name} {`,
            ...Array.from({ length: count }, (_, i) => `    fn f${i}(h: Hidden) { h }`),
            '}\n',
        ].join('\n');
    const leaks = (name: string, count: number) =>
        Array.from(
            { length: count },
            (_, i) => `Public \`${name}.f${i}\` exposes private nominal type \`Hidden\``,
        );
    const two = (a: number, b: number) => ({
        '/app/A.lm': leaking('A', a),
        '/app/B.lm': leaking('B', b),
    });

    it.each([
        [25, 3, leaks('A', 20)],
        [3, 25, [...leaks('A', 3), ...leaks('B', 17)]],
    ])('strict: %i and %i leaks keep the first 20, and count the other 8', (a, b, kept) => {
        const error = thrown(() => run('import A\nimport B\n1', two(a, b)));
        expect(error.diagnostics.map((d) => d.message)).toEqual(kept);
        expect(error.omitted).toBe(8);
        expect(error.message).toBe(kept[0]!);
    });

    it('deferred: every leak is a diagnostic of the program, and one report counts the rest', () => {
        const reports: CompileError[] = [];
        const checked = run('import A\nimport B\n1', two(25, 3), {
            typeErrors: 'defer',
            onTypeErrors: (error) => reports.push(error),
        });
        expect(checked.diagnostics.map((d) => d.message)).toEqual([
            ...leaks('A', 25),
            ...leaks('B', 3),
        ]);
        expect(reports.map((error) => [error.diagnostics.length, error.omitted])).toEqual([
            [20, 8],
        ]);
    });

    it('strict: inferred exports are counted the same way, and name types as the file does', () => {
        const lib = [
            'import Dep as D',
            'type Lib := D',
            'impl Lib {',
            ...Array.from({ length: 21 }, (_, i) => `    fn g${i}(x: D) { x }`),
            '}\n',
        ].join('\n');
        const error = thrown(() =>
            run(
                'import Lib\n1',
                { '/app/Dep.lm': 'type Dep := Int\n', '/app/Lib.lm': lib },
                { published: true },
            ),
        );
        expect(error.diagnostics).toHaveLength(20);
        expect(error.omitted).toBe(1);
        expect(error.diagnostics[0]).toMatchObject({
            code: 'inferred-export',
            message: 'Published `Lib.g0` is not fully specified: it has no signature',
            help: ['write the signature `g0 :: (D) ={![]}> D`'],
        });
    });
});

describe('a unit that cannot be keyed', () => {
    it('leaves the units that import it unkeyed, and no other', () => {
        const checked = run(
            'import Mid\nimport Other\nMid.get()',
            {
                '/app/Other.lm': other,
                // The import conflict leaves `Bad` without a key.
                '/app/Bad.lm':
                    'import Other\ntype Bad := Int\ntype Other := Bool\nimpl Bad { fn get() { 1 } }\n',
                '/app/Mid.lm': 'import Bad\ntype Mid := Int\nimpl Mid { fn get() { Bad.get() } }\n',
            },
            { typeErrors: 'defer', session: sessionOf(new ItemCache()) },
        );
        expect(
            [...checked.analyses].map(([unit, analysis]) => [
                unit.source.path,
                analysis.published !== undefined,
            ]),
        ).toEqual([
            ['/app/Other.lm', true],
            ['/app/Bad.lm', false],
            ['/app/Mid.lm', false],
            ['/app/main.lm', false],
        ]);
    });
});
