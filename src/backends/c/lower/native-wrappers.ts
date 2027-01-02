import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import {
    arrayResourceMessage,
    maxCollectionBytes,
    maxCollectionLength,
} from '@/src/resource-limits.ts';
import { assertEqualText } from '@/src/display-shape.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { equalValues } from './equality.ts';
import { writeOutput } from './io-natives.ts';
import { unsupported } from './layouts.ts';
import { tableNative } from './maps.ts';
import type { CLowering } from './module.ts';
import {
    failure,
    newString,
    raises,
    recordPayload,
    type NativeFunction,
} from './native-failures.ts';
import { simpleNative, stringFromUtf8 } from './natives.ts';
import { appendLiteral, render } from './render.ts';
import { drop, duplicate } from './ownership.ts';
import { flush, readLens } from './storage.ts';
import { builderNative } from './string-builders.ts';
import { swapElements, vectorAt, vectorMove, vectorPush, vectorSlice } from './vectors.ts';

/** A native as a function of its ABI's arguments, which checks for the errors it can throw. */
export function addNativeWrapper(
    low: CLowering,
    w: Extract<ConcreteWrapper, { kind: 'native' }>,
): void {
    const { program } = low.layouts;
    const { natives, refs, returns, type } = low.names;
    const { cc, returning } = low.code;
    const { declarations, helpers } = low.registry;
    const abi = low.layouts.abi(w.abi);
    const name = cText`native${natives.size}`;
    natives.set(w.id, name);
    refs.within(name, () => {
        const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
        declarations.push(new Declaration(name, signature + ';'));
        const body: Statement[] = [
            '(void)environment;',
            ...abi.arguments.map((_, i) => cc`(void)arg${i};`),
        ];
        const definition = runtimeDefinition(program.semantic.program, w.definition);
        const { name: op } = requireImport(definition, 'c');
        const n: NativeFunction = { low, op, name, abi, body, display: w.display };
        const effect = abi.error ? effects.get(op) : undefined;
        if (effect) effect(n);
        else {
            if (abi.error) checkArguments(n);
            const result =
                tableNative(n) ??
                builderNative(n) ??
                nativeResult(n) ??
                unsupported(cText`Native import ${w.definition}`);
            body.push(cc`return ${returning(abi, result)};`);
        }
        helpers.push({ name, signature, body });
    });
}

/** Natives that are called for what they do or throw. Each writes the whole body. */
const effects: ReadonlyMap<string, (n: NativeFunction) => void> = new Map([
    ['print', writeOutput],
    ['write', writeOutput],
    ['getInput', writeOutput],
    ['panic', (n) => void n.body.push(...failure(n, 'Panic', 'arg0'))],
    ['assert', assert],
    ['assertEqual', assertEqual],
]);

function assert(n: NativeFunction): void {
    const { cc, returning, zero } = n.low.code;
    check(n, '!arg0', 'AssertionFailed', newString(n.low, 'The condition is false'));
    n.body.push(cc`return ${returning(n.abi, zero(n.abi.result))};`);
}

function assertEqual(n: NativeFunction): void {
    const { low, abi, body, display } = n;
    const { cc, returning, zero } = low.code;
    const shape = display ?? unsupported('assertEqual without the shape of its operands');
    const dropped: Statement[] = [];
    abi.arguments.forEach((id, k) =>
        drop(low, { expression: cText`arg${k}`, layout: id }, dropped),
    );
    const shown = (k: number) => render(low, shape, '&message', cText`arg${k}`, abi.arguments[k]!);
    body.push(
        {
            head: cc`if (!${equalValues(low, 'arg0', 'arg1', abi.arguments[0]!)})`,
            body: [
                'string_builder message = {0};',
                appendLiteral(low, '&message', assertEqualText.actual),
                ...shown(0),
                appendLiteral(low, '&message', assertEqualText.expected),
                ...shown(1),
                ...dropped,
                ...failure(n, 'AssertionFailed', cc`${low.names.use('builder_finish')}(&message)`),
            ],
        },
        ...dropped,
        cc`return ${returning(abi, zero(abi.result))};`,
    );
}

/** Throws the error `label` where `condition` holds. */
function check(n: NativeFunction, condition: string, label: string, payload?: Expr): void {
    n.body.push({ head: cText`if (${condition})`, body: failure(n, label, payload) });
}

