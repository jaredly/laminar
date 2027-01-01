/** The program of a platform application: a graph of functions that each instance has for itself. */
import type { GoFile, GoFunction, Statement } from '../syntax.ts';
import { hotImports, hotName, hotTable } from './hot.ts';
import type { GoLowering } from './module.ts';

/** What a panic of any version of the program says of itself. */
const hotPanicInfo: GoFunction = {
    signature: 'func lmBoundaryPanicInfo(value any) (string, string)',
    shared: true,
    body: [
        'if failure, ok := value.(interface{ HotFailure() (string, string) }); ok {',
        '\treturn failure.HotFailure()',
        '}',
        'return "panic", "host or runtime panic"',
    ],
};

const panicInfo: GoFunction = {
    signature: 'func lmBoundaryPanicInfo(value any) (string, string)',
    shared: true,
    uses: ['lmBoundaryFailure', 'laminarDiagnostic'],
    body: [
        'switch v := value.(type) {',
        'case lmBoundaryFailure:',
        '\treturn v.code, v.message',
        'case laminarDiagnostic:',
        '\treturn "deferred-type-error", v.message',
        'default:',
        '\treturn "panic", "host or runtime panic"',
        '}',
    ],
};

/**
 * The file of a platform application, without what none of `entries` reaches. Those are the names
 * of the functions that the bindings call.
 */
export function instanceProgram(
    low: GoLowering,
    packageName: string,
    functions: GoFunction[],
    entries: readonly string[],
): GoFile {
    const live = low.registry.finish(
        {
            packageName,
            imports: ['context', 'fmt', 'math', 'math/bits', 'strconv', 'strings', 'unicode/utf8'],
            functions: [...functions, low.hot ? hotPanicInfo : panicInfo],
        },
        [...entries, 'lmBoundaryPanicInfo'],
    );
    return bindInstance(low, live, new Set(entries));
}

/**
 * Bind the executable graph once per instance. Forward function variables support
 * recursion and first-class functions naturally capture this instance; no goroutine
 * identifier or process-global current host is needed. A `shared` function needs no instance.
 *
 * With hot reload the host also starts the instance's table with these functions, and a module
 * is a function that makes its own for an instance and gives their table.
 */
function bindInstance(low: GoLowering, live: GoFile, exported: ReadonlySet<string>): GoFile {
    const parts = live
        .functions!.filter((f) => !f.shared)
        .map((f) => {
            const match = /^func ([A-Za-z_]\w*)([\s\S]*)$/.exec(f.signature)!;
            return { name: match[1]!, suffix: match[2]!, body: f.body };
        });
    const entries = parts.filter((f) => exported.has(f.name));
    const bound: Statement[] = [
        ...parts.map((f) => `var ${f.name} func${f.suffix}`),
        ...parts.map((f) => ({
            head: `${f.name} = func${f.suffix}`,
            body: f.body,
        })),
    ];
    const { hot } = low;
    const table = hot && hotTable(low, new Set(parts.map((f) => f.name)));
    const imports = [...live.imports!, ...(hot ? hotImports(hot) : [])];
    if (hot?.version.module) {
        // The host has the entries, whose calls come here through the table.
        const signature = `func LmHotModule(instance *${
            hot.packageName
        }.Instance, hot *${hotName(hot, 'HotInstance')}) []unsafe.Pointer`;
        const body = [...bound, ...entries.map((f) => `_ = ${f.name}`), `return ${table}`];
        return {
            ...live,
            packageName: 'main',
            imports,
            functions: [
                ...live.functions!.filter((f) => f.shared && f !== hotPanicInfo),
                { signature, body },
                { signature: 'func main()', body: [] },
            ],
        };
    }
    return {
        ...live,
        imports,
        declarations: [
            ...live.declarations!,
            `type lmBoundaryProgram struct {\n${entries.map((f) => `\t${f.name} func${f.suffix}`).join('\n')}\n}`,
        ],
        functions: [
            ...live.functions!.filter((f) => f.shared),
            {
                signature: 'func lmBoundaryNewProgram(instance *Instance) *lmBoundaryProgram',
                body: [
                    ...(hot ? ['hot := hotNew(instance)'] : []),
                    ...bound,
                    ...(hot ? [`hotStart(hot, ${table})`] : []),
                    `return &lmBoundaryProgram{${entries
                        .map((f) => `${f.name}:${f.name}`)
                        .join(', ')}}`,
                ],
            },
        ],
    };
}
