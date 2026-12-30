import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { documentSnapshot } from '../../src/language-service/documents.ts';
import { analyzeFileDocument } from '../../src/language-service/filesystem.ts';
import { semanticTokens } from '../../src/language-service/semantic-tokens.ts';
import type { SemanticToken } from '../../src/language-service/semantic-tokens.ts';

// Never written: an open document beside the platform the examples use, as in purity.test.ts.
const directory = join(import.meta.dir, '../../examples');

const text = `app { pf: platform "./platforms/demo-net" }
import pf.Console
fn say(s: String) {
    try { Console.print(s) } catch { _ -> () }
    ()
}
fn boom(x: Int) {
    if x == 0 { throw Bad }
    x
}
fn same(x: Int) { () }
fn apply(f, x) { f(x) }
fn traced() ~{
    lens value <- 1
    say("closed")
}
fn both(x: Int) {
    say("both")
    boom(x)
}
fn draw(~s) { s + 1 }
fn step(mut ~s) { s = s + 1 }
fn take(own ~s) { s = s + 1 }

fn main() {
    let mut count = 1
    {
        let view = ~count
        view = 2
    }
    {
        let held = ~traced()
        held = count
    }
    let kept = say
    kept("b")
    let _ = apply(say, "a")
    let _ = try { apply(boom, 1) } catch { _ -> 0 }
    let _ = apply(same, 1)
    let _ = try { both(1) } catch { _ -> 0 }
    ()
}
`;

const main = documentSnapshot(pathToFileURL(join(directory, 'modifiers-main.lm')).href, 1, text);
const analysis = analyzeFileDocument(main, []);
const unit = analysis.units.find((one) => one.id === analysis.rootId) ?? analysis.units[0]!;
const tokens = semanticTokens(analysis, unit);

/** The token covering `name` as the last word of `marker`, which is written in the fixture. */
function tokenFor(marker: string, name: string): Pick<SemanticToken, 'type' | 'modifiers'> {
    const start = text.indexOf(marker) + marker.lastIndexOf(name);
    expect(text.slice(start, start + name.length)).toBe(name);
    const found = tokens.find((one) => one.span.start <= start && start < one.span.end);
    if (!found) throw new Error(`No semantic token for ${name} at ${marker}`);
    expect(found.span).toEqual({ start, end: start + name.length });
    return { type: found.type, modifiers: [...found.modifiers] };
}

describe('semantic token modifiers', () => {
    test('checks the fixture', () => {
        expect(analysis.diagnostics).toEqual([]);
    });

    test('marks a shared binding with no access modifier', () => {
        expect(tokenFor('let kept', 'kept')).toEqual({
            type: 'variable',
            modifiers: ['declaration', 'effectful'],
        });
        expect(tokenFor('kept("b"', 'kept')).toEqual({
            type: 'variable',
            modifiers: ['effectful'],
        });
    });

    test('marks a mut binding and its uses as mutable', () => {
        expect(tokenFor('let mut count', 'count')).toEqual({
            type: 'variable',
            modifiers: ['declaration', 'mutable'],
        });
        expect(tokenFor('held = count', 'count')).toEqual({
            type: 'variable',
            modifiers: ['mutable'],
        });
    });

    test('marks a lens over mutable storage as lens and mutable', () => {
        expect(tokenFor('let view', 'view')).toEqual({
            type: 'variable',
            modifiers: ['declaration', 'mutable', 'lens'],
        });
        expect(tokenFor('view = 2', 'view')).toEqual({
            type: 'variable',
            modifiers: ['mutable', 'lens'],
        });
    });

    test('marks an owned lens as lens, mutable and owned', () => {
        expect(tokenFor('let held', 'held')).toEqual({
            type: 'variable',
            modifiers: ['declaration', 'mutable', 'lens', 'owned'],
        });
        expect(tokenFor('held = count', 'held')).toEqual({
            type: 'variable',
            modifiers: ['mutable', 'lens', 'owned'],
        });
    });

    test('marks parameters by their access and keeps the parameter type', () => {
        expect(tokenFor('fn draw(~s', 's')).toEqual({
            type: 'parameter',
            modifiers: ['declaration', 'lens'],
        });
        expect(tokenFor('{ s + 1 }', 's')).toEqual({ type: 'parameter', modifiers: ['lens'] });
        expect(tokenFor('fn step(mut ~s', 's')).toEqual({
            type: 'parameter',
            modifiers: ['declaration', 'mutable', 'lens'],
        });
        expect(tokenFor('fn take(own ~s', 's')).toEqual({
            type: 'parameter',
            modifiers: ['declaration', 'mutable', 'lens', 'owned'],
        });
    });

    test('marks a function that prints as effectful at its declaration and uses', () => {
        expect(tokenFor('fn say', 'say')).toEqual({
            type: 'function',
            modifiers: ['declaration', 'effectful'],
        });
        expect(tokenFor('apply(say', 'apply')).toEqual({
            type: 'function',
            modifiers: ['effectful'],
        });
    });

    test('marks a function that throws as throwing, and both when it does both', () => {
        expect(tokenFor('fn boom', 'boom')).toEqual({
            type: 'function',
            modifiers: ['declaration', 'throwing'],
        });
        expect(tokenFor('apply(boom', 'apply')).toEqual({
            type: 'function',
            modifiers: ['throwing'],
        });
        expect(tokenFor('fn both', 'both')).toEqual({
            type: 'function',
            modifiers: ['declaration', 'effectful', 'throwing'],
        });
    });

    test('leaves a pure function, and a higher-order one at a pure use, unstyled', () => {
        expect(tokenFor('fn same', 'same')).toEqual({
            type: 'function',
            modifiers: ['declaration'],
        });
        expect(tokenFor('apply(same', 'apply')).toEqual({ type: 'function', modifiers: [] });
        expect(tokenFor('fn apply', 'apply')).toEqual({
            type: 'function',
            modifiers: ['declaration'],
        });
    });

    test('marks a lens returned by a function with the effects of ending it', () => {
        expect(tokenFor('fn traced', 'traced')).toEqual({
            type: 'function',
            modifiers: ['declaration', 'effectful'],
        });
        expect(tokenFor('~traced(', 'traced')).toEqual({
            type: 'function',
            modifiers: ['effectful'],
        });
    });
});
