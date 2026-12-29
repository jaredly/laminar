import type { Expr } from '@/src/backend/imperative/code.ts';
import { layoutReportingDescriptor } from '@/src/reporting.ts';
import { usesHost } from '@/src/runtime-imports.ts';
import { importNode } from '../reachable.ts';
import type { GoFunction, Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { print } from './print.ts';

/** The `main` of a test program, which prints each entry's result, and what it calls. */
export function testProgram(
    low: GoLowering,
    dispatch: boolean | undefined,
): { main: GoFunction; tests: GoFunction[] } {
    const { program } = low.layouts;
    const { refs, use } = low.names;
    const { hostImports, pkg } = low.registry;
    const tests: GoFunction[] = [];
    const main: Statement[] = [];
    if (low.raisedAt !== undefined)
        low.registry.declareOnce(low.raisedAt, `var ${low.raisedAt} atomic.Value`, [
            importNode('sync/atomic'),
        ]);
    refs.within('main', () => {
        if (!dispatch) {
            for (const entry of program.entries)
                runEntry(low, entry, goText`result${main.length}`, main);
            return;
        }
        // Each entry is a function of its own, and the argument picks the one to run.
        hostImports.add('os');
        pkg('os');
        main.push('switch os.Args[1] {');
        program.entries.forEach((entry, i) => {
            const name = low.names.package.unique(`test_${i}`);
            const body: Statement[] = [];
            refs.within(name, () => runEntry(low, entry, 'result0', body));
            tests.push({ signature: goText`func ${name}()`, body });
            main.push(`case "${i}":`, `\t${use(name)}()`);
        });
        main.push('default:', '\tos.Exit(2)', '}');
    });
    return { main: { signature: 'func main()', body: main }, tests };
}

/** Run one entry and print what it returns. */
function runEntry(low: GoLowering, entry: string, v: Expr, body: Statement[]): void {
    const { use } = low.names;
    const { callCode, go } = low.code;
    const { imports, pkg } = low.registry;
    pkg('fmt');
    const c = low.layouts.code(entry);
    if (c.parameters.length) unsupported('Function entry requires an explicit host adapter');
    const call = callCode(entry, () => 'nil', low.names.noTask, []);
    body.push(printsValue(low.layouts, c.body.layout) ? go`${v} := ${call}` : call);
    // With host output on stdout, a record separator (U+001E) introduces each result.
    if (usesHost(imports)) body.push('fmt.Print("\\x1e")');
    print(low, v, c.body.layout, body);
    body.push('fmt.Println()');
    if (low.raisedAt !== undefined) {
        low.registry.hostImports.add('os').add('sync/atomic');
        pkg('os');
        pkg('sync/atomic');
        body.push(
            `if at, ok := ${use(low.raisedAt)}.Load().(string); ok {`,
            '\tos.Stderr.WriteString("laminar raised at " + at + "\\n")',
            '}',
        );
    }
}

/**
 * Whether printing a value reads it. Printing unit (including tuples made only of units) observes
 * no result storage: the entry runs for its effects without introducing a local.
 */
function printsValue(layouts: Layouts, id: string): boolean {
    const l = layouts.layout(id);
    if (layoutReportingDescriptor(l, layouts.descriptors)) return false;
    return l.kind === 'unit'
        ? false
        : l.kind === 'record'
          ? l.fields.some((f) => f.kind === 'value' && printsValue(layouts, f.layout))
          : true;
}
