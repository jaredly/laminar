import { wordOperations, wordConversions } from '@/src/backend/words.ts';
import { isWordStorage } from '@/src/scalars.ts';
import { intOperators } from '../numbers.ts';
import { infixImports } from '@/src/runtime-imports.ts';
import { cScalars } from '../names.ts';
import { cScalar } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { LowerContext } from './context.ts';

/** Native operations: the natives that take and return plain data, and the string-to-list conversion. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read. */
export function nativeFamily(ctx: LowerContext) {
    const {
        cc,
        drop,
        equalValues,
        isDirect,
        joinCode,
        layout,
        pairHelper,
        program,
        tagOf,
        tagValue,
        type,
        unionHelper,
        unsupported,
        use,
        variant,
        vectorArray,
        vectorPush,
        zero,
    } = ctx;
    /** `charList` consumes a string and builds its code points as a list, last first. */
    const charList = (result: string): string => {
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
                    cc`${type(result)} out = (${type(result)}){.tag=${tagValue(result, nil)}, .as.v${nil}=${zero(variant(result, nil).layout)}};`,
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
                            cc`out = (${type(result)}){.tag=${tagValue(result, cons)}, .as.v${cons}=cell};`,
                        ],
                    },
                    'free(points);',
                    cc`${use('string_drop')}(value);`,
                    'return out;',
                );
            },
            () => type(program.layouts.find((l) => l.kind === 'string')!.id),
        );
    };
    /** Natives that take and return plain data, by registered name. Lens natives are separate. */
    const simpleNative = (
        op: string,
        args: Expr[],
        result: string,
        parameters: readonly string[],
    ): Expr | undefined => {
        if ((op === '==' || op === '!=') && !isDirect(layout(parameters[0]!).kind)) {
            // The native consumes both operands, so the wrapper drops them after comparing.
            const id = parameters[0]!;
            const consuming = pairHelper('equals', id, (body) => {
                body.push(cc`_Bool same = ${equalValues('left', 'right', id)};`);
                drop({ expression: 'left', layout: id }, body);
                drop({ expression: 'right', layout: id }, body);
                body.push('return same;');
            });
            const same = cc`${consuming}(${args[0]}, ${args[1]})`;
            return op === '==' ? same : cc`(!${same})`;
        }
        const operands = parameters.length ? layout(parameters[0]!).kind : undefined;
        const binary = (spelled: string, left: Expr, right: Expr): Expr =>
            ctx.activeLocals
                ? ctx.activeLocals.binary(spelled, left, right)
                : intOperators[spelled]
                  ? cc`${intOperators[spelled]}(${left}, ${right})`
                  : cc`(${left} ${spelled} ${right})`;
        /** A constant the shared passes can fold into the operator it is given to. */
        const constant = (value: number | bigint): Expr =>
            ctx.activeLocals ? ctx.activeLocals.scalar(cScalar(value), value) : cScalar(value);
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
            if (op === '+' || op === '-' || op === '*')
                return wrapping(`int${op}`, args[0]!, args[1]!);
            if (op === '/') return cc`${use('int_div')}(${args[0]}, ${args[1]})`;
            if (op === '%') return cc`${use('int_rem')}(${args[0]}, ${args[1]})`;
            if (op === '~-') return wrapping('int-', constant(0n), args[0]!);
        }
        if (infixImports.includes(op)) return binary(op, args[0]!, args[1]!);
        // Times -1, which also swaps the two zeros.
        if (op === '~-') return binary('*', constant(-1), args[0]!);
        if (op === 'toFloat') return cc`(double)(${args[0]})`;
        if (op === 'charCode') return cc`(int64_t)(${args[0]})`;
        if (op === 'charFromCode') return cc`${use('char_of_int')}(${args[0]})`;
        if (op === 'round' || op === 'floor' || op === 'ceil' || op === 'trunc')
            return cc`${use(`float_${op}`)}(${args[0]})`;
        if (op === 'not') return cc`(!${args[0]})`;
        if (op === '%') return cc`fmod(${args[0]}, ${args[1]})`;
        if (op === 'charList') return cc`${charList(result)}(${args[0]})`;
        if (op === 'heapsize') return constant(0n);
        if (op === '[::]') return zero(result);
        if (op === '[:push:]') return cc`${vectorPush(result)}(${args[0]}, ${args[1]})`;
        if (op === 'array') return cc`${vectorArray(result)}(${args[0]}, ${args[1]})`;
        if (op === 'random')
            return cc`${unionHelper(
                'host_random',
                result,
                () => type(result),
                (body) =>
                    body.push(
                        'static uint32_t state = 0;',
                        {
                            head: 'if (value < 1 || value >= INT64_C(4294967296))',
                            body: ['abort();'],
                        },
                        {
                            head: 'if (state == 0)',
                            body: [
                                'const char *seed = getenv("LAMINAR_SEED");',
                                'state = seed ? (uint32_t)strtoul(seed, NULL, 10) : (uint32_t)time(NULL);',
                                { head: 'if (state == 0)', body: ['state = 2463534242u;'] },
                            ],
                        },
                        'state ^= state << 13;',
                        'state ^= state >> 17;',
                        'state ^= state << 5;',
                        'return (int64_t)(state % (uint32_t)value);',
                    ),
                () => type(parameters[0]!),
            )}(${args[0]})`;
        return undefined;
    };
    return { charList, simpleNative };
}
