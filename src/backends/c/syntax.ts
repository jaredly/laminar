/** C spelling of the shared statement tree. Storage decisions belong to lower.ts. */
import { isExpr } from '@/src/backend/imperative/code.ts';
import type { Syntax } from '@/src/backend/imperative/locals.ts';
import type { Statement } from '@/src/backend/imperative/statements.ts';
import { cScalars } from './names.ts';
import { intOperators } from './numbers.ts';
import type { WordType } from '@/src/scalars.ts';

/** One declaration of a shared header, with what is only said to its reader kept apart. */
export type PublishedDeclaration = {
    readonly comment?: string;
    readonly text: string;
    /** Whether a blank line comes first. */
    readonly apart?: true;
};

export type { Statement } from '@/src/backend/imperative/statements.ts';
export type TranslationUnit = {
    declarations: string[];
    functions: { name?: string; signature: string; body: Statement[] }[];
    /** Library mode: the host-facing header for the exported functions. */
    header?: string[];
    /** What a host shares with the program (ABI 3), for the header that the unit includes. */
    published?: PublishedDeclaration[];
};
export function identifier(name: string): string {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name)) throw Error(`Invalid C identifier: ${name}`);
    return name;
}

/** A `Char` constant: C's own spelling where it is plain, else the scalar value. */
export const cChar = (value: string): string => {
    const code = value.codePointAt(0)!;
    return code >= 0x20 && code < 0x7f && value !== "'" && value !== '\\'
        ? `'${value}'`
        : `0x${code.toString(16).toUpperCase()}`;
};

/** An unsigned word constant, which says its own width. */
export const cWord = (value: string, type: WordType): string =>
    type === 'U8'
        ? `((uint8_t)${value}u)`
        : type === 'U32'
          ? `UINT32_C(${value})`
          : `UINT64_C(${value})`;

/** An `Int` constant. `INT64_MIN` has no literal, and a large one needs its type said. */
const cInt = (v: bigint): string =>
    v === -(2n ** 63n)
        ? 'INT64_MIN'
        : v >= -(2n ** 31n) && v < 2n ** 31n
          ? String(v)
          : v < 0n
            ? `(-INT64_C(${-v}))`
            : `INT64_C(${v})`;

/** Literal spelling shared by lowering and the passes' constant folding. */
export const cScalar = (v: number | bigint | boolean): string =>
    typeof v === 'boolean'
        ? String(v)
        : typeof v === 'bigint'
          ? cInt(v)
          : Number.isNaN(v)
            ? 'NAN'
            : v === Infinity
              ? 'INFINITY'
              : v === -Infinity
                ? '(-INFINITY)'
                : Object.is(v, -0)
                  ? '(-0.0)'
                  : // Integral literals beyond the safe range exceed every C integer type.
                    Number.isSafeInteger(v) || /[.e]/.test(String(v))
                    ? String(v)
                    : `${v}.0`;
export const cSyntax: Syntax = {
    scalar: cScalar,
    binary: (op, left, right) =>
        intOperators[op] ? `${intOperators[op]}(${left}, ${right})` : `${left} ${op} ${right}`,
    returns: (value) => `return ${value};`,
    statement: (value) => `${value};`,
};

/** The zero value of a declared C type, spelled for what the type is. */
const zeroOf = (type: string): string =>
    ['double', 'int', 'int64_t', 'uint32_t', 'size_t'].includes(type)
        ? '0'
        : type === 'bool'
          ? 'false'
          : type.endsWith('*') || type === cScalars.string
            ? 'NULL'
            : '{0}';

export const printStatements = (body: Statement[], depth = 0): string[] => {
    const indent = (n: number) => '    '.repeat(n);
    const lines: string[] = [];
    for (const s of body) {
        if (Array.isArray(s)) lines.push(...printStatements(s, depth));
        else if (isExpr(s)) lines.push(indent(depth) + s);
        else if ('kind' in s && (s.kind === 'local' || s.kind === 'set'))
            lines.push(
                indent(depth) +
                    (s.kind === 'set'
                        ? `${s.name} = ${s.value};`
                        : `${s.type}${s.type.endsWith('*') ? '' : ' '}${s.name} = ${s.value ?? zeroOf(s.type)};`),
            );
        else if ('kind' in s && s.kind === 'if')
            s.arms.forEach((arm, n) => {
                const head =
                    arm.condition === undefined
                        ? 'else'
                        : `${n ? 'else if' : 'if'} (${arm.condition})`;
                lines.push(`${indent(depth)}${head} {`);
                lines.push(...printStatements(arm.body, depth + 1));
                lines.push(indent(depth) + '}');
            });
        else if ('kind' in s) {
            lines.push(`${indent(depth)}switch (${s.subject}) {`);
            for (const c of s.cases) {
                lines.push(
                    indent(depth + 1) + (c.label === undefined ? 'default:' : `case ${c.label}:`),
                    `${indent(depth + 1)}{`,
                );
                lines.push(...printStatements(c.body, depth + 2), `${indent(depth + 2)}break;`);
                lines.push(`${indent(depth + 1)}}`);
            }
            lines.push(indent(depth) + '}');
        } else {
            lines.push(`${indent(depth)}${s.head} {`);
            lines.push(...printStatements(s.body, depth + 1));
            lines.push(indent(depth) + '}');
        }
    }
    return lines;
};

export function printC(unit: TranslationUnit): string {
    return (
        [
            ...unit.declarations,
            ...unit.functions.flatMap((f) => [
                f.signature + ' {',
                ...printStatements(f.body, 1),
                '}',
            ]),
        ].join('\n') + '\n'
    );
}
