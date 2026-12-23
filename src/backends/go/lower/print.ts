import type { LowerContext } from './context.ts';
import { isWordStorage } from '@/src/scalars.ts';
import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { reportingDescriptors, layoutReportingDescriptor } from '@/src/reporting.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';

/** Printing: the Go code that writes a value of a layout to stdout for test programs. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read. */
export function printFamily(ctx: LowerContext) {
    const {
        program,
        layout,
        pkg,
        go,
        goText,
        use,
        element,
        dot,
        packageNames,
        addHelper,
        type,
        tagValue,
        tagText,
        variant,
        payload,
        unsupported,
    } = ctx;
    // Test-only structured result adapter. Declared here because an uncaught throw is
    // printed while the code below is lowered.
    const printers = new Set<string>();
    const printerNames = new Map<string, string>();
    let printLoops = 0;
    const descriptors = reportingDescriptors(program.semantic.generic.nominalTypes);
    const print = (expr: Expr, id: string, body: Statement[]) => {
        const l = layout(id);
        pkg('fmt');
        const descriptor = layoutReportingDescriptor(l, descriptors);
        if (descriptor) {
            body.push(`fmt.Print(${JSON.stringify(JSON.stringify(descriptor.opaque))})`);
            return;
        }
        if (isWordStorage(l.kind)) {
            body.push(go`fmt.Print(${expr})`);
        } else if (l.kind === 'i64') {
            body.push(go`${use('printInt')}(${expr})`);
        } else if (l.kind === 'char') {
            body.push(go`${use('printString')}(string(${expr}))`);
        } else if (l.kind === 'f64') {
            body.push(go`${use('printNumber')}(${expr})`);
        } else if (l.kind === 'bool') {
            body.push(go`if ${expr} { fmt.Print("true") } else { fmt.Print("false") }`);
        } else if (l.kind === 'unit') {
            body.push('fmt.Print("null")');
        } else if (l.kind === 'string') {
            body.push(go`${use('printString')}(${expr})`);
        } else if (l.kind === 'vector') {
            // Nested vectors nest loops; each needs its own index.
            const i = `i${printLoops++}`;
            const each: Statement[] = [{ head: go`if ${i} > 0`, body: ['fmt.Print(",")'] }];
            print(go`(${expr})[${i}]`, element(id), each);
            body.push(
                'fmt.Print("[")',
                { head: go`for ${i} := range ${expr}`, body: each },
                'fmt.Print("]")',
            );
        } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
            body.push('fmt.Print("[")');
            l.fields.forEach((f, i) => {
                if (i) body.push('fmt.Print(",")');
                print(dot(expr, f.name), (f as { layout: string }).layout, body);
            });
            body.push('fmt.Print("]")');
        } else if (l.kind === 'union') {
            if (!printerNames.has(id))
                printerNames.set(id, packageNames.unique(`print_${type(id)}`));
            const name = printerNames.get(id)!;
            if (!printers.has(id)) {
                printers.add(id);
                addHelper(name, () => {
                    pkg('fmt');
                    const body: Statement[] = [];
                    const names = l.fields.map((f) => f.name);
                    if (names.length === 2 && names[0] === 'nil' && names[1] === 'cons') {
                        // The reference protocol prints cons cells as one JSON array.
                        const cell = variant(id, 1);
                        const head = (layout(cell.layout).fields[0] as { layout: string }).layout;
                        const loop: Statement[] = [
                            { head: 'if !first', body: ['fmt.Print(",")'] },
                            'first = false',
                        ];
                        print(go`(*value.v1).item0`, head, loop);
                        loop.push('value = (*value.v1).item1');
                        body.push(
                            'first := true',
                            'fmt.Print("[")',
                            { head: go`for value.tag == ${tagValue(id, 1)}`, body: loop },
                            'fmt.Print("]")',
                        );
                    } else
                        l.fields.forEach((f, n) => {
                            const v = variant(id, n);
                            const arm: Statement[] = [
                                go`fmt.Print("{\\"kind\\":\\"variant\\",\\"name\\":\\"${tagText(f.name)}\\",\\"items\\":[")`,
                            ];
                            const arity = constructorArity(
                                program.semantic.generic.imports,
                                layoutTypeName(l),
                                f.name,
                            );
                            if (arity === undefined)
                                return unsupported(goText`Unknown constructor ${f.name}`);
                            const contents = payload('value', id, n);
                            if (arity === 1) print(contents, v.layout, arm);
                            else
                                for (let k = 0; k < arity; k++) {
                                    if (k) arm.push('fmt.Print(",")');
                                    print(
                                        dot(contents, `item${k}`),
                                        (layout(v.layout).fields[k] as { layout: string }).layout,
                                        arm,
                                    );
                                }
                            arm.push('fmt.Print("]}")');
                            body.push({
                                head: go`${n ? 'else if' : 'if'} value.tag == ${tagValue(id, n)}`,
                                body: arm,
                            });
                        });
                    return { signature: goText`func ${name}(value ${type(id)})`, body };
                });
            }
            body.push(go`${use(name)}(${expr})`);
        } else {
            unsupported('Entry result requires a supported test layout');
        }
    };
    return { print, descriptors };
}