/** Throws the errors that a native can have because of its arguments. */
function checkArguments(n: NativeFunction): void {
    const { op, abi } = n;
    switch (op) {
        case 'array':
            return checkArrayLength(n);
        case '[]':
        case 'swapElements':
        case 'slice':
            return checkIndexes(n);
        case '/':
        case '%':
            if (isIntegerStorage(n.low.layouts.layout(abi.arguments[0]!).kind))
                check(n, 'arg1 == 0', 'DivisionByZero');
            return;
        case 'bitShiftLeft':
        case 'bitShiftRight':
            return check(n, 'arg1 < 0', 'NegativeShift', 'arg1');
        case 'charFromCode':
            return check(
                n,
                'arg0 < 0 || arg0 > 0x10FFFF || (arg0 >= 0xD800 && arg0 <= 0xDFFF)',
                'InvalidCharCode',
                'arg0',
            );
        case 'round':
        case 'floor':
        case 'ceil':
        case 'trunc':
            return check(
                n,
                '!(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0)',
                'IntConversion',
                'arg0',
            );
    }
}

function checkArrayLength(n: NativeFunction): void {
    const { low, abi, body } = n;
    const discard: Statement[] = [];
    drop(low, { expression: 'arg1', layout: abi.arguments[1]! }, discard);
    if (raises(n, 'InvalidArrayLength'))
        body.push({
            head: 'if (arg0 < 0)',
            body: [...discard, ...failure(n, 'InvalidArrayLength', 'arg0')],
        });
    body.push({
        // Check division before multiplication, including the allocation
        // header. This works on both native and wasm32 size_t.
        head: cText`if ((uint64_t)arg0 > ${maxCollectionLength} || (uint64_t)arg0 > (${maxCollectionBytes} - sizeof(uint64_t)) / sizeof arg1)`,
        body: [...discard, ...failure(n, 'ResourceLimit', newString(low, arrayResourceMessage))],
    });
}

function checkIndexes(n: NativeFunction): void {
    const { op, low } = n;
    const { cc, dot } = low.code;
    const { source } = vectorArgument(n, op === '[]' ? 1 : 0);
    const length = cc`(int64_t)${dot(source, 'length')}`;
    if (op === 'slice')
        return check(
            n,
            cText`arg1 < 0 || arg2 < arg1 || arg2 > ${length}`,
            'InvalidSlice',
            recordPayload(n, 'InvalidSlice', ['arg2', length, 'arg1']),
        );
    for (const index of op === '[]' ? ['arg0'] : ['arg1', 'arg2'])
        check(
            n,
            cText`${index} < 0 || ${index} >= ${length}`,
            'IndexOutOfBounds',
            recordPayload(n, 'IndexOutOfBounds', [index, length]),
        );
}

/** The layout of the vector that the lens in argument `k` is of, and its value. */
function vectorArgument({ low, abi }: NativeFunction, k: number): { vector: string; source: Expr } {
    const id = abi.arguments[k]!;
    const vector = low.layouts.endpoint(id, 'read');
    return { vector, source: readLens(low, cText`arg${k}`, id, vector) };
}

