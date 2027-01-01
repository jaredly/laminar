import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import { importNode } from '../reachable.ts';
import { goText } from './code.ts';
import { failureType } from './hot.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { builderMember } from './string-builders.ts';

/**
 * Every type that the bindings do not have, then the type of each ABI. What they mention is their declarations' dependencies
 * already.
 */
export function declareTypes(low: GoLowering): void {
    const { program } = low.layouts;
    low.names.refs.ignoring(() => {
        const inBindings = new Set(low.reference?.published.layouts);
        for (const l of program.layouts) if (!inBindings.has(l)) declareLayout(low, l);
        declareFunctionTypes(low);
    });
}

function declareLayout(low: GoLowering, l: ConcreteLayout): void {
    const { element } = low.layouts;
    const { abis, tagValue, type } = low.names;
    const { caseMember, go, joinCode, member } = low.code;
    const { declare } = low.registry;
    if (l.kind === 'unit') declare(type(l.id), goText`type ${type(l.id)} struct{}`);
    else if (l.kind === 'record') {
        const fields = l.fields.map((f) =>
            f.kind === 'value'
                ? go`\t${member(f.name)} ${type(f.layout)}`
                : f.kind === 'pointer'
                  ? go`\t${member(f.name)} ${f.layout ? '*' + type(f.layout) : 'any'}`
                  : f.kind === 'tag'
                    ? go`\t${member(f.name)} uint32`
                    : go`\t${member(f.name)} ${abis.get(f.abi)}`,
        );
        declare(type(l.id), goText`type ${type(l.id)} struct {\n${joinCode(fields, '\n')}\n}`);
    } else if (l.kind === 'vector')
        declare(type(l.id), goText`type ${type(l.id)} []${type(element(l.id))}`);
    else if (l.kind === 'string_builder')
        declare(type(l.id), goText`type ${type(l.id)} struct { ${builderMember} }`);
    else if (l.kind === 'map' || l.kind === 'set') {
        const [key, value] = l.fields;
        if (key?.kind !== 'pointer' || !key.layout || (value && value.kind !== 'pointer'))
            return unsupported('Malformed hash table layout');
        declare(
            type(l.id),
            goText`type ${type(l.id)} struct { slots []${type(l.id)}Slot; length int }`,
            [`${type(l.id)}Slot`],
        );
        declare(
            `${type(l.id)}Slot`,
            goText`type ${type(l.id)}Slot struct { occupied bool; hash uint64; key ${type(key.layout)}${value?.layout ? goText`; value ${type(value.layout)}` : ''} }`,
            [type(key.layout), ...(value?.layout ? [type(value.layout)] : [])],
        );
    } else if (l.kind === 'union') {
        l.fields.forEach((_, n) =>
            declare(tagValue(l.id, n), goText`const ${tagValue(l.id, n)} uint32 = ${n}`, []),
        );
        // Tagged union; boxed variants share immutable payloads under Go's GC.
        const variants = l.fields.map((f, n) =>
            f.kind === 'value'
                ? go`\t${caseMember(l.id, n)} ${type(f.layout)}`
                : f.kind === 'pointer' && f.layout
                  ? go`\t${caseMember(l.id, n)} *${type(f.layout)}`
                  : unsupported('Union variant requires data storage'),
        );
        declare(
            type(l.id),
            goText`type ${type(l.id)} struct {\n\t${member('tag')} uint32\n${joinCode(variants, '\n')}\n}`,
        );
    }
}

function declareFunctionTypes(low: GoLowering): void {
    const { abis, dependencies, returns, taskParameters, type } = low.names;
    for (const a of low.layouts.program.abis) {
        const name = abis.get(a.id)!;
        const task = taskParameters(a);
        const parameters = [
            'environment any',
            ...task,
            ...a.arguments.map((id, i) => `arg${i} ${type(id)}`),
        ];
        low.registry.declare(
            name,
            goText`type ${name} func(${parameters.join(', ')}) ${returns(a)}`,
            [...(dependencies.get(name) ?? []), ...(task.length ? [importNode('context')] : [])],
        );
    }
}

/** What a deferred type error reports when the program reaches it, and the function that does. */
export function declareDiagnostics(low: GoLowering): void {
    const { declare, helpers, hostImports } = low.registry;
    declare(
        'laminarDiagnostic',
        failureType(
            low,
            'type laminarDiagnostic struct { code string; message string; file string; start int; end int }',
            'laminarDiagnostic',
            ['"deferred-type-error"', 'f.message'],
        ),
        [],
    );
    helpers.push({
        signature: 'func laminarFatal(diagnostic laminarDiagnostic)',
        uses: ['laminarDiagnostic', importNode('fmt'), importNode('os')],
        body: [
            'fmt.Fprintf(os.Stderr, "laminar trap [%s]: %s\\n", diagnostic.code, diagnostic.message)',
            {
                head: 'if diagnostic.file != ""',
                body: [
                    'fmt.Fprintf(os.Stderr, "%s:%d-%d\\n", diagnostic.file, diagnostic.start, diagnostic.end)',
                ],
            },
            'panic(diagnostic)',
        ],
    });
    hostImports.add('os');
}
