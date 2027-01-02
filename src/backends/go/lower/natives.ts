import type { Expr } from '@/src/backend/imperative/code.ts';
import { wordConversions, wordOperations } from '@/src/backend/words.ts';
import { floatFunctions, infixImports } from '@/src/runtime-imports.ts';
import { isWordStorage, type WordStorage } from '@/src/scalars.ts';
import { importNode } from '../reachable.ts';
import { goSyntax } from '../syntax.ts';
import { goScalars } from '../types.ts';
import { goWordHelper } from '../words.ts';
import { charList } from './conversions.ts';
import { goText } from './code.ts';
import { equalValues } from './equality.ts';
import { hostNative } from './host-natives.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { vectorArray, vectorReverse } from './vectors.ts';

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
    // A call, because Go would refuse to convert the constant itself to an unsigned type.
    if (op === 'intMin' || op === 'intMax') {
        const name = op === 'intMin' ? 'laminarIntMin' : 'laminarIntMax';
        const value = op === 'intMin' ? '-9223372036854775808' : '9223372036854775807';
        const helper = low.registry.hostFunction(name, () => ({
            signature: `func ${name}() int64`,
            body: [`return ${value}`],
        }));
        return go`${helper}()`;
    }
    if (op === 'toFloat') return go`${toFloat(low)}(${args[0]})`;
    if (op === 'floor' || op === 'ceil' || op === 'trunc' || op === 'round')
        return roundToInt(low, op, args[0]!);
    if (floatFunctions.has(op)) {
        low.registry.pkg('math');
        return go`math.${op[0]!.toUpperCase() + op.slice(1)}(${args[0]})`;
    }
    if (op === 'floatToBits') {
        low.registry.pkg('math');
        const helper = low.registry.hostFunction('laminarFloatBits', () => ({
            signature: 'func laminarFloatBits(x float64) uint64',
            body: [
                { head: 'if math.IsNaN(x)', body: ['return 0x7FF8000000000000'] },
                'return math.Float64bits(x)',
            ],
        }));
        return go`${helper}(${args[0]})`;
    }
    if (op === 'floatFromBits') {
        low.registry.pkg('math');
        const helper = low.registry.hostFunction('laminarFloatFromBits', () => ({
            signature: 'func laminarFloatFromBits(x uint64) float64',
            body: ['return math.Float64frombits(x)'],
        }));
        return go`${helper}(${args[0]})`;
    }
    if (op === 'u64MulHigh') {
        low.registry.pkg('math/bits');
        const helper = hostFunction('laminarU64MulHigh', () => ({
            signature: 'func laminarU64MulHigh(x, y uint64) uint64',
            uses: [importNode('math/bits')],
            body: ['hi, _ := bits.Mul64(x, y)', 'return hi'],
        }));
        return go`${helper}(${args[0]}, ${args[1]})`;
    }
    if (op === 'not') return go`(!${args[0]})`;
    if (op === '%') return go`${floatRemainder(low)}(${args[0]}, ${args[1]})`;
    if (op === 'charList') return go`${charList(low, result)}(${args[0]})`;
    if (op === 'stringByteCount') return go`int64(len(${args[0]}))`;
    if (op === 'stringCompare') {
        low.registry.pkg('strings');
        return go`int64(strings.Compare(${args[0]}, ${args[1]}))`;
    }
    if (op === 'stringCharCount') return go`${stringCharCount(low)}(${args[0]})`;
    if (op === 'stringSplit') return go`${stringSplit(low, result)}(${args[0]}, ${args[1]})`;
    if (op === 'stringJoin')
        return go`${stringJoin(low, parameters[0]!, parameters[1]!)}(${args[0]}, ${args[1]})`;
    if (op === 'stringStripPrefix')
        return go`${stringStripPrefix(low, result)}(${args[0]}, ${args[1]})`;
    if (op === 'stringToUtf8') return go`${low.names.type(result)}(${args[0]})`;
    if (op === 'heapsize') return constant(0n);
    if (op === '[::]') return zero(result);
    if (op === '[:push:]') return go`append(${args[0]}, ${args[1]})`;
    if (op === '[:reverse:]') return go`${vectorReverse(low, result)}(${args[0]})`;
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

