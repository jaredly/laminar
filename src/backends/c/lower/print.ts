import { isWordStorage } from '@/src/scalars.ts';
import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { layoutReportingDescriptor } from '@/src/reporting.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import { isTable, tableFields } from './maps.ts';
import type { CLowering } from './module.ts';

/**
 * Write a value of a layout to stdout, as the result of a test program. This only reads the value,
 * and never exports borrowed storage.
 */
export function print(low: CLowering, expr: Expr, id: string, body: Statement[]): void {
    const { descriptors, element, layout, program, variant } = low.layouts;
    const { tagValue, use } = low.names;
    const { dot, field, payload, tagText } = low.code;
    const { nextLoop, unionHelper } = low.registry;
    const l = layout(id);
    const descriptor = layoutReportingDescriptor(l, descriptors);
    if (descriptor) {
        body.push(`fputs(${JSON.stringify(JSON.stringify(descriptor.opaque))}, stdout);`);
        return;
    }
    if (l.kind === 'i64') body.push(`${use('print_int')}(${expr});`);
    else if (isWordStorage(l.kind)) body.push(`${use('print_uint')}(${expr});`);
    else if (l.kind === 'char') body.push(`${use('print_char')}(${expr});`);
    else if (l.kind === 'f64') body.push(`${use('print_number')}(${expr});`);
    else if (l.kind === 'bool') body.push(`fputs(${expr} ? "true" : "false", stdout);`);
    else if (l.kind === 'unit') body.push('fputs("null", stdout);');
    else if (l.kind === 'string') body.push(`${use('print_string')}(${expr});`);
    else if (l.kind === 'string_builder')
        body.push(`${use('print_builder')}(${dot(expr, 'cell')});`);
    else if (l.kind === 'vector') {
        // Nested vectors nest loops; each needs its own index.
        const i = `i${nextLoop()}`;
        const each: Statement[] = [{ head: `if (${i})`, body: ["putchar(',');"] }];
        print(low, `${dot(expr, 'elements')}[${i}]`, element(id), each);
        body.push(
            "putchar('[');",
            {
                head: `for (size_t ${i} = 0; ${i} < ${dot(expr, 'length')}; ${i}++)`,
                body: each,
            },
            "putchar(']');",
        );
    } else if (isTable(l.kind)) {
        const [key, value] = tableFields(low, id);
        const loop = nextLoop();
        const i = `i${loop}`;
        const first = `first${loop}`;
        const slot = `${dot(expr, 'slots')}[${i}]`;
        const each: Statement[] = [
            { head: `if (!${slot}.occupied)`, body: ['continue;'] },
            { head: `if (!${first})`, body: ["putchar(',');"] },
            `${first} = false;`,
        ];
        if (value) each.push("putchar('[');");
        print(low, `${slot}.key`, key, each);
        if (value) {
            each.push("putchar(',');");
            print(low, `${slot}.value`, value, each);
            each.push("putchar(']');");
        }
        body.push(
            "putchar('[');",
            `bool ${first} = true;`,
            { head: `for (size_t ${i} = 0; ${i} < ${dot(expr, 'capacity')}; ${i}++)`, body: each },
            "putchar(']');",
        );
    } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
        body.push("putchar('[');");
        l.fields.forEach((f, i) => {
            if (i) body.push("putchar(',');");
            print(low, field(expr, i), (f as { layout: string }).layout, body);
        });
        body.push("putchar(']');");
    } else if (l.kind === 'union') {
        const names = l.fields.map((f) => f.name);
        const list = names.length === 2 && names[0] === 'nil' && names[1] === 'cons';
        const name = unionHelper(
            'print',
            id,
            () => 'void',
            (body) => {
                if (list) {
                    // The reference protocol prints cons cells as one JSON array.
                    const cell = variant(id, 1);
                    const tail = layout(cell.layout).fields[1] as { layout: string };
                    if (tail.layout !== id) return unsupported('List tail changed its layout');
                    body.push('int first = 1;', "putchar('[');");
                    const loop: Statement[] = [
                        { head: 'if (!first)', body: ["putchar(',');"] },
                        'first = 0;',
                    ];
                    print(
                        low,
                        field(payload('value', id, 1), 0),
                        (layout(cell.layout).fields[0] as { layout: string }).layout,
                        loop,
                    );
                    loop.push(`value = ${field(payload('value', id, 1), 1)};`);
                    body.push(
                        { head: cText`while (value.tag == ${tagValue(id, 1)})`, body: loop },
                        "putchar(']');",
                    );
                    return;
                }
                l.fields.forEach((f, n) => {
                    const v = variant(id, n);
                    const arm: Statement[] = [
                        `fputs("{\\"kind\\":\\"variant\\",\\"name\\":\\"${tagText(f.name)}\\",\\"items\\":[", stdout);`,
                    ];
                    const contents = payload('value', id, n);
                    const arity = constructorArity(
                        program.semantic.generic.imports,
                        layoutTypeName(l),
                        f.name,
                    );
                    if (arity === undefined) return unsupported(`Unknown constructor ${f.name}`);
                    if (arity === 1) print(low, contents, v.layout, arm);
                    else
                        for (let k = 0; k < arity; k++) {
                            if (k) arm.push("putchar(',');");
                            print(
                                low,
                                field(contents, k),
                                (layout(v.layout).fields[k] as { layout: string }).layout,
                                arm,
                            );
                        }
                    arm.push('fputs("]}", stdout);');
                    body.push({
                        head: `${n ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                        body: arm,
                    });
                });
            },
        );
        body.push(`${name}(${expr});`);
    } else unsupported('Entry result requires a host contract');
}
