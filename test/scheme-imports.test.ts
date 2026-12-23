// A body imports the published schemes it uses, when it first uses them, and no others
// (docs/plans/shared-published-schemes-plan.md, Phase 4).
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { FlatItem, Linear, TypeDecl } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { Group, Inferencer } from '../src/frontend/infer.ts';
import { TypeDiagnostic, type Scheme } from '../src/frontend/types.ts';
import { analyzeProgram, MemoryModuleHost } from './module-check.ts';

const item = (source: string): FlatItem => {
    const parsed = grammar.parse<FlatItem>('FileItem', readLines(source).nodes[0]!);
    if (parsed.type === 'failure') throw Error('Syntax');
    return parsed.value;
};
const fn = (source: string) => item(source) as Linear & { type: 'fn' };

/** A table that notes each scheme read from it, which is what importing one does, and does once. */
class Counted extends Map<string, Scheme> {
    readonly read: string[] = [];
    override get(name: string): Scheme | undefined {
        this.read.push(name);
        return super.get(name);
    }
}

/** A checker with `count` of each: identity functions `f0`.. and types `T0 := [A(Int), B]`... */
const publishing = (count: number): Checker => {
    const checker = new Checker();
    for (let i = 0; i < count; i++) {
        checker.define(fn(`fn f${i}(x) { x }`));
        checker.addType(item(`type T${i} := [A(Int), B]`) as TypeDecl);
    }
    return checker;
};

/** Check `sources` as one group against what `checker` has published, counting what is imported. */
function check(checker: Checker, ...sources: string[]) {
    const values = new Counted(checker.definitions),
        constructors = new Counted(checker.checkedInterface.constructors);
    const group = new Group({ values, constructors, types: checker.typeDefinitions });
    // Making the tables read from neither.
    values.read.length = constructors.read.length = 0;
    const bodies = sources.map((source) => {
        const ast = fn(source);
        return { inferencer: new Inferencer(group, { id: `unit/definition/${ast.name}` }), ast };
    });
    let error: TypeDiagnostic | undefined,
        elaborations: Elaboration[] = [];
    try {
        elaborations = Inferencer.inferGroup(group, bodies).members.map((m) => m.elaboration);
    } catch (e) {
        if (!(e instanceof TypeDiagnostic)) throw e;
        error = e;
    }
    return { values: values.read, constructors: constructors.read, elaborations, error };
}
const globals = (elaboration: Elaboration) =>
    elaboration.bindings.filter((b) => b.kind === 'global').map((b) => b.name);

describe('importing published schemes', () => {
    // The counts are the same however many are in scope.
    for (const count of [5, 100]) {
        it(`imports the two globals a body uses, of ${count}`, () => {
            const found = check(publishing(count), 'fn main(x) { f1(f3(f1(x))) }');
            expect(found.error).toBeUndefined();
            expect(found.values.sort()).toEqual(['f1', 'f3']);
            expect(found.constructors).toEqual([]);
            expect(globals(found.elaborations[0]!).sort()).toEqual(['f1', 'f3', 'main']);
        });
        it(`imports the constructors a body builds and matches, of ${count} types`, () => {
            const found = check(
                publishing(count),
                'fn main(x) {\n match x {\n  T2.A(n) -> T4.A(n)\n  T2.B -> T4.B\n }\n}',
            );
            expect(found.error).toBeUndefined();
            expect(found.constructors.sort()).toEqual(['T2/A', 'T2/B', 'T4/A', 'T4/B']);
            expect(found.values).toEqual([]);
        });
    }

    it('imports a scheme once for all the members of a group, each of which lists it', () => {
        const found = check(
            publishing(5),
            'fn even(n) { if true { f1(n) } else { odd(f2(n)) } }',
            'fn odd(n) { if true { f1(n) } else { even(n) } }',
        );
        expect(found.error).toBeUndefined();
        expect(found.values.sort()).toEqual(['f1', 'f2']);
        // A member lists another only if it uses it, as it does any global.
        expect(found.elaborations.map((e) => globals(e).sort())).toEqual([
            ['even', 'f1', 'f2', 'odd'],
            ['even', 'f1', 'odd'],
        ]);
        const alone = check(publishing(5), 'fn even(n) { f1(n) }', 'fn odd(n) { even(n) }');
        expect(alone.elaborations.map((e) => globals(e).sort())).toEqual([
            ['even', 'f1'],
            ['even', 'odd'],
        ]);
    });

    it('imports nothing to say that a name is unbound', () => {
        const found = check(publishing(12), 'fn main(x) { f19(x) }');
        expect(found.error?.code).toBe('unbound-name');
        expect(found.error?.message).toContain('Did you mean f1?');
        // The name is asked for and is not there, and the others are only listed.
        expect(found.values).toEqual(['f19']);
    });

    it('lists one binding for a global first used in a closure, or in a path that is left', () => {
        for (const body of [
            '{\n let g = fn (y) f1(y)\n let z = g(x)\n f1(z)\n}',
            '{\n if true { f1(x) } else { f1(x) }\n}',
            '{\n let y = try {\n  let z = f1(x)\n  throw Gone(z)\n } catch {\n  Gone(z) -> z\n }\n f1(y)\n}',
        ]) {
            const found = check(publishing(5), `fn main(x) ${body}`);
            expect(found.error?.message).toBeUndefined();
            expect(found.values.filter((name) => name === 'f1')).toHaveLength(1);
            const [elaboration] = found.elaborations;
            const [used, ...others] = elaboration!.bindings.filter((b) => b.name === 'f1');
            expect(others).toEqual([]);
            expect(elaboration!.uses.some((u) => u.binding === used!.id)).toBe(true);
        }
    });
});

it('lists no global that a check looks up without using', () => {
    // The member that meets a `where` clause is evidence for the call, which names no binding.
    const { diagnostics, elaborations } = analyzeProgram(
        {
            id: 'main.lm',
            path: 'main.lm',
            text: `type N := Int
impl N {
    fn show(n) { "n" }
}
label :: (a) => String where [a.show : (a) => String]
fn label(a) { a.show() }
fn main() { label(N.(1)) }
`,
        },
        { host: new MemoryModuleHost({}) },
    );
    expect(diagnostics).toEqual([]);
    const main = elaborations.filter(isElaboration).find((e) => e.id.endsWith('main'))!;
    const evidence = main.instantiations.flatMap((i) => i.evidence ?? []);
    expect(evidence.map((e) => e.definition.endsWith('N.show'))).toEqual([true]);
    const listed = main.bindings.filter((b) => b.kind === 'global');
    expect(listed.map((b) => b.definition!.replace(/.*%40/, ''))).toEqual(['main', 'label']);
});
