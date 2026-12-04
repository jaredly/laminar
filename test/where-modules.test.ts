import { describe, expect, it } from 'bun:test';
import { checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { analyzeUnit } from '../src/frontend.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { SourceRegistry } from '../src/sources.ts';
import { pureMode, dualMode } from '../src/frontend/mode.ts';

const renderer = `type Render := []
impl Render {
 render :: (a) => String where [a.show : (a) => String]
 fn render(x) x.show()
}`;
const text = `type Text := String
impl Text { fn show(Text.(s)) s }`;
const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
for (const mode of ['pure', 'dual'] as const)
    describe(`where modules (${mode})`, () => {
        const check = (source: string, files: Record<string, string>, defer = false) =>
            checkProgram(root(source), {
                host: new MemoryModuleHost(files),
                mode,
                typeErrors: defer ? 'defer' : 'strict',
            });
        it('links evidence from a third module with aliases and function values', () => {
            const p = check(
                `import Render as R
import Text as T
{ let render = R.render
render(T.("third")) }`,
                { '/app/Render.lm': renderer, '/app/Text.lm': text },
            );
            expect(executeTypedProgram(p)).toBe('third');
        });
        it('uses exposed constrained functions with an imported type alias', () => {
            const p = check(
                `import Render exposing [render]
import Text as T
type Alias = T
fn use(x: Alias) render(x)
use(T.("alias"))`,
                { '/app/Render.lm': renderer, '/app/Text.lm': text },
            );
            expect(executeTypedProgram(p)).toBe('alias');
        });
        it('forwards an imported clause through another module interface', () => {
            const p = check(
                'import Forward exposing [render]\nimport Text\nrender(Text.("forwarded"))',
                {
                    '/app/Render.lm': renderer,
                    '/app/Text.lm': text,
                    '/app/Forward.lm': `import Render as R
type Forward := []
impl Forward {
 render :: (b) => String where [b.show : (b) => String]
 fn render(x) R.render(x)
}`,
                },
            );
            expect(executeTypedProgram(p)).toBe('forwarded');
        });
        it('orders local satisfying members for imported constrained calls and value uses', () => {
            for (const use of ['R.render(x)', '{ let render = R.render\n render(x) }']) {
                const p = check(
                    `import Render as R
fn run(x: Name) ${use}
type Name := String
impl Name { fn show(Name.(s)) s }
run(Name.("ordered"))`,
                    { '/app/Render.lm': renderer },
                );
                expect(executeTypedProgram(p)).toBe('ordered');
            }
        });
        it('retains nested constraints, nested types and diamond identities', () => {
            const p = check(
                `import Left as L
import Right as R
import Render
import Text
"\${Render.render(L.make("dia"))}\${Render.render(R.make("mond"))}"`,
                {
                    '/app/Render.lm': renderer,
                    '/app/Text.lm': `type Text := []
impl Text {
 type Name := String
 impl Name { fn show(Name.(s)) s }
 fn make(x) Name.(x)
}`,
                    '/app/Left.lm': `import Text as T
type Left := []
impl Left { fn make(x) T.make(x) }`,
                    '/app/Right.lm': `import Text as T
type Right := []
impl Right { fn make(x) T.make(x) }`,
                },
            );
            // The two diamond branches retain one canonical nested type identity.
            expect(executeTypedProgram(p)).toBe('diamond');
        });
        it('satisfies with public members of opaque types', () => {
            const p = check('import Render\nimport Text\nRender.render(Text.make("opaque"))', {
                '/app/Render.lm': renderer,
                '/app/Text.lm': `type opaque Text := String
impl Text { fn make(s) Text.(s)\n fn show(Text.(s)) s }`,
            });
            expect(executeTypedProgram(p)).toBe('opaque');
        });
        it('rejects private types mentioned only in a public clause', () => {
            expect(() =>
                check('import Api', {
                    '/app/Api.lm': `type Api := []
type Hidden := Int
impl Api {
 use :: (a) => Int where [a.get : (a) => Hidden]
 fn use(x) { let Hidden.(n) = x.get()\n n }
}`,
                }),
            ).toThrow('private');
        });
        it('preserves a recovered exported clause and traps at its original cause', () => {
            const p = check(
                'import Render\nimport Text\nRender.render(Text.("trap"))',
                {
                    '/app/Render.lm': renderer.replace(
                        'fn render(x) x.show()',
                        'fn render(x) missing(x)',
                    ),
                    '/app/Text.lm': text,
                },
                true,
            );
            try {
                executeTypedProgram(p);
                throw Error('expected trap');
            } catch (error) {
                const trap = error as {
                    code: string;
                    source: { file: string; span: { start: number } };
                };
                expect(trap.code).toBe('unbound-name');
                expect(trap.source.file).toBe('/app/Render.lm');
                expect(trap.source.span.start).toBe(
                    renderer
                        .replace('fn render(x) x.show()', 'fn render(x) missing(x)')
                        .indexOf('missing'),
                );
            }
        });
        it('retains nested evidence from an imported generic satisfying member', () => {
            const p = check(
                'import Render\nimport Box\nimport Text\nRender.render(Box.(Text.("nested")))',
                {
                    '/app/Render.lm': renderer,
                    '/app/Text.lm': text,
                    '/app/Box.lm': `type Box(a) := a
impl Box {
 show :: (Box(a)) => String where [a.show : (a) => String]
 fn show(Box.(x)) x.show()
}`,
                },
            );
            expect(executeTypedProgram(p)).toBe('nested');
        });
        it('keeps satisfying members private to their own module', () => {
            const api = `import Render
type Api := []
type Hidden := String
impl Hidden { fn show(Hidden.(s)) s }
impl Api { fn read() Render.render(Hidden.("private")) }`;
            expect(
                executeTypedProgram(
                    check('import Api\nApi.read()', {
                        '/app/Render.lm': renderer,
                        '/app/Api.lm': api,
                    }),
                ),
            ).toBe('private');
        });
        it('requires a satisfying member to be visible at the solving site', () => {
            expect(() =>
                check('import Render\nimport Facade\nRender.render(Facade.make())', {
                    '/app/Render.lm': renderer,
                    '/app/Text.lm': text,
                    '/app/Facade.lm': `import Text
type Facade := []
impl Facade { fn make() Text.("hidden member") }`,
                }),
            ).toThrow('has no member');
        });
        it('poisons an invalid exported clause and preserves its source cause', () => {
            const broken = renderer.replace('a.show : (a)', 'b.show : (b)');
            const p = check('import Render\nRender.render(1)', { '/app/Render.lm': broken }, true);
            try {
                executeTypedProgram(p);
                throw Error('expected trap');
            } catch (error) {
                const trap = error as { code: string; source: { file: string } };
                expect(trap.code).toBe('invalid-where-clause');
                expect(trap.source.file).toBe('/app/Render.lm');
            }
        });
        it('recovers mutual constrained definitions against their complete contracts', () => {
            const p = check(
                'import Api\nimport Text\nApi.first(Text.("recovered"), false)',
                {
                    '/app/Text.lm': text,
                    '/app/Api.lm': `type Api := []
impl Api {
 first :: (a, Bool) => String where [a.show : (a) => String]
 fn first(x, again) { if again then second(x, false) else x.show() }
 second :: (b, Bool) => String where [b.show : (b) => String]
 fn second(x, again) { if again then first(x, false) else 1 }
}`,
                },
                true,
            );
            expect(executeTypedProgram(p)).toBe('recovered');
        });
        it('defers unsatisfied imported requirements at their use', () => {
            const p = check(
                'import Render\nRender.render(1)',
                { '/app/Render.lm': renderer },
                true,
            );
            expect(() => executeTypedProgram(p)).toThrow('has no member');
        });
    });
it('single-file constrained programs need no module loader', () => {
    for (const policy of [pureMode, dualMode]) {
        const result = analyzeUnit(
            root(`render :: (a) => String where [a.show : (a) => String]
fn render(x) x.show()
${text}
render(Text.("local"))`),
            { sources: new SourceRegistry(), policy },
        );
        expect(result.diagnostics).toEqual([]);
    }
});
