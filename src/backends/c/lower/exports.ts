import type { SemanticType } from '@/src/frontend/elaborated.ts';
import { spellNominal } from '@/src/concrete-ir/layout-definitions.ts';
import { decodeDeclarationIdentity, defaultSourceId } from '@/src/frontend/identity.ts';
import { stringType } from '../strings.ts';
import { identifier, type Statement, type TranslationUnit } from '../syntax.ts';
import type { Constant } from './constants.ts';
import { isDirect } from './equality.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { CExport, CLowering } from './module.ts';
import { drop, duplicate, reaches } from './ownership.ts';

/** How a host passes each scalar the C ABI takes by value. */
const byValue = {
    i64: 'int64_t',
    char: 'uint32_t',
    f64: 'double',
    u8: 'uint8_t',
    u32: 'uint32_t',
    u64: 'uint64_t',
    bool: '_Bool',
} as const;

/** The public functions made so far, and the header that describes them to a host. */
type Library = {
    readonly header: string[];
    readonly functions: TranslationUnit['functions'];
    readonly symbols: Set<string>;
    /** The host's name for each layout it holds behind a pointer. */
    readonly handles: Map<string, string>;
};

/**
 * Host ABI. Float and Bool pass by value; unit is omitted. A String argument is
 * a borrowed (bytes, length) pair that is copied; a String result is an owned
 * length-delimited `laminar_string *`, read with `laminar_string_data/length`
 * and freed with `laminar_string_free`. Any other value is an opaque owned
 * handle: passing it to an export transfers ownership, and `laminar_drop_<T>`
 * disposes of one the host keeps.
 *
 * Everything a host export mentions is a root: this code has no owner.
 */
export function libraryExports(
    low: CLowering,
    exports: readonly CExport[],
    constants: ReadonlyMap<string, Constant>,
): { header: string[]; functions: TranslationUnit['functions'] } {
    const { use } = low.names;
    const { cc } = low.code;
    const library: Library = {
        header: [
            '#include <stddef.h>',
            '#include <stdbool.h>',
            '#include <errno.h>',
            '#include <stdint.h>',
            '/* Live Laminar heap cells; zero once every result has been released. */',
            'size_t laminar_live_allocations(void);',
        ],
        functions: [
            {
                signature: 'size_t laminar_live_allocations(void)',
                body: [cc`return ${use('live_contexts')};`],
            },
        ],
        symbols: new Set(),
        handles: new Map(),
    };
    if (low.layouts.program.layouts.some((l) => l.kind === 'string')) exportStrings(low, library);
    for (const e of exports) addExport(low, library, e, constants);
    return library;
}

function exportStrings(low: CLowering, { header, functions }: Library): void {
    const { use } = low.names;
    const { cc } = low.code;
    header.push(
        'typedef struct laminar_string laminar_string;',
        '/* The empty string is NULL; both accessors accept it. */',
        'const char *laminar_string_data(const laminar_string *s);',
        'size_t laminar_string_length(const laminar_string *s);',
        'void laminar_string_free(laminar_string *s);',
    );
    functions.push(
        {
            signature: `const char *laminar_string_data(const ${stringType} *s)`,
            body: ['return s ? (const char *)s->bytes : "";'],
        },
        {
            signature: `size_t laminar_string_length(const ${stringType} *s)`,
            body: ['return s ? s->length : 0;'],
        },
        {
            signature: `void laminar_string_free(${stringType} *s)`,
            body: [cc`${use('string_drop')}(s);`],
        },
    );
}

function claim({ symbols }: Library, symbol: string): string {
    identifier(symbol);
    if (symbols.has(symbol)) unsupported(`Duplicate host symbol ${symbol}`);
    symbols.add(symbol);
    return symbol;
}

/** A semantic type as part of a C name. `other` names what has no name of its own. */
function describe(t: SemanticType, other: () => string): string {
    if (t.tag === 'con') {
        const args = t.args.map((arg) => describe(arg, other));
        const nominal = t.name;
        const declaration = decodeDeclarationIdentity(nominal);
        let name = nominal;
        if (declaration?.sourceId === defaultSourceId)
            // A source checked on its own has no other module to tell apart.
            name = declaration.path.join('_');
        else if (declaration) {
            // Keep readable declaration paths while distinct modules retain distinct handles.
            // A fixed-width identity digest avoids exposing canonical host paths in the ABI.
            let hash = 14695981039346656037n;
            for (const char of declaration.sourceId)
                hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n);
            name = `${declaration.path.join('_')}_${hash.toString(16).padStart(16, '0')}`;
        }
        return spellNominal(name, args).join('_');
    }
    if (t.tag === 'tuple') return ['Tuple', ...t.items.map((i) => describe(i, other))].join('_');
    return other();
}

/**
 * The host's struct for a layout, and the function that disposes of one, declared on first use.
 * Handle names come from the semantic type, so they are stable and readable.
 */
function handle(low: CLowering, library: Library, id: string): string {
    const { type, use } = low.names;
    const { cc } = low.code;
    const existing = library.handles.get(id);
    if (existing) return existing;
    const origin = low.layouts.layout(id).origin;
    const readable = origin.kind === 'data' ? describe(origin.type, () => type(id)) : type(id);
    // A nested type has dots in its name, as in `G.R`.
    const spelled = readable.replace(/[^A-Za-z0-9_]/g, '_');
    const name = claim(library, `laminar_${spelled}`);
    library.handles.set(id, name);
    const dropName = claim(library, `laminar_drop_${spelled}`);
    library.header.push(`typedef struct ${name} ${name};`, `void ${dropName}(${name} *handle);`);
    const body: Statement[] = [`${type(id)} *cell = (${type(id)} *)(void *)handle;`];
    drop(low, { expression: '*cell', layout: id }, body);
    body.push(cc`${use('release_context')}(cell);`);
    low.registry.declarations.push(`struct ${name};`);
    library.functions.push({ signature: `void ${dropName}(struct ${name} *handle)`, body });
    return name;
}

