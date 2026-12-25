import type { Expr } from '@/src/backend/imperative/code.ts';
import { isEncodedChar, isEncodedInt, isEncodedWord } from '@/src/typed-ir/typed-ir.ts';
import { cChar, cScalar, cWord } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

/** A constant of layout `id`, other than a string. */
export const literal = (low: CLowering, v: unknown, id: string): Expr =>
    v === null
        ? low.code.zero(id)
        : typeof v === 'boolean'
          ? String(v)
          : isEncodedWord(v)
            ? cWord(v.word, v.type)
            : isEncodedInt(v)
              ? cScalar(BigInt(v.int))
              : isEncodedChar(v)
                ? cChar(v.char)
                : typeof v === 'number'
                  ? // Integral literals beyond the safe range exceed every C integer type.
                    Number.isSafeInteger(v) || /[.e]/.test(String(v))
                      ? String(v)
                      : low.code.cc`${v}.0`
                  : v && typeof v === 'object' && 'number' in v
                    ? {
                          NaN: 'NAN',
                          Infinity: 'INFINITY',
                          '-Infinity': '(-INFINITY)',
                          '-0': '(-0.0)',
                      }[String(v.number)]!
                    : unsupported('Literal');
