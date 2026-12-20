import { isWordStorage } from '@/src/scalars.ts';
import { constructorArity } from '@/src/concrete-ir/layout-definitions.ts';
import { reportingDescriptors, layoutReportingDescriptor } from '@/src/reporting.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import type { LowerContext } from './context.ts';

/**
 * Printing: the C code that writes a value of a layout to stdout for test programs. Moved
 * verbatim out of `lowerC`; `ctx` carries what these bodies read.
 */
export function printFamily(ctx: LowerContext) {
    const {
        cText,
        dot,
        element,
        field,
        imports,
        layout,
        payload,
        program,
        tagText,
        tagValue,
        unionHelper,
        unit,
        use,
        variant,
        unsupported,
    } = ctx;
    // Test-only structured result adapter; never exports borrowed storage. Declared here
    // because an uncaught throw is printed while the code below is lowered.
    let printLoops = 0;
    const descriptors = reportingDescriptors(program.semantic.generic.nominalTypes);
    const print = (expr: Expr, id: string, body: Statement[]) => {
        const l = layout(id);
        const descriptor = layoutReportingDescriptor(l.key, descriptors);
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
        else if (l.kind === 'vector') {
            // Nested vectors nest loops; each needs its own index.
            const i = `i${printLoops++}`;
            const each: Statement[] = [{ head: `if (${i})`, body: ["putchar(',');"] }];
            print(`${dot(expr, 'elements')}[${i}]`, element(id), each);
            body.push(
                "putchar('[');",
                {
                    head: `for (size_t ${i} = 0; ${i} < ${dot(expr, 'length')}; ${i}++)`,
                    body: each,
                },
                "putchar(']');",
            );
        } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
            body.push("putchar('[');");
            l.fields.forEach((f, i) => {
                if (i) body.push("putchar(',');");
                print(field(expr, i), (f as { layout: string }).layout, body);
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
                            l.key,
                            f.name,
                        );
                        if (arity === undefined)
                            return unsupported(`Unknown constructor ${f.name}`);
                        if (arity === 1) print(contents, v.layout, arm);
                        else
                            for (let k = 0; k < arity; k++) {
                                if (k) arm.push("putchar(',');");
                                print(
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
    };
    return {
        print,
    };
}