/** `String.split`: literal fields, or one string per scalar for an empty separator. */
function stringSplit(low: GoLowering, result: string): string {
    const { layout, tagOf, variant } = low.layouts;
    const { type, tagValue } = low.names;
    const { go, member, tagged } = low.code;
    const nil = tagOf(result, 'nil'),
        cons = tagOf(result, 'cons');
    const cell = variant(result, cons);
    if (!cell.boxed) return unsupported('List cells must be boxed');
    const fields = layout(cell.layout).fields;
    if (fields.length !== 2) return unsupported('List cons payload must be a pair');
    const headField = fields[0]!.name,
        tailField = fields[1]!.name;
    return low.registry.unionHelper('string_split', result, (name) => {
        low.registry.pkg('strings');
        return {
            signature: goText`func ${name}(text string, separator string) ${type(result)}`,
            body: [
                'var pieces []string',
                {
                    head: 'if separator == ""',
                    body: [
                        {
                            head: 'for _, value := range text',
                            body: ['pieces = append(pieces, string(value))'],
                        },
                    ],
                },
                { head: 'else', body: ['pieces = strings.Split(text, separator)'] },
                go`out := ${type(result)}{${member('tag')}: ${tagValue(result, nil)}}`,
                {
                    head: 'for n := len(pieces) - 1; n >= 0; n--',
                    body: [
                        go`cell := new(${type(cell.layout)})`,
                        go`*cell = ${type(cell.layout)}{${member(headField)}: pieces[n], ${member(tailField)}: out}`,
                        go`out = ${tagged(result, cons, 'cell')}`,
                    ],
                },
                'return out',
            ],
        };
    });
}

/** `String.join`: a strings.Builder appends each part and separator once. */
function stringJoin(low: GoLowering, listId: string, stringId: string): string {
    const { layout, tagOf, variant } = low.layouts;
    const { type, tagValue } = low.names;
    const { dot, go, payload } = low.code;
    const cons = tagOf(listId, 'cons');
    const cell = variant(listId, cons);
    if (!cell.boxed) return unsupported('List cells must be boxed');
    const fields = layout(cell.layout).fields;
    if (fields.length !== 2) return unsupported('List cons payload must be a pair');
    const headField = fields[0]!.name,
        tailField = fields[1]!.name;
    return low.registry.unionHelper('string_join', listId, (name) => {
        low.registry.pkg('strings');
        return {
            signature: goText`func ${name}(parts ${type(listId)}, separator ${type(stringId)}) ${type(stringId)}`,
            body: [
                'var builder strings.Builder',
                'first := true',
                {
                    head: go`for ${dot('parts', 'tag')} == ${tagValue(listId, cons)}`,
                    body: [
                        'if !first { builder.WriteString(separator) }',
                        go`builder.WriteString(${dot(payload('parts', listId, cons), headField)})`,
                        'first = false',
                        go`parts = ${dot(payload('parts', listId, cons), tailField)}`,
                    ],
                },
                'return builder.String()',
            ],
        };
    });
}

/** `String.stripPrefix`: the suffix in `Some` when the prefix matches, else `None`. */
function stringStripPrefix(low: GoLowering, result: string): string {
    const { tagOf, variant } = low.layouts;
    const { type } = low.names;
    const { go, tagged, zero } = low.code;
    const some = tagOf(result, 'Some'),
        none = tagOf(result, 'None');
    const someVariant = variant(result, some),
        noneVariant = variant(result, none);
    if (someVariant.boxed || noneVariant.boxed)
        return unsupported('Option payload must be stored by value');
    return low.registry.unionHelper('string_strip_prefix', result, (name) => ({
        signature: goText`func ${name}(text string, prefix string) ${type(result)}`,
        body: [
            {
                head: 'if len(prefix) <= len(text) && text[:len(prefix)] == prefix',
                body: [go`return ${tagged(result, some, 'text[len(prefix):]')}`],
            },
            go`return ${tagged(result, none, zero(noneVariant.layout))}`,
        ],
    }));
}

/** `String.fromUtf8` of a vector that the caller keeps. */
export function stringFromUtf8(low: GoLowering, result: string, bytes: Expr, vector: string): Expr {
    const { layout, tagOf, variant } = low.layouts;
    const { type } = low.names;
    const { go, member, tagged } = low.code;
    const ok = tagOf(result, 'Ok'),
        err = tagOf(result, 'Err');
    const error = variant(result, err);
    if (variant(result, ok).boxed || error.boxed)
        return unsupported('Result payloads must be stored by value');
    const offset = layout(error.layout).fields[0]!.name;
    const helper = low.registry.unionHelper('string_from_utf8', result, (name) => {
        low.registry.pkg('unicode/utf8');
        return {
            signature: goText`func ${name}(bytes ${type(vector)}) ${type(result)}`,
            body: [
                {
                    head: 'for i := 0; i < len(bytes);',
                    body: [
                        'c, size := utf8.DecodeRune(bytes[i:])',
                        {
                            // U+FFFD itself takes three bytes.
                            head: 'if c == utf8.RuneError && size == 1',
                            body: [
                                go`return ${tagged(result, err, go`${type(error.layout)}{${member(offset)}: int64(i)}`)}`,
                            ],
                        },
                        'i += size',
                    ],
                },
                go`return ${tagged(result, ok, 'string(bytes)')}`,
            ],
        };
    });
    return go`${helper}(${bytes})`;
}

/** `String.charCount`: the number of Unicode scalar values in a string. */
const stringCharCount = (low: GoLowering): string =>
    low.registry.hostFunction('laminarStringChars', () => ({
        signature: 'func laminarStringChars(value string) int64',
        body: ['var count int64', { head: 'for range value', body: ['count++'] }, 'return count'],
    }));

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