/** What the function returns once its arguments are known to be good, if C has the native. */
function nativeResult(n: NativeFunction): Expr | undefined {
    const { low, op, abi, body } = n;
    const { type } = low.names;
    const { cc, dot, zero } = low.code;
    const simple = simpleNative(
        low,
        op,
        abi.arguments.map((_, i) => `arg${i}`),
        abi.result,
        abi.arguments,
    );
    if (simple !== undefined) return simple;
    switch (op) {
        case '[]': {
            const { vector, source } = vectorArgument(n, 1);
            body.push(
                cc`${type(low.layouts.element(vector))} *at = ${vectorAt(low, vector)}(${source}, arg0);`,
            );
            return cc`(${type(abi.result)}){.read=at${hasReplacement(n) ? ', .replacement=at' : ''}}`;
        }
        case 'slice':
            return slice(n);
        case 'swapElements': {
            const { vector, source } = vectorArgument(n, 0);
            return cc`${swapElements(low, vector, abi.result)}(${source}, arg1, arg2)`;
        }
        case 'size':
            return cc`(int64_t)${dot(vectorArgument(n, 0).source, 'length')}`;
        case 'stringFromUtf8': {
            const { vector, source } = vectorArgument(n, 0);
            return stringFromUtf8(low, abi.result, source, vector);
        }
        case 'dup':
            return duplicate(low, readLens(low, 'arg0', abi.arguments[0]!, abi.result), abi.result);
        case 'fst':
            return first(n);
        case 'vectorPush': {
            // The helper answers the longer header, which goes back through the lens.
            const { vector, source } = vectorArgument(n, 0);
            flush(
                low,
                cText`arg0`,
                abi.arguments[0]!,
                { expression: cc`${vectorPush(low, vector)}(${source}, arg1)`, layout: vector },
                body,
            );
            return zero(abi.result);
        }
        case 'vectorTakeLast': {
            const { vector, source } = vectorArgument(n, 0);
            body.push(
                cc`${type(low.layouts.element(vector))} held = ${dot(source, 'elements')}[${dot(source, 'length')} - 1];`,
                cc`${dot(source, 'length')}--;`,
            );
            flush(
                low,
                cText`arg0`,
                abi.arguments[0]!,
                { expression: source, layout: vector },
                body,
            );
            return cText`held`;
        }
        case 'vectorMove': {
            const { vector, source } = vectorArgument(n, 0);
            flush(
                low,
                cText`arg0`,
                abi.arguments[0]!,
                {
                    expression: cc`${vectorMove(low, vector)}(${source}, arg1, arg2)`,
                    layout: vector,
                },
                body,
            );
            return zero(abi.result);
        }
    }
    return undefined;
}

/** Whether the lens that a native gives is written through a pointer of its own. */
const hasReplacement = ({ low, abi }: NativeFunction): boolean =>
    low.layouts.layout(abi.result).fields.some((f) => f.name === 'replacement');

/** A lens on part of a vector, whose header is on the heap until the lens ends. */
function slice(n: NativeFunction): Expr {
    const { low, name, abi, body } = n;
    const { refs, type, use } = low.names;
    const { cc, zero } = low.code;
    const { declarations, helpers } = low.registry;
    const { unit } = low.layouts;
    const { vector, source } = vectorArgument(n, 0);
    const restore = cText`restore_${name}`;
    refs.within(restore, () => {
        const signature = cText`${type(unit.id)} ${restore}(void *opaque, ${type(vector)} replacement)`;
        declarations.push(new Declaration(restore, signature + ';'));
        helpers.push({
            name: restore,
            signature,
            body: [
                '(void)replacement;',
                cc`${use('release_context')}(opaque);`,
                cc`return ${zero(unit.id)};`,
            ],
        });
    });
    use(restore);
    body.push(
        cc`${type(vector)} *header = ${use('allocate_context')}(sizeof *header);`,
        cc`*header = ${vectorSlice(low, vector)}(${source}, arg1, arg2);`,
    );
    return cc`(${type(abi.result)}){.read=header, .restore=${restore}, .context=header${hasReplacement(n) ? ', .replacement=header' : ''}}`;
}

/** The lens on a pair's first part. */
function first(n: NativeFunction): Expr {
    const { low, abi, body } = n;
    const { layout } = low.layouts;
    const { cc, member } = low.code;
    const input = layout(abi.arguments[0]!);
    const pointer = input.fields.find((f) => f.name === 'read');
    if (pointer?.kind !== 'pointer' || !pointer.layout) return 'arg0.item0';
    const replacement = input.fields.find((f) => f.name === 'replacement');
    if (replacement?.kind === 'pointer' && replacement.layout) {
        // Distinct replacement backing must preserve every untouched field.
        const reads = layout(pointer.layout).fields,
            writes = layout(replacement.layout).fields;
        for (let k = 1; k < writes.length; k++) {
            const from = reads[k]!,
                to = writes[k]!;
            if (from.kind !== 'value' || to.kind !== 'value' || from.layout !== to.layout)
                return unsupported('Native fst changed an untouched field');
            body.push(cc`arg0.replacement->${member(to.name)} = arg0.read->${member(from.name)};`);
        }
    }
    return cc`(${low.names.type(abi.result)}){.read=&arg0.read->item0${hasReplacement(n) ? cc`, .replacement=&arg0.${replacement ? 'replacement' : 'read'}->item0` : ''}}`;
}
