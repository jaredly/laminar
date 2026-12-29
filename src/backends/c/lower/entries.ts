import type { Statement, TranslationUnit } from '../syntax.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import { usesHost } from '@/src/runtime-imports.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import { drop } from './ownership.ts';
import { print } from './print.ts';

/** The `main` of a test program, which prints each entry's result, and what it calls. */
export function testProgram(
    low: CLowering,
    dispatch: boolean | undefined,
): TranslationUnit['functions'] {
    const { program } = low.layouts;
    const { refs, use } = low.names;
    const functions: TranslationUnit['functions'] = [];
    if (low.raisedAt !== undefined)
        low.registry.declarations.push(
            new Declaration(low.raisedAt, `static const char *${low.raisedAt};`),
        );
    const main: Statement[] = [];
    if (dispatch) {
        // Each entry is a function of its own, and the argument picks the one to run.
        const cases: string[] = [];
        program.entries.forEach((entry, i) => {
            const name = low.names.package.unique(`test_${i}`);
            const body: Statement[] = [];
            refs.within(name, () => runEntry(low, entry, 'result0', body));
            functions.push({ name, signature: `static void ${name}(void)`, body });
            cases.push(`case ${i}: ${use(name)}(); break;`);
        });
        main.push('if (argc != 2) return 2;', {
            head: 'switch (strtol(argv[1], NULL, 10))',
            body: [...cases, 'default: return 2;'],
        });
    } else for (const entry of program.entries) runEntry(low, entry, `result${main.length}`, main);
    main.push({ head: cText`if (${use('live_contexts')} != 0)`, body: ['abort();'] }, 'return 0;');
    use('main'); // the program's only root; every other function is reached from it
    const parameters = dispatch ? 'int argc, char **argv' : 'void';
    functions.push({
        name: 'main',
        signature: `int main(${parameters})`,
        body: main,
    });
    return functions;
}

/** Run one entry, print what it returns and drop it. */
function runEntry(low: CLowering, entry: string, v: string, body: Statement[]): void {
    const { codes, type, use } = low.names;
    const c = low.layouts.program.code.find((c) => c.id === entry)!;
    if (c.parameters.length) unsupported('Function entry requires an explicit host adapter');
    body.push(`${type(c.body.layout)} ${v} = ${use(codes.get(entry)!)}(NULL);`, `(void)${v};`);
    // With host output on stdout, a record separator (U+001E) introduces each result.
    if (usesHost(low.registry.imports)) body.push("putchar('\\x1e');");
    print(low, v, c.body.layout, body);
    body.push("putchar('\\n');");
    if (low.raisedAt !== undefined) {
        const at = use(low.raisedAt);
        body.push(`if (${at}) fprintf(stderr, "laminar raised at %s\\n", ${at});`);
    }
    drop(low, { expression: v, layout: c.body.layout }, body);
}
