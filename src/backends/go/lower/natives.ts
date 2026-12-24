import type { Expr } from '@/src/backend/imperative/code.ts';
import { wordConversions, wordOperations } from '@/src/backend/words.ts';
import { infixImports } from '@/src/runtime-imports.ts';
import { isWordStorage, type WordStorage } from '@/src/scalars.ts';
import { importNode } from '../reachable.ts';
import { goSyntax } from '../syntax.ts';
import { goScalars } from '../types.ts';
import { goWordHelper } from '../words.ts';
import { charList } from './conversions.ts';
import { equalValues } from './equality.ts';
import { hostNative } from './host-natives.ts';
import type { GoLowering } from './module.ts';
import { vectorArray } from './vectors.ts';

/** Natives that take and return plain data, by registered name. Lens natives are separate. */
export function simpleNative(
    low: GoLowering,
    op: string,
    args: Expr[],
    result: string,
    parameters: readonly string[],
): Expr | undefined {
    const { activeLocals, go, joinCode, zero } = low.code;
    const { hostFunction } = low.registry;
    if ((op === '==' || op === '!=') && parameters[0]) {
        const same = equalValues(low, args[0]!, args[1]!, parameters[0]);
        return op === '==' ? same : go`(!${same})`;
    }
    const operands = parameters[0] ? low.layouts.layout(parameters[0]).kind : undefined;
    const binary = (spelled: string, left: Expr, right: Expr): Expr =>
        activeLocals
            ? activeLocals.binary(spelled, left, right)
            : go`(${left} ${spelled} ${right})`;
    /** A constant the shared passes can fold into the operator it is given to. */
    const constant = (value: number | bigint): Expr => {
        const text = goSyntax.scalar(value);
        return activeLocals ? activeLocals.scalar(text, value) : text;
    };
    const converted = wordConversions[op];
    if (converted) return convertWord(low, args[0]!, operands as 'i64' | WordStorage, converted);
    if (isWordStorage(operands)) {
        const suffix = wordOperations[op];
        if (suffix) {
            const name = `laminar_${operands}_${suffix}`;
            const helper = hostFunction(name, () => goWordHelper(operands, suffix, name));
            return go`${helper}(${joinCode(args, ', ')})`;
        }
    }
    // Go wraps `+`, `-` and `*` itself. Dividing can panic, and a constant zero divisor
    // would not compile, so it is a call.
    if (operands === 'i64' && (op === '/' || op === '%')) {
        const name = op === '/' ? 'laminarDiv' : 'laminarRem';
        const helper = hostFunction(name, () => ({
            signature: `func ${name}(a int64, b int64) int64`,
            body: [`return a ${op} b`],
        }));
        return go`${helper}(${args[0]}, ${args[1]})`;
    }
    if (infixImports.includes(op)) return binary(op, args[0]!, args[1]!);
    if (op === '~-')
        return operands === 'i64'
            ? binary('-', constant(0n), args[0]!)
            : // Times -1, which also swaps the two zeros.
              binary('*', constant(-1), args[0]!);
    if (op === 'charCode') return go`${charCode(low)}(${args[0]})`;
    if (op === 'charFromCode') return go`${charFromCode(low)}(${args[0]})`;
    if (op === 'toFloat') return go`${toFloat(low)}(${args[0]})`;
    if (op === 'floor' || op === 'ceil' || op === 'trunc' || op === 'round')
        return roundToInt(low, op, args[0]!);
    if (op === 'not') return go`(!${args[0]})`;
    if (op === '%') return go`${floatRemainder(low)}(${args[0]}, ${args[1]})`;
    if (op === 'charList') return go`${charList(low, result)}(${args[0]})`;
    if (op === 'heapsize') return constant(0n);
    if (op === '[::]') return zero(result);
    if (op === '[:push:]') return go`append(${args[0]}, ${args[1]})`;
    if (op === 'array') return go`${vectorArray(low, result)}(${args[0]}, ${args[1]})`;
    return hostNative(low, op, args, result, parameters);
}

/** A call, as for `toFloat` below: converting a constant out of range will not compile. */
function convertWord(
    low: GoLowering,
    value: Expr,
    operand: 'i64' | WordStorage,
    converted: 'i64' | WordStorage,
): Expr {
    const to = goScalars[converted],
        from = goScalars[operand];
    const name = `laminar_${to}_of_${from}`;
    const helper = low.registry.hostFunction(name, () => ({
        signature: `func ${name}(x ${from}) ${to}`,
        body: [`return ${to}(x)`],
    }));
    return low.code.go`${helper}(${value})`;
}

/** A call, as for `toFloat` below. */
const charCode = (low: GoLowering): string =>
    low.registry.hostFunction('laminarCode', () => ({
        signature: 'func laminarCode(c rune) int64',
        body: ['return int64(c)'],
    }));

const charFromCode = (low: GoLowering): string =>
    low.registry.hostFunction('laminarChar', () => ({
        signature: 'func laminarChar(code int64) rune',
        body: [
            {
                head: 'if code < 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)',
                body: ['panic("no Char has this code")'],
            },
            'return rune(code)',
        ],
    }));

/**
 * A conversion of a constant is a constant to Go, which then refuses to divide by a zero one, so
 * this is a call.
 */
const toFloat = (low: GoLowering): string =>
    low.registry.hostFunction('laminarFloat', () => ({
        signature: 'func laminarFloat(x int64) float64',
        body: ['return float64(x)'],
    }));

function roundToInt(low: GoLowering, op: 'floor' | 'ceil' | 'trunc' | 'round', value: Expr): Expr {
    const { go } = low.code;
    const { hostFunction, pkg } = low.registry;
    const toInt = hostFunction('laminarInt', () => ({
        signature: 'func laminarInt(x float64) int64',
        body: [
            {
                // Written so that NaN fails too. Both bounds are exact.
                head: 'if !(x >= -9223372036854775808.0 && x < 9223372036854775808.0)',
                body: ['panic("no Int for this Float")'],
            },
            'return int64(x)',
        ],
    }));
    if (op !== 'round') {
        const rounded = { floor: 'Floor', ceil: 'Ceil', trunc: 'Trunc' }[op];
        pkg('math');
        return go`${toInt}(math.${rounded}(${value}))`;
    }
    const round = hostFunction('laminarRound', () => ({
        signature: 'func laminarRound(x float64) float64',
        uses: [importNode('math')],
        body: [
            // Halves go toward +Infinity.
            'rounded := math.Floor(x)',
            { head: 'if x-rounded >= 0.5', body: ['rounded++'] },
            'return rounded',
        ],
    }));
    return go`${toInt}(${round}(${value}))`;
}

/** math.Mod is a software loop; whole numbers, the common case, take the integer path. */
const floatRemainder = (low: GoLowering): string =>
    low.registry.hostFunction('laminarMod', () => ({
        signature: 'func laminarMod(a float64, b float64) float64',
        uses: [importNode('math')],
        body: [
            {
                head: 'if b != 0 && a == math.Trunc(a) && b == math.Trunc(b) && math.Abs(a) < 9007199254740992 && math.Abs(b) < 9007199254740992',
                body: [
                    'r := float64(int64(a) % int64(b))',
                    // The result keeps the dividend's sign, even for zero.
                    {
                        head: 'if r == 0 && math.Signbit(a)',
                        body: ['return math.Copysign(0, -1)'],
                    },
                    'return r',
                ],
            },
            'return math.Mod(a, b)',
        ],
    }));
