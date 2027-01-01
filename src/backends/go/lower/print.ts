import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { layoutReportingDescriptor } from '@/src/reporting.ts';
import { isWordStorage } from '@/src/scalars.ts';
import type { GoFunction, Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import { tableFields } from './maps.ts';
import type { GoLowering } from './module.ts';

/** Write a value of a layout to stdout, as the result of a test program. */
export function print(low: GoLowering, expr: Expr, id: string, body: Statement[]): void {
    const { descriptors, element, layout } = low.layouts;
    const { use } = low.names;
    const { dot, go } = low.code;
    const { nextLoop, pkg, unionHelper } = low.registry;
    const l = layout(id);
    pkg('fmt');
    const descriptor = layoutReportingDescriptor(l, descriptors);
    if (descriptor) {
        body.push(`fmt.Print(${JSON.stringify(JSON.stringify(descriptor.opaque))})`);
        return;
    }
    if (isWordStorage(l.kind)) body.push(go`fmt.Print(${expr})`);
    else if (l.kind === 'i64') body.push(go`${use('printInt')}(${expr})`);
    else if (l.kind === 'char') body.push(go`${use('printString')}(string(${expr}))`);
    else if (l.kind === 'f64') body.push(go`${use('printNumber')}(${expr})`);
    else if (l.kind === 'bool')
        body.push(go`if ${expr} { fmt.Print("true") } else { fmt.Print("false") }`);
    else if (l.kind === 'unit') body.push('fmt.Print("null")');
    else if (l.kind === 'string') body.push(go`${use('printString')}(${expr})`);
    else if (l.kind === 'string_builder')
        body.push(go`${use('printString')}(string(${dot(expr, 'text')}))`);
    else if (l.kind === 'vector') {
        // Nested vectors nest loops; each needs its own index.
        const i = `i${nextLoop()}`;
        const each: Statement[] = [{ head: go`if ${i} > 0`, body: ['fmt.Print(",")'] }];
        print(low, go`(${expr})[${i}]`, element(id), each);
        body.push(
            'fmt.Print("[")',
            { head: go`for ${i} := range ${expr}`, body: each },
            'fmt.Print("]")',
        );
    } else if (l.kind === 'map' || l.kind === 'set') {
        const [key, value] = tableFields(low, id);
        const n = nextLoop();
        const i = `i${n}`;
        const first = `first${n}`;
        const slot = go`(${expr}).slots[${i}]`;
        const each: Statement[] = [
            { head: go`if !${slot}.occupied`, body: ['continue'] },
            { head: go`if !${first}`, body: ['fmt.Print(",")'] },
            go`${first} = false`,
        ];
        if (value) each.push('fmt.Print("[")');
        print(low, go`${slot}.key`, key, each);
        if (value) {
            each.push('fmt.Print(",")');
            print(low, go`${slot}.value`, value, each);
            each.push('fmt.Print("]")');
        }
        body.push(
            'fmt.Print("[")',
            go`${first} := true`,
            {
                head: go`for ${i} := range (${expr}).slots`,
                body: each,
            },
            'fmt.Print("]")',
        );
    } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
        body.push('fmt.Print("[")');
        l.fields.forEach((f, i) => {
            if (i) body.push('fmt.Print(",")');
            print(low, dot(expr, f.name), (f as { layout: string }).layout, body);
        });
        body.push('fmt.Print("]")');
    } else if (l.kind === 'union')
        body.push(go`${unionHelper('print', id, (name) => unionPrinter(low, name, l))}(${expr})`);
    else unsupported('Entry result requires a supported test layout');
}

/** The function that prints a value of the union `l`. */
function unionPrinter(low: GoLowering, name: string, l: ConcreteLayout): GoFunction {
    const body: Statement[] = [];
    low.registry.pkg('fmt');
    const names = l.fields.map((f) => f.name);
    if (names.length === 2 && names[0] === 'nil' && names[1] === 'cons') printCells(low, l, body);
    else printCases(low, l, body);
    return { signature: goText`func ${name}(value ${low.names.type(l.id)})`, body };
}

/** The reference protocol prints cons cells as one JSON array. */
function printCells(low: GoLowering, l: ConcreteLayout, body: Statement[]): void {
    const { layout, variant } = low.layouts;
    const { dot, go, member, payload } = low.code;
    const cell = variant(l.id, 1);
    const head = (layout(cell.layout).fields[0] as { layout: string }).layout;
    const loop: Statement[] = [{ head: 'if !first', body: ['fmt.Print(",")'] }, 'first = false'];
    const contents = payload('value', l.id, 1);
    print(low, go`(${contents}).${member('item0')}`, head, loop);
    loop.push(go`value = ${dot(contents, 'item1')}`);
    body.push(
        'first := true',
        'fmt.Print("[")',
        { head: go`for ${dot('value', 'tag')} == ${low.names.tagValue(l.id, 1)}`, body: loop },
        'fmt.Print("]")',
    );
}

/** Each constructor as an object with its name and what it was given. */
function printCases(low: GoLowering, l: ConcreteLayout, body: Statement[]): void {
    const { layout, program, variant } = low.layouts;
    const { dot, go, payload, tagText } = low.code;
    l.fields.forEach((f, n) => {
        const v = variant(l.id, n);
        const arm: Statement[] = [
            go`fmt.Print("{\\"kind\\":\\"variant\\",\\"name\\":\\"${tagText(f.name)}\\",\\"items\\":[")`,
        ];
        const arity = constructorArity(program.semantic.generic.imports, layoutTypeName(l), f.name);
        if (arity === undefined) return unsupported(goText`Unknown constructor ${f.name}`);
        const contents = payload('value', l.id, n);
        if (arity === 1) print(low, contents, v.layout, arm);
        else
            for (let k = 0; k < arity; k++) {
                if (k) arm.push('fmt.Print(",")');
                print(
                    low,
                    dot(contents, `item${k}`),
                    (layout(v.layout).fields[k] as { layout: string }).layout,
                    arm,
                );
            }
        arm.push('fmt.Print("]}")');
        body.push({
            head: go`${n ? 'else if' : 'if'} ${dot('value', 'tag')} == ${low.names.tagValue(l.id, n)}`,
            body: arm,
        });
    });
}
