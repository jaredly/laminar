import type { Expr } from '@/src/backend/imperative/code.ts';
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
import { goBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { equalValues } from './equality.ts';
import { writeOutput } from './io-natives.ts';
import { unsupported } from './layouts.ts';
import { tableNative } from './maps.ts';
import type { GoLowering } from './module.ts';
import { failure, raises, recordPayload, type NativeFunction } from './native-failures.ts';
import { simpleNative, stringFromUtf8 } from './natives.ts';
import { duplicate } from './ownership.ts';
import { appendText, render } from './render.ts';
import { flush, readLens } from './storage.ts';
import { builderNative } from './string-builders.ts';
import {
    chanRecv,
    chanSend,
    chanSendLinear,
    sleep,
    taskWait,
    taskWaitAll,
} from './task-natives.ts';
import { swapElements, vectorMove, vectorSlice } from './vectors.ts';

/** A native as a function of its ABI's arguments, which checks for the errors it can throw. */
export function addNativeWrapper(
    low: GoLowering,
    w: Extract<ConcreteWrapper, { kind: 'native' }>,
): void {
    const { program } = low.layouts;
    const { natives, returns, taskParameters, type } = low.names;
    const { go, joinCode, returning } = low.code;
    const abi = low.layouts.abi(w.abi);
    const name = goText`native${natives.size}`;
    natives.set(w.id, name);
    low.registry.addHelper(name, () => {
        const parameters = [
            'environment any',
            ...taskParameters(abi),
            ...abi.arguments.map((id, i) => go`arg${i} ${type(id)}`),
        ];
        const signature = goText`func ${name}(${joinCode(parameters, ', ')}) ${returns(abi)}`;
        const body: Statement[] = [];
        const op = requireImport(
            runtimeDefinition(program.semantic.program, w.definition),
            'go',
        ).name;
        const n: NativeFunction = { low, op, abi, body, display: w.display };
        const effect = abi.error ? effects.get(op) : undefined;
        if (effect) effect(n);
        else {
            if (abi.error) checkArguments(n);
            const result = nativeResult(n) ?? unsupported(goText`Native import ${w.definition}`);
            body.push(go`return ${returning(abi, result)}`);
        }
        return { signature, body };
    });
}

/** Natives that are called for what they do or throw. Each writes the whole body. */
const effects: ReadonlyMap<string, (n: NativeFunction) => void> = new Map([
    ['print', writeOutput],
    ['write', writeOutput],
    ['getInput', writeOutput],
    ['sleep', sleep],
    ['chanSend', chanSend],
    ['chanSendLinear', chanSendLinear],
    ['chanRecv', chanRecv],
    ['taskWait', taskWait],
    ['taskWaitAll', taskWaitAll],
    ['panic', (n) => void n.body.push(...failure(n, 'Panic', 'arg0'))],
    ['assert', assert],
    ['assertEqual', assertEqual],
]);

function assert(n: NativeFunction): void {
    const { go, returning, zero } = n.low.code;
    check(n, '!arg0', 'AssertionFailed', '"The condition is false"');
    n.body.push(go`return ${returning(n.abi, zero(n.abi.result))}`);
}

function assertEqual(n: NativeFunction): void {
    const { low, abi, body, display } = n;
    const { go, returning, zero } = low.code;
    const shape = display ?? unsupported('assertEqual without the shape of its operands');
    const shown = (k: number) => render(low, shape, '&message', goText`arg${k}`, abi.arguments[k]!);
    const text = (value: string) => appendText(low, '(&message)', goBytes(value));
    body.push(
        {
            head: goText`if !${equalValues(low, 'arg0', 'arg1', abi.arguments[0]!)}`,
            body: [
                'message := []byte{}',
                text(assertEqualText.actual),
                ...shown(0),
                text(assertEqualText.expected),
                ...shown(1),
                ...failure(n, 'AssertionFailed', 'string(message)'),
            ],
        },
        go`return ${returning(abi, zero(abi.result))}`,
    );
}

/** Throws the error `label` where `condition` holds. */
function check(n: NativeFunction, condition: string, label: string, payload?: Expr): void {
    n.body.push({ head: goText`if ${condition}`, body: failure(n, label, payload) });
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
    const { hostImports, pkg } = n.low.registry;
    if (raises(n, 'InvalidArrayLength')) check(n, 'arg0 < 0', 'InvalidArrayLength', 'arg0');
    hostImports.add('unsafe');
    pkg('unsafe');
    n.body.push('elementBytes := uint64(unsafe.Sizeof(arg1))', {
        head: 'if elementBytes == 0',
        body: ['elementBytes = 1'],
    });
    check(
        n,
        goText`arg0 > ${maxCollectionLength} || uint64(arg0) > ${maxCollectionBytes} / elementBytes`,
        'ResourceLimit',
        JSON.stringify(arrayResourceMessage),
    );
}

function checkIndexes(n: NativeFunction): void {
    const { op, low } = n;
    const { source } = vectorArgument(n, op === '[]' ? 1 : 0);
    const length = low.code.go`int64(len(${source}))`;
    if (op === 'slice')
        return check(
            n,
            goText`arg1 < 0 || arg2 < arg1 || arg2 > ${length}`,
            'InvalidSlice',
            recordPayload(n, 'InvalidSlice', ['arg2', length, 'arg1']),
        );
    for (const index of op === '[]' ? ['arg0'] : ['arg1', 'arg2'])
        check(
            n,
            goText`${index} < 0 || ${index} >= ${length}`,
            'IndexOutOfBounds',
            recordPayload(n, 'IndexOutOfBounds', [index, length]),
        );
}

/** The layout of the vector that the lens in argument `k` is of, and its value. */
function vectorArgument({ low, abi }: NativeFunction, k: number): { vector: string; source: Expr } {
    const id = abi.arguments[k]!;
    const vector = low.layouts.endpoint(id, 'read');
    return { vector, source: readLens(low, goText`arg${k}`, id, vector) };
}

/** What the function returns once its arguments are known to be good, if Go has the native. */
function nativeResult(n: NativeFunction): Expr | undefined {
    const { low, op, abi, body } = n;
    const { type } = low.names;
    const { go, zero } = low.code;
    const table = tableNative(n);
    if (table !== undefined) return table;
    const builder = builderNative(n);
    if (builder !== undefined) return builder;
    const simple = simpleNative(
        low,
        op,
        abi.arguments.map((_, i) => `arg${i}`),
        abi.result,
        abi.arguments,
    );
    if (simple !== undefined) return simple;
    switch (op) {
        case '[]':
            body.push(go`at := &(${vectorArgument(n, 1).source})[arg0]`);
            return go`${type(abi.result)}{read: at${hasReplacement(n) ? ', replacement: at' : ''}}`;
        case 'slice': {
            const { vector, source } = vectorArgument(n, 0);
            body.push(go`header := ${vectorSlice(low, vector)}(${source}, arg1, arg2)`);
            return go`${type(abi.result)}{read: &header${hasReplacement(n) ? ', replacement: &header' : ''}}`;
        }
        case 'swapElements': {
            const { vector, source } = vectorArgument(n, 0);
            body.push(go`${swapElements(low, vector)}(${source}, arg1, arg2)`);
            return zero(abi.result);
        }
        case 'vectorPush': {
            // The longer slice goes back through the lens; the array may be its own already.
            const { vector, source } = vectorArgument(n, 0);
            flush(
                low,
                goText`arg0`,
                abi.arguments[0]!,
                { expression: go`append(${source}, arg1)`, layout: vector },
                body,
            );
            return zero(abi.result);
        }
        case 'vectorTakeLast': {
            const { vector, source } = vectorArgument(n, 0);
            const taken = go`${source}[len(${source})-1]`;
            flush(
                low,
                goText`arg0`,
                abi.arguments[0]!,
                { expression: go`${source}[:len(${source})-1]`, layout: vector },
                body,
            );
            return taken;
        }
        case 'vectorMove': {
            // The move rearranges the shared array in place, so the header is still right.
            const { vector, source } = vectorArgument(n, 0);
            body.push(go`${vectorMove(low, vector)}(${source}, arg1, arg2)`);
            return zero(abi.result);
        }
        case 'size':
            return go`int64(len(${vectorArgument(n, 0).source}))`;
        case 'stringFromUtf8': {
            const { vector, source } = vectorArgument(n, 0);
            return stringFromUtf8(low, abi.result, source, vector);
        }
        case 'dup':
            return duplicate(low, readLens(low, 'arg0', abi.arguments[0]!, abi.result), abi.result);
        case 'fst':
            return first(n);
    }
    return undefined;
}

/** Whether the lens that a native gives is written through a pointer of its own. */
const hasReplacement = ({ low, abi }: NativeFunction): boolean =>
    low.layouts.layout(abi.result).fields.some((f) => f.name === 'replacement');

/** The lens on a pair's first part. */
function first(n: NativeFunction): Expr {
    const { low, abi, body } = n;
    const { layout } = low.layouts;
    const { dot, go, member } = low.code;
    const input = layout(abi.arguments[0]!);
    const pointer = input.fields.find((f) => f.name === 'read');
    if (pointer?.kind !== 'pointer' || !pointer.layout) return dot('arg0', 'item0');
    const replacement = input.fields.find((f) => f.name === 'replacement');
    if (replacement?.kind === 'pointer' && replacement.layout)
        // Distinct replacement backing must preserve every untouched field.
        layout(replacement.layout)
            .fields.slice(1)
            .forEach((f) =>
                body.push(go`arg0.replacement.${member(f.name)} = arg0.read.${member(f.name)}`),
            );
    return go`${low.names.type(abi.result)}{read: &arg0.read.${member('item0')}${hasReplacement(n) ? go`, replacement: &arg0.${replacement ? 'replacement' : 'read'}.${member('item0')}` : ''}}`;
}
