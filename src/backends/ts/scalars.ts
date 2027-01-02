import type { DisplayShape } from '@/src/display-shape.ts';
import type { SemanticType, SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { Instance, EncodedLiteral } from '@/src/typed-ir/typed-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { printExpression, type Expression } from './syntax.ts';
import { floatFunctions, requireImport } from '@/src/runtime-imports.ts';
import { nativeNamesInCategory } from '@/src/native-semantics.ts';
import { withoutNativePrefix } from '@/src/definition-names.ts';
import { createsHashTable, hashKeyType } from './hashers.ts';
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
const arithmetic = new Set(nativeNamesInCategory('arithmetic'));
const taskNatives = new Set(nativeNamesInCategory('task'));
const tableNatives = new Set([
    'mapInsert',
    'mapRemove',
    'mapClear',
    'mapKeys',
    'mapValues',
    'mapEntries',
    'setInsert',
    'setRemove',
    'setClear',
    'setToList',
]);
export function scalarLowering(
    exact: boolean,
    flow: (t: SemanticFlow) => string,
    dictionary: (t: SemanticType) => string,
    hashKey: (t: SemanticType) => string,
    cast: (value: string, type: string) => string,
    suspending: boolean,
    javascript: boolean,
    /** What a failed `assertEqual` needs to know of its operands' type. */
    shape: (t: SemanticType) => DisplayShape,
    copy: (type: SemanticType, value: Expression) => Expression,
    copier: (type: SemanticType) => string | undefined,
) {
    const literal = (v: EncodedLiteral | boolean | string | null): string => {
        if (v === null || typeof v !== 'object') return q(v);
        if ('int' in v) {
            if (!exact && !Number.isSafeInteger(Number(v.int)))
                throw new BackendDiagnostic(
                    'int-range',
                    'Int literal exceeds the safe range; use exact integers',
                );
            return v.int + (exact ? 'n' : '');
        }
        if ('word' in v) return v.word + (v.type === 'U64' ? 'n' : '');
        if ('char' in v) return `new Char(${v.char.codePointAt(0)})`;
        return v.number === '-0' ? '-0' : v.number;
    };
    /** The operation itself. Used both for a first-class native and for a direct call. */
    const nativeExpression = (
        instance: Instance,
        values: readonly Expression[],
        capturedHash?: string,
    ): Expression => {
        const operands = values.map((v) => printExpression(v));
        const text = (source: string): Expression => ({ kind: 'verbatim-literal', source });
        const call = (source: string, args: Expression[]): Expression => ({
            kind: 'call',
            callee: text(source),
            args,
        });
        requireImport(instance.definition, 'ts');
        const n = withoutNativePrefix(instance.definition),
            t = instance.type;
        if (t.tag !== 'fn') return fail('Native is not callable');
        // The runtime's task/host natives already yield; they have no direct expression.
        if (taskNatives.has(n) || (suspending && (n === 'getInput' || n === 'waitKey')))
            return fail('A suspending native needs its runtime call form');
        const [a, b, c] = operands;
        const operand = t.args[0];
        const ot = operand?.tag === 'plain' ? operand.value : undefined;
        let e = '';
        if (arithmetic.has(n))
            e =
                n === '~-'
                    ? `${dictionary(ot!)}.neg(${a})`
                    : `${dictionary(ot!)}.binary(${q(n)},${a},${b})`;
        if (arithmetic.has(n) && ot?.tag === 'con') {
            const big = ot.name === 'U64' || (ot.name === 'Int' && exact),
                word = ['U8', 'U32', 'U64'].includes(ot.name);
            const left = word && !big ? call('BigInt', [values[0]!]) : values[0]!;
            const right = word && !big ? call('BigInt', [values[1]!]) : values[1]!;
            const raw: Expression =
                n === '~-'
                    ? { kind: 'unary', operator: '-', value: left }
                    : { kind: 'binary', operator: n as '+' | '-' | '*' | '/' | '%', left, right };
            let result =
                ot.name === 'Float'
                    ? raw
                    : ot.name === 'Int' && !exact
                      ? call('checkedInt', [n === '/' ? call('Math.trunc', [raw]) : raw])
                      : call(word ? 'BigInt.asUintN' : 'BigInt.asIntN', [
                            text(
                                word
                                    ? ot.name === 'U8'
                                        ? '8'
                                        : ot.name === 'U32'
                                          ? '32'
                                          : '64'
                                    : '64',
                            ),
                            raw,
                        ]);
            if (word && !big) result = call('Number', [result]);
            // Conditional diagnostics duplicate operands only after they have been
            // materialized; leave these complex operations at an opaque boundary.
            if ((n === '/' || n === '%') && ot.name !== 'Float' && t.throws)
                e = `(Object.is(${b}, ${big ? '0n' : '0'}) ? scalarError('DivisionByZero') : ${printExpression(result)})`;
            else return result;
        } else if (arithmetic.has(n)) {
        } else if (['==', '!=', 'assertEqual'].includes(n))
            e =
                n === 'assertEqual'
                    ? `(scalarEqual(${a},${b}) ? null : scalarError('AssertionFailed', 'assertEqual failed\\n  actual:   ' + scalarDescribe(${a},${q(shape(ot!))}) + '\\n  expected: ' + scalarDescribe(${b},${q(shape(ot!))})))`
                    : `${n === '!=' ? '!' : ''}scalarEqual(${a},${b})`;
        else if (['<', '>', '<=', '>='].includes(n) && ot?.tag === 'variable')
            e = `scalarOrder(${q(n)},${a},${b})`;
        else if (['<', '>', '<=', '>='].includes(n))
            if (ot?.tag === 'con' && ot.name === 'Char') e = `(${a}.code ${n} ${b}.code)`;
            else
                return {
                    kind: 'binary',
                    operator: n as '<' | '>' | '<=' | '>=',
                    left: values[0]!,
                    right: values[1]!,
                };
        else if (n === 'not') e = `!${a}`;
        else if (n === 'assert')
            e = `(${a} ? null : scalarError('AssertionFailed','The condition is false'))`;
        else if (n === 'panic') e = `scalarError('Panic',${a})`;
        else if (n === 'toFloat') e = `Number(${a})`;
        // Default integers hold only the safe ones.
        else if (n === 'intMin') e = exact ? '-9223372036854775808n' : '-9007199254740991';
        else if (n === 'intMax') e = exact ? '9223372036854775807n' : '9007199254740991';
        else if (n === 'floatToBits') e = `floatToBits(${a})`;
        else if (n === 'floatFromBits') e = `floatFromBits(${a})`;
        else if (n === 'u64MulHigh') e = `u64MulHigh(${a},${b})`;
        else if (floatFunctions.has(n)) e = `Math.${n}(${a})`;
        else if (n === 'heapsize') e = exact ? '0n' : '0';
        else if (['round', 'floor', 'ceil', 'trunc'].includes(n))
            e = cast(`roundInt(${q(n)},${a},${exact})`, exact ? 'bigint' : 'number');
        else if (n === 'charCode') e = exact ? `BigInt(${a}.code)` : `${a}.code`;
        else if (n === 'charFromCode')
            e = `((Number(${a}) < 0 || Number(${a}) > 1114111 || (Number(${a}) >= 55296 && Number(${a}) <= 57343)) ? scalarError('InvalidCharCode',${a}) : new Char(Number(${a})))`;
        else if (['toU8', 'toU32', 'toU64', 'toInt'].includes(n)) {
            const bits = n === 'toU8' ? 8 : n === 'toU32' ? 32 : 64;
            const integer =
                ot?.tag === 'variable' ? `${dictionary(ot)}.integer(${a})` : `BigInt(${a})`;
            e =
                n === 'toInt'
                    ? exact
                        ? `BigInt.asIntN(64,${integer})`
                        : `checkedInt(Number(${integer}))`
                    : `${n === 'toU64' ? '' : 'Number('}BigInt.asUintN(${bits},${integer})${n === 'toU64' ? '' : ')'}`;
        } else if (n.startsWith('bit')) {
            if (ot?.tag === 'variable')
                e = `${dictionary(ot)}.bits(${q(n)},${a},${t.args.length > 1 ? b : '0'})`;
            else {
                if (ot?.tag !== 'con') return fail('Word type');
                e = `wordBits(${q(n)},${a},${t.args.length > 1 ? b : '0'},${ot.name === 'U8' ? 8 : ot.name === 'U32' ? 32 : 64})`;
            }
        } else if (n === 'fst' || n === 'snd') e = `rt.part(${a},[${n === 'fst' ? 0 : 1}])`;
        else if (n === 'charList') e = `stringChars(${a})`;
        else if (n === 'stringCharCount')
            e = exact ? `BigInt(stringCharCount(${a}))` : `stringCharCount(${a})`;
        else if (n === 'stringByteCount')
            e = exact ? `BigInt(stringByteCount(${a}))` : `stringByteCount(${a})`;
        else if (n === 'stringSplit') e = `stringSplit(${a},${b})`;
        else if (n === 'stringJoin') e = `stringJoin(${a},${b})`;
        else if (n === 'stringStripPrefix') e = `stringStripPrefix(${a},${b})`;
        else if (n === 'stringToUtf8') e = `rt.toUtf8(${a})`;
        else if (n === 'stringFromUtf8') e = `rt.fromUtf8(rt.read(${a}),${exact})`;
        else if (n === 'stringBuilderNew') e = 'new StringBuilder()';
        else if (n === 'stringBuilderAppend') e = `rt.appendText(${a},scalarDisplay(${b}))`;
        else if (n === 'stringBuilderTake') e = `rt.takeText(${a})`;
        else if (n === 'stringBuilderByteCount') {
            const bytes = `rt.read(${a}).bytes`;
            e = exact ? `BigInt(${bytes})` : bytes;
        } else if (n === 'print') e = `(rt.print(${a}),null)`;
        else if (n === 'stringCompare')
            e = exact ? `BigInt(stringCompare(${a},${b}))` : `stringCompare(${a},${b})`;
        else if (n === 'print') e = `(rt.print(${a}),null)`;
        else if (createsHashTable(n)) {
            if (t.result.tag !== 'plain' || t.result.value.tag !== 'con')
                return fail('Hash table result type');
            const types = t.result.value.args.map((value) => flow({ tag: 'plain', value }));
            const typeArguments = javascript ? '' : `<${types.join(',')}>`;
            const key = capturedHash ?? hashKey(hashKeyType(t));
            e = `rt.${n}${typeArguments}(${key},scalarEqual)`;
        } else if (n === 'mapSize' || n === 'setSize') {
            const size = `rt.read(${a}).table.size`;
            e = exact ? `BigInt(${size})` : size;
        } else if (n === 'mapContains' || n === 'setContains') {
            e = `(rt.read(${a}).table.get(${b}) !== undefined)`;
        } else if (n === 'mapGet') {
            const value =
                t.result.tag === 'plain' && t.result.value.tag === 'con'
                    ? t.result.value.args[0]
                    : undefined;
            if (!value) return fail('Map lookup value type');
            const copyValue = copier(value);
            e = `rt.mapGet(${a},${b}${copyValue === 'rt.copy' || copyValue === undefined ? '' : `,${copyValue}`})`;
        } else if (tableNatives.has(n)) e = `rt.${n}(${operands.join(',')})`;
        else if (n === '[::]') e = 'new Vector([])';
        else if (n === '[:push:]') e = `rt.push(${a},${b})`;
        else if (n === '[:reverse:]') e = `rt.reverse(${a})`;
        else if (n === '[:pop:]') e = `rt.pop(${a})`;
        else if (n === 'array') {
            const element = t.args[1];
            if (element?.tag !== 'plain') return fail('array element type');
            const elementCopy = copier(element.value);
            e = `rt.array(${a},${b}${elementCopy === 'rt.copy' ? '' : `,${elementCopy ?? 'null'}`})`;
        } else if (n === 'size')
            e = exact ? `BigInt(rt.read(${a}).items.length)` : `rt.read(${a}).items.length`;
        else if (n === '[]') e = `rt.element(${a},${b},${exact})`;
        else if (n === 'swapElements') e = `rt.swapElements(${a},${b},${c},${exact})`;
        else if (n === 'slice') e = `rt.slice(${a},${b},${c},${exact})`;
        else if (n === 'vectorPush') e = `rt.vectorPush(${a},${b})`;
        else if (n === 'vectorTakeLast') e = `rt.vectorTakeLast(${a})`;
        else if (n === 'vectorMove') e = `rt.vectorMove(${a},${b},${c})`;
        else if (n === 'write') e = `rt.write(${a})`;
        else if (n === 'getInput') e = `rt.getInput(${a})`;
        else if (n === 'waitKey') e = `rt.waitKey(${a})`;
        else if (n === 'random') e = cast(`rt.random(${a},${exact})`, exact ? 'bigint' : 'number');
        else if (n === 'readBytes') e = `rt.readBytes(${a})`;
        else if (n === 'writeBytes') e = `rt.writeBytes(${a},rt.read(${b}),false,${exact})`;
        else if (n === 'writeFile') e = `rt.writeBytes(${a},${b},true,${exact})`;
        else if (n === 'dup') {
            if (t.result.tag !== 'plain') return fail('dup result type');
            e = printExpression(copy(t.result.value, call('rt.read', [values[0]!])));
        } else return fail(`Native ${n} is not supported in Phase 1`);
        return { kind: 'opaque', source: e };
    };
    const nativeCall = (
        instance: Instance,
        operands: readonly string[],
        capturedHash?: string,
    ): string =>
        printExpression(
            nativeExpression(
                instance,
                operands.map((source) => ({ kind: 'verbatim-literal', source })),
                capturedHash,
            ),
        );
    const native = (instance: Instance): string => {
        requireImport(instance.definition, 'ts');
        const n = withoutNativePrefix(instance.definition),
            t = instance.type;
        if (t.tag !== 'fn') return fail('Native is not callable');
        // The runtime's task/host natives already yield; their callable type says so.
        if (taskNatives.has(n) || (suspending && (n === 'getInput' || n === 'waitKey'))) {
            // It gives an Int.
            const made = n === 'taskWait' || n === 'taskWaitAll' ? `rt.${n}(${exact})` : `rt.${n}`;
            return suspending
                ? javascript
                    ? made
                    : cast(`(${made} as unknown)`, flow({ tag: 'plain', value: t }))
                : fail('Tasks require suspending mode');
        }
        const args = t.args.map((a, i) => `a${i}${javascript ? '' : `: ${flow(a)}`}`);
        const e = nativeCall(
            instance,
            t.args.map((_, i) => `a${i}`),
            createsHashTable(n) ? 'dict0' : undefined,
        );
        const reference = suspending
            ? `(function* (${args.join(',')})${javascript ? '' : `: Run<${flow(t.result)}>`} { return ${e}; })`
            : `((${args.join(',')})${javascript ? '' : `: ${flow(t.result)}`} => ${e})`;
        if (createsHashTable(n))
            return `((dict0${javascript ? '' : ': HashKey'})=>${reference})(${hashKey(hashKeyType(t))})`;
        const operand = t.args[0];
        const ot = operand?.tag === 'plain' ? operand.value : undefined;
        const usesDictionary =
            arithmetic.has(n) ||
            n.startsWith('bit') ||
            ['toU8', 'toU32', 'toU64', 'toInt'].includes(n);
        return usesDictionary && ot?.tag === 'variable'
            ? `((${dictionary(ot)}${javascript ? '' : `: Num<${flow({ tag: 'plain', value: ot })}>`})=>${reference})(${dictionary(ot)})`
            : reference;
    };
    return { literal, native, nativeCall, nativeExpression };
}