function hostKind(layouts: Layouts, id: string) {
    const l = layouts.layout(id);
    if (l.fields.some((f) => f.name === 'restore'))
        return unsupported('Lens values need a host borrow contract');
    return l.kind;
}

/** A parameter list as the function defines it, and as the header declares it. */
type Spelled = { own: string; host: string };

/** A public function that converts its arguments, calls the entry, and converts the result. */
function addExport(
    low: CLowering,
    library: Library,
    e: CExport,
    constants: ReadonlyMap<string, Constant>,
): void {
    const { program } = low.layouts;
    const code = program.code.find((c) => c.id === program.entries[e.entry])!;
    const parameters: Spelled[] = [];
    const body: Statement[] = [];
    const args: string[] = [];
    code.parameters.forEach((p, n) => {
        if (p.lensPlace) unsupported('Lens parameters need a host borrow contract');
        args.push(argument(low, library, p.layout, n, parameters, body));
    });
    const call = callEntry(low, code, args, constants, body);
    const returns = giveResult(low, library, code.body.layout, call, body);
    const symbol = claim(library, e.symbol);
    const declare = (which: keyof Spelled) => {
        const r = returns[which];
        const list = parameters.map((p) => p[which]).join(', ') || 'void';
        return `${r}${r.endsWith('*') ? '' : ' '}${symbol}(${list})`;
    };
    library.header.push(`${declare('host')};`);
    library.functions.push({ signature: declare('own'), body });
}

/** Argument `n` of an entry, from the parameters that carry it, which this adds. */
function argument(
    low: CLowering,
    library: Library,
    id: string,
    n: number,
    parameters: Spelled[],
    body: Statement[],
): string {
    const { type, use } = low.names;
    const kind = hostKind(low.layouts, id);
    if (kind === 'unit') return String(low.code.zero(id));
    if (isDirect(kind)) {
        const passed = byValue[kind as keyof typeof byValue];
        parameters.push({
            own: `${passed} arg${n}`,
            host: `${kind === 'bool' ? 'bool' : passed} arg${n}`,
        });
        return `(${type(id)})arg${n}`;
    }
    if (kind === 'string') {
        for (const p of [`const char *arg${n}`, `size_t arg${n}_length`])
            parameters.push({ own: p, host: p });
        return `${use('string_new')}(arg${n}, arg${n}_length)`;
    }
    const name = handle(low, library, id);
    parameters.push({ own: `struct ${name} *arg${n}`, host: `${name} *arg${n}` });
    body.push(
        `${type(id)} *cell${n} = (${type(id)} *)(void *)arg${n};`,
        `${type(id)} value${n} = *cell${n};`,
        `${use('release_context')}(cell${n});`,
    );
    return `value${n}`;
}

/**
 * The entry's result, as a value of the host's own. A constant's is the program's, shared by every
 * read and kept for good, so the host takes a copy and the read is given back.
 */
function callEntry(
    low: CLowering,
    code: Constant['code'],
    args: readonly string[],
    constants: ReadonlyMap<string, Constant>,
    body: Statement[],
): string {
    const { codes, type, use } = low.names;
    const { cc } = low.code;
    const result = code.body.layout;
    const abi = low.layouts.abi(code.abi);
    if (abi.borrowed) {
        // The host gives its arguments away, but the entry only borrows them.
        const held = args.map((a, n) => {
            if (!abi.borrowed!.includes(n)) return a;
            body.push(`${type(abi.arguments[n]!)} lent${n} = ${a};`);
            return `lent${n}`;
        });
        body.push(
            `${type(result)} result = ${use(codes.get(code.id)!)}(NULL${held.map((a) => `, ${a}`).join('')});`,
        );
        for (const n of abi.borrowed)
            drop(low, { expression: `lent${n}`, layout: abi.arguments[n]! }, body);
        return 'result';
    }
    const read = `${use(codes.get(code.id)!)}(NULL${args.map((a) => `, ${a}`).join('')})`;
    if (!constants.has(code.id) || !reaches(low.layouts, result)) return read;
    body.push(`${type(result)} shared = ${read};`);
    body.push(cc`${type(result)} owned = ${duplicate(low, 'shared', result)};`);
    drop(low, { expression: 'shared', layout: result }, body);
    return 'owned';
}

/** Return the value of `call` to the host. Gives the return type. */
function giveResult(
    low: CLowering,
    library: Library,
    result: string,
    call: string,
    body: Statement[],
): Spelled {
    const { type, use } = low.names;
    const kind = hostKind(low.layouts, result);
    if (kind === 'unit') {
        body.push(`(void)${call};`);
        return { own: 'void', host: 'void' };
    }
    if (isDirect(kind)) {
        const passed = byValue[kind as keyof typeof byValue];
        body.push(`return ${call};`);
        return { own: passed, host: kind === 'bool' ? 'bool' : passed };
    }
    if (kind === 'string') {
        body.push(`return ${call};`);
        return { own: `${stringType} *`, host: 'laminar_string *' };
    }
    const name = handle(low, library, result);
    body.push(
        `${type(result)} *cell = ${use('allocate_context')}(sizeof *cell);`,
        `*cell = ${call};`,
        `return (struct ${name} *)(void *)cell;`,
    );
    return { own: `struct ${name} *`, host: `${name} *` };
}
