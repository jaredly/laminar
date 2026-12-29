import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { documentSnapshot } from '../../src/language-service/documents.ts';
import { analyzeFileDocument } from '../../src/language-service/filesystem.ts';
import type { Purity } from '../../src/language-service/purity.ts';

// Never written: an open document beside the platforms the examples use.
const directory = join(import.meta.dir, '../../examples');

const text = `app { pf: platform "./platforms/demo-net" }
import pf.Console
import pf.Clock
import Meter

type Gauge = Int
impl Gauge {
    fn show(Gauge.(n)) { say("\${n}") }
    fn read(Gauge.(n)) { n }
}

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
fn swallow() { try { boom(1) } catch { _ -> 0 } }
fn traced() ~{
    lens value <- 1
    say("closed")
}
fn waits() { Clock.sleep(1) }
fn even(n: Int) {
    if n == 0 { true } else {
        say("even")
        odd(n - 1)
    }
}
fn odd(n: Int) { if n == 0 { false } else { even(n - 1) } }
visit :: (a) ={e, !f}> () where [a.show : (a) ={e, !f}> ()]
fn visit(item) { item.show() }

fn main() {
    let _ = apply(say, "a")
    let _ = try { apply(boom, 1) } catch { _ -> 0 }
    let _ = apply(same, 1)
    let mut count = 1
    {
        let view = ~count
        view = 2
    }
    {
        let held = ~traced()
        held = count
    }
    let _ = "abc".charList()
    let gauge = Gauge.(1)
    gauge.show()
    Gauge.show(gauge)
    let _ = gauge.read()
    Meter.tick()
    try { Meter.(0).report() } catch { _ -> () }
    visit(gauge)
    let kept = say
    kept("b")
    let again = fn () { kept("c") }
    again()
    ()
}
`;

const meter = `import pf.Console
type Meter = Int
impl Meter {
    fn tick() { try { Console.print("tick") } catch { _ -> () } }
    fn report(Meter.(n)) { if n > 0 { throw Low } }
}
`;

const snapshot = (name: string, source: string) =>
    documentSnapshot(pathToFileURL(join(directory, name)).href, 1, source);
const main = snapshot('purity-main.lm', text);
const analysis = analyzeFileDocument(main, [snapshot('Meter.lm', meter)]);
const rootId = analysis.rootId;

const pure: Purity = { effectNames: [], errorNames: [] };
const prints: Purity = { effectNames: ['Console.Stdout'], errorNames: [] };
const throws = (name: string): Purity => ({ effectNames: [], errorNames: [name] });

/** The purity of the declaration whose name is written where `marker` starts. */
function declared(marker: string, name: string): Purity | undefined {
    const start = text.indexOf(marker) + marker.indexOf(name);
    const found = analysis.declarations.find(
        (one) => one.sourceId === rootId && one.selection.start === start,
    );
    if (!found) throw new Error(`No declaration of ${name} at ${marker}`);
    return found.purity;
}

/** The occurrence of `name` within the first place `marker` is written. */
function used(marker: string, name: string) {
    const start = text.indexOf(marker) + marker.lastIndexOf(name);
    const found = analysis.occurrences.find(
        (one) => one.sourceId === rootId && one.span.start === start,
    );
    if (!found) throw new Error(`No use of ${name} at ${marker}`);
    expect(text.slice(found.span.start, found.span.end)).toBe(name);
    return found;
}

describe('purity in the source index', () => {
    test('checks the fixture', () => {
        expect(analysis.diagnostics).toEqual([]);
    });

    test('tells a pure function from a printing and a throwing one', () => {
        expect(declared('fn same', 'same')).toEqual(pure);
        expect(declared('fn say', 'say')).toEqual(prints);
        expect(declared('fn boom', 'boom')).toEqual(throws('Bad'));
    });

    test('judges a higher-order function by each use', () => {
        expect(declared('fn apply', 'apply')).toEqual(pure);
        expect(used('{ f(x)', 'f').purity).toEqual(pure);
        expect(used('apply(say', 'apply').purity).toEqual(prints);
        expect(used('apply(boom', 'apply').purity).toEqual(throws('Bad'));
        expect(used('apply(same', 'apply').purity).toEqual(pure);
    });

    test('drops errors that a catch swallows', () => {
        expect(declared('fn swallow', 'swallow')).toEqual(pure);
    });

    test('counts ending a returned lens toward the function', () => {
        expect(declared('fn traced', 'traced')).toEqual(prints);
        expect(used('~traced(', 'traced').purity).toEqual(prints);
    });

    test('counts waiting as an effect and cancellation as no error', () => {
        const waits = { effectNames: ['Async', 'Clock.Sleep'], errorNames: [] };
        expect(declared('fn waits', 'waits')).toEqual(waits);
        expect(used('Clock.sleep', 'sleep').purity).toEqual(waits);
    });

    test('covers a recursive group', () => {
        expect(declared('fn even', 'even')).toEqual(prints);
        expect(declared('fn odd', 'odd')).toEqual(prints);
        expect(used('odd(n - 1)', 'odd').purity).toEqual(prints);
        expect(used('even(n - 1)', 'even').purity).toEqual(prints);
    });

    test('covers hosted operations, builtins and imported members', () => {
        expect(used('Console.print', 'print').purity).toEqual({
            effectNames: ['Console.Stdout'],
            errorNames: ['IoError'],
        });
        expect(used('charList', 'charList').purity).toEqual(pure);
        expect(used('Meter.tick', 'tick').purity).toEqual(prints);
    });

    test('covers method calls, which name their member', () => {
        const dotted = used('gauge.show', 'show');
        expect(dotted.purity).toEqual(prints);
        expect(dotted.target).toBe(used('Gauge.show', 'show').target);
        expect(used('gauge.read', 'read').purity).toEqual(pure);
        expect(used(').report', 'report').purity).toEqual(throws('Low'));
        expect(used('visit(gauge', 'visit').purity).toEqual(prints);
    });

    test('gives variables their access, and those holding functions their purity', () => {
        expect(used('view = 2', 'view').access).toBe('mut-lens');
        expect(used('view = 2', 'view').purity).toBeUndefined();
        expect(used('held = count', 'held').access).toBe('own-lens');
        expect(used('held = count', 'count').access).toBe('mut');
        for (const one of [used('kept("b', 'kept'), used('kept("c', 'kept')]) {
            expect(one.access).toBe('shared');
            expect(one.purity).toEqual(prints);
        }
        expect(used('apply(say', 'say').access).toBeUndefined();
    });
});
