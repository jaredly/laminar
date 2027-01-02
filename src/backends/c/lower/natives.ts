import { wordOperations, wordConversions } from '@/src/backend/words.ts';
import { isWordStorage } from '@/src/scalars.ts';
import { intOperators } from '../numbers.ts';
import { floatFunctions, infixImports } from '@/src/runtime-imports.ts';
import { cScalars } from '../names.ts';
import { cScalar } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import { equalValues, isDirect } from './equality.ts';
import { countCopy } from './counters.ts';
import { unsupported } from './layouts.ts';
import { drop } from './ownership.ts';
import { vectorArray, vectorPush, vectorReverse } from './vectors.ts';
import type { CLowering } from './module.ts';

/** `charList` consumes a string and builds its code points as a list, last first. */
function charList(low: CLowering, result: string): string {
    const { program, tagOf, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { caseMember, cc, zero } = low.code;
    const { unionHelper } = low.registry;
    const nil = tagOf(result, 'nil'),
        cons = tagOf(result, 'cons'),
        cell = variant(result, cons);
    if (!cell.boxed) return unsupported('List cells must be boxed');
    return unionHelper(
        'char_list',
        result,
        () => type(result),
        (body) => {
            body.pop();
            body.push(
                cc`${type(result)} out = (${type(result)}){.tag=${tagValue(result, nil)}, .as.${caseMember(result, nil)}=${zero(variant(result, nil).layout)}};`,
                // Decoded forward, then consed from the end.
                'size_t length = value ? value->length : 0;',
                'uint32_t *points = length <= SIZE_MAX / sizeof *points ? malloc(length ? length * sizeof *points : 1) : NULL;',
                {
                    head: 'if (!points)',
                    body: [cc`${use('laminar_out_of_memory')}("string to list conversion");`],
                },
                'size_t count = 0;',
                {
                    head: 'for (size_t i = 0; i < length;)',
                    body: [
                        cc`i += ${use('utf8_decode')}(value->bytes + i, length - i, &points[count++]);`,
                    ],
                },
                {
                    head: 'while (count > 0)',
                    body: [
                        cc`${type(cell.layout)} *cell = ${use('allocate_context')}(sizeof *cell);`,
                        cc`*cell = (${type(cell.layout)}){points[--count], out};`,
                        cc`out = (${type(result)}){.tag=${tagValue(result, cons)}, .as.${caseMember(result, cons)}=cell};`,
                    ],
                },
                'free(points);',
                cc`${use('string_drop')}(value);`,
                'return out;',
            );
        },
        () => type(program.layouts.find((l) => l.kind === 'string')!.id),
    );
}

/** `String.split`: fields separated by literal, non-overlapping delimiter matches. */
function stringSplit(low: CLowering, result: string, parameters: readonly string[]): string {
    const { tagOf, variant } = low.layouts;
    const { type, use, tagValue } = low.names;
    const { caseMember, cc } = low.code;
    const stringId = parameters[0]!;
    const nil = tagOf(result, 'nil'),
        cons = tagOf(result, 'cons');
    const cell = variant(result, cons);
    if (!cell.boxed) return unsupported('List cells must be boxed');
    return low.registry.nativeHelper(
        'string_split',
        result,
        () => type(result),
        () => `${type(stringId)} text, ${type(stringId)} separator`,
        (body) => {
            const stringNew = use('string_new');
            const allocate = use('allocate_context');
            const oom = use('laminar_out_of_memory');
            const nilZero = low.code.zero(variant(result, nil).layout);
            body.push(
                'size_t n = text ? text->length : 0;',
                'size_t m = separator ? separator->length : 0;',
                'const char *base = text ? (const char *)text->bytes : "";',
                'const char *sep = separator ? (const char *)separator->bytes : "";',
                'size_t count = 0;',
                {
                    head: 'if (m == 0)',
                    body: [
                        {
                            head: 'for (size_t i = 0; i < n;)',
                            body: [
                                'unsigned char lead = (unsigned char)base[i];',
                                'size_t width = lead < 128 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4;',
                                'if (width > n - i) width = n - i;',
                                'i += width;',
                                'count++;',
                            ],
                        },
                    ],
                },
                {
                    head: 'else',
                    body: [
                        'count = 1;',
                        {
                            head: 'for (size_t i = 0; i + m <= n;)',
                            body: [
                                {
                                    head: 'if (memcmp(base + i, sep, m) == 0)',
                                    body: ['count++;', 'i += m;'],
                                },
                                { head: 'else', body: ['i++;'] },
                            ],
                        },
                    ],
                },
                cc`${type(stringId)} *pieces = NULL;`,
                `if (count > SIZE_MAX / sizeof *pieces) ${oom}("string split");`,
                cc`pieces = malloc(count ? count * sizeof *pieces : 1);`,
                `if (!pieces) ${oom}("string split");`,
                'size_t filled = 0;',
                {
                    head: 'if (m == 0)',
                    body: [
                        {
                            head: 'for (size_t i = 0; i < n;)',
                            body: [
                                'unsigned char lead = (unsigned char)base[i];',
                                'size_t width = lead < 128 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4;',
                                'if (width > n - i) width = n - i;',
                                cc`pieces[filled++] = ${stringNew}(base + i, width);`,
                                'i += width;',
                            ],
                        },
                    ],
                },
                {
                    head: 'else',
                    body: [
                        'size_t start = 0;',
                        {
                            head: 'for (size_t i = 0; i + m <= n;)',
                            body: [
                                {
                                    head: 'if (memcmp(base + i, sep, m) == 0)',
                                    body: [
                                        cc`pieces[filled++] = ${stringNew}(base + start, i - start);`,
                                        'i += m;',
                                        'start = i;',
                                    ],
                                },
                                { head: 'else', body: ['i++;'] },
                            ],
                        },
                        cc`pieces[filled++] = ${stringNew}(base + start, n - start);`,
                    ],
                },
                cc`${type(result)} out = (${type(result)}){.tag = ${tagValue(result, nil)}, .as.${caseMember(result, nil)} = ${nilZero}};`,
                {
                    head: 'for (size_t k = filled; k > 0; k--)',
                    body: [
                        cc`${type(cell.layout)} *cell = ${allocate}(sizeof *cell);`,
                        cc`*cell = (${type(cell.layout)}){pieces[k - 1], out};`,
                        cc`out = (${type(result)}){.tag = ${tagValue(result, cons)}, .as.${caseMember(result, cons)} = cell};`,
                    ],
                },
                'free(pieces);',
            );
            drop(low, { expression: 'text', layout: stringId }, body);
            drop(low, { expression: 'separator', layout: stringId }, body);
            body.push('return out;');
        },
    );
}

/** `String.join`: append every part and separator into one builder. */
function stringJoin(low: CLowering, parameters: readonly string[]): string {
    const { layout, tagOf, variant } = low.layouts;
    const { type, use, tagValue } = low.names;
    const { caseMember, cc } = low.code;
    const listId = parameters[0]!,
        stringId = parameters[1]!;
    const cons = tagOf(listId, 'cons');
    const cell = variant(listId, cons);
    if (!cell.boxed) return unsupported('List cells must be boxed');
    const fields = layout(cell.layout).fields;
    if (fields.length !== 2) return unsupported('List cons payload must be a pair');
    const headField = fields[0]!.name,
        tailField = fields[1]!.name;
    return low.registry.nativeHelper(
        'string_join',
        listId,
        () => type(stringId),
        () => `${type(listId)} parts, ${type(stringId)} separator`,
        (body) => {
            const bytes = use('builder_bytes');
            const finish = use('builder_finish');
            body.push(
                'string_builder builder = {0};',
                'int first = 1;',
                cc`${type(listId)} cursor = parts;`,
                {
                    head: cc`while (cursor.tag == ${tagValue(listId, cons)})`,
                    body: [
                        cc`${type(cell.layout)} *cell = cursor.as.${caseMember(listId, cons)};`,
                        `if (!first) ${bytes}(&builder, separator ? (const char *)separator->bytes : "", separator ? separator->length : 0);`,
                        cc`${type(stringId)} piece = cell->${headField};`,
                        `if (piece) ${bytes}(&builder, (const char *)piece->bytes, piece->length);`,
                        'first = 0;',
                        cc`cursor = cell->${tailField};`,
                    ],
                },
                cc`${type(stringId)} out = ${finish}(&builder);`,
            );
            drop(low, { expression: 'parts', layout: listId }, body);
            drop(low, { expression: 'separator', layout: stringId }, body);
            body.push('return out;');
        },
    );
}

/** `String.stripPrefix`: `Some` of the suffix after a matching prefix, else `None`. */
function stringStripPrefix(low: CLowering, result: string, parameters: readonly string[]): string {
    const { tagOf, variant } = low.layouts;
    const { type, use, tagValue } = low.names;
    const { caseMember, cc, zero } = low.code;
    const stringId = parameters[0]!;
    const someN = tagOf(result, 'Some'),
        noneN = tagOf(result, 'None');
    const some = variant(result, someN),
        none = variant(result, noneN);
    return low.registry.nativeHelper(
        'string_strip_prefix',
        result,
        () => type(result),
        () => `${type(stringId)} text, ${type(stringId)} prefix`,
        (body) => {
            const stringNew = use('string_new');
            const allocate = use('allocate_context');
            body.push(
                'size_t n = text ? text->length : 0;',
                'size_t p = prefix ? prefix->length : 0;',
                'const char *base = text ? (const char *)text->bytes : "";',
                'const char *pre = prefix ? (const char *)prefix->bytes : "";',
                '_Bool matches = n >= p && (p == 0 || memcmp(base, pre, p) == 0);',
                cc`${type(result)} out;`,
                {
                    head: 'if (matches)',
                    body: [
                        cc`${type(some.layout)} rest = ${stringNew}(base + p, n - p);`,
                        ...(some.boxed
                            ? [
                                  cc`${type(some.layout)} *box = ${allocate}(sizeof *box);`,
                                  '*box = rest;',
                                  cc`out = (${type(result)}){.tag = ${tagValue(result, someN)}, .as.${caseMember(result, someN)} = box};`,
                              ]
                            : [
                                  cc`out = (${type(result)}){.tag = ${tagValue(result, someN)}, .as.${caseMember(result, someN)} = rest};`,
                              ]),
                    ],
                },
                {
                    head: 'else',
                    body: [
                        cc`out = (${type(result)}){.tag = ${tagValue(result, noneN)}, .as.${caseMember(result, noneN)} = ${zero(none.layout)}};`,
                    ],
                },
            );
            drop(low, { expression: 'text', layout: stringId }, body);
            drop(low, { expression: 'prefix', layout: stringId }, body);
            body.push('return out;');
        },
    );
}

/** `String.toUtf8` copies the bytes: a vector's buffer is a block of its own. */
function stringToUtf8(low: CLowering, result: string, parameters: readonly string[]): string {
    const { type, use } = low.names;
    const { cc } = low.code;
    const stringId = parameters[0]!;
    return low.registry.nativeHelper(
        'string_to_utf8',
        result,
        () => type(result),
        () => `${type(stringId)} text`,
        (body) => {
            body.push(cc`${type(result)} out = {0};`, {
                head: 'if (text)',
                body: [
                    'out.length = out.capacity = text->length;',
                    cc`out.elements = ${use('allocate_context')}(out.length);`,
                    'memcpy(out.elements, text->bytes, out.length);',
                    ...countCopy(low, 'out.length'),
                ],
            });
            drop(low, { expression: 'text', layout: stringId }, body);
            body.push('return out;');
        },
    );
}

/** `String.fromUtf8` of a vector that the caller keeps. */
export function stringFromUtf8(low: CLowering, result: string, bytes: Expr, vector: string): Expr {
    const { tagOf, variant } = low.layouts;
    const { type, use, tagValue } = low.names;
    const { caseMember, cc } = low.code;
    const okN = tagOf(result, 'Ok'),
        errN = tagOf(result, 'Err');
    const ok = variant(result, okN),
        err = variant(result, errN);
    if (ok.boxed || err.boxed) return unsupported('Result payloads must be stored by value');
    const helper = low.registry.nativeHelper(
        'string_from_utf8',
        result,
        () => type(result),
        () => `${type(vector)} bytes`,
        (body) =>
            body.push(
                cc`size_t valid = ${use('lm_utf8_valid_length')}(bytes.elements, bytes.length);`,
                {
                    head: 'if (valid != bytes.length)',
                    body: [
                        cc`return (${type(result)}){.tag = ${tagValue(result, errN)}, .as.${caseMember(result, errN)} = (${type(err.layout)}){(int64_t)valid}};`,
                    ],
                },
                cc`return (${type(result)}){.tag = ${tagValue(result, okN)}, .as.${caseMember(result, okN)} = ${use('string_new')}((const char *)bytes.elements, bytes.length)};`,
            ),
    );
    return cc`${helper}(${bytes})`;
}

/** Natives that take and return plain data, by registered name. Lens natives are separate. */
export function simpleNative(
    low: CLowering,
    op: string,
    args: Expr[],
    result: string,
    parameters: readonly string[],
): Expr | undefined {
    const { layout } = low.layouts;
    const { use } = low.names;
    const { activeLocals, cc, joinCode, zero } = low.code;
    const { pairHelper } = low.registry;
    if ((op === '==' || op === '!=') && !isDirect(layout(parameters[0]!).kind)) {
        // The native consumes both operands, so the wrapper drops them after comparing.
        const id = parameters[0]!;
        const consuming = pairHelper('equals', id, (body) => {
            body.push(cc`_Bool same = ${equalValues(low, 'left', 'right', id)};`);
            drop(low, { expression: 'left', layout: id }, body);
            drop(low, { expression: 'right', layout: id }, body);
            body.push('return same;');
        });
        const same = cc`${consuming}(${args[0]}, ${args[1]})`;
        return op === '==' ? same : cc`(!${same})`;
    }
    const operands = parameters.length ? layout(parameters[0]!).kind : undefined;
    const binary = (spelled: string, left: Expr, right: Expr): Expr =>
        activeLocals
            ? activeLocals.binary(spelled, left, right)
            : intOperators[spelled]
              ? cc`${intOperators[spelled]}(${left}, ${right})`
              : cc`(${left} ${spelled} ${right})`;
    /** A constant the shared passes can fold into the operator it is given to. */
    const constant = (value: number | bigint): Expr =>
        activeLocals ? activeLocals.scalar(cScalar(value), value) : cScalar(value);
    const wrapping = (spelled: string, left: Expr, right: Expr): Expr => {
        use(intOperators[spelled]!);
        return binary(spelled, left, right);
    };
    const converted = wordConversions[op];
    if (converted) return cc`(${cScalars[converted]})(${args[0]})`;
    if (isWordStorage(operands)) {
        const comparison = { '<': 'lt', '>': 'gt', '<=': 'le', '>=': 'ge' }[op];
        const suffix = comparison ?? wordOperations[op];
        if (suffix) return cc`${use(`${operands}_${suffix}`)}(${joinCode(args, ', ')})`;
    }
    if (operands === 'i64') {
        if (op === '+' || op === '-' || op === '*') return wrapping(`int${op}`, args[0]!, args[1]!);
        if (op === '/') return cc`${use('int_div')}(${args[0]}, ${args[1]})`;
        if (op === '%') return cc`${use('int_rem')}(${args[0]}, ${args[1]})`;
        if (op === '~-') return wrapping('int-', constant(0n), args[0]!);
    }
    if (infixImports.includes(op)) return binary(op, args[0]!, args[1]!);
    // Times -1, which also swaps the two zeros.
    if (op === '~-') return binary('*', constant(-1), args[0]!);
    if (op === 'intMin') return constant(-(1n << 63n));
    if (op === 'intMax') return constant((1n << 63n) - 1n);
    if (op === 'toFloat') return cc`(double)(${args[0]})`;
    if (op === 'charCode') return cc`(int64_t)(${args[0]})`;
    if (op === 'charFromCode') return cc`${use('char_of_int')}(${args[0]})`;
    if (op === 'round' || op === 'floor' || op === 'ceil' || op === 'trunc')
        return cc`${use(`float_${op}`)}(${args[0]})`;
    if (floatFunctions.has(op)) return cc`${op}(${args[0]})`;
    if (op === 'floatToBits') return cc`${use('float_to_bits')}(${args[0]})`;
    if (op === 'floatFromBits') return cc`${use('float_from_bits')}(${args[0]})`;
    if (op === 'u64MulHigh') return cc`${use('u64_mul_high')}(${args[0]}, ${args[1]})`;
    if (op === 'not') return cc`(!${args[0]})`;
    if (op === '%') return cc`fmod(${args[0]}, ${args[1]})`;
    if (op === 'charList') return cc`${charList(low, result)}(${args[0]})`;
    if (op === 'stringCharCount') return cc`${use('string_char_count')}(${args[0]})`;
    if (op === 'stringByteCount') return cc`${use('string_byte_count')}(${args[0]})`;
    if (op === 'stringCompare') return cc`${use('string_compare')}(${args[0]}, ${args[1]})`;
    if (op === 'stringSplit')
        return cc`${stringSplit(low, result, parameters)}(${args[0]}, ${args[1]})`;
    if (op === 'stringJoin') return cc`${stringJoin(low, parameters)}(${args[0]}, ${args[1]})`;
    if (op === 'stringStripPrefix')
        return cc`${stringStripPrefix(low, result, parameters)}(${args[0]}, ${args[1]})`;
    if (op === 'stringToUtf8') return cc`${stringToUtf8(low, result, parameters)}(${args[0]})`;
    if (op === 'heapsize') return constant(0n);
    if (op === '[::]') return zero(result);
    if (op === '[:push:]') return cc`${vectorPush(low, result)}(${args[0]}, ${args[1]})`;
    if (op === '[:reverse:]') return cc`${vectorReverse(low, result)}(${args[0]})`;
    if (op === 'array') return cc`${vectorArray(low, result)}(${args[0]}, ${args[1]})`;
    return undefined;
}
