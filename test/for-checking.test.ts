import { expect, test } from 'bun:test';
import { analyzeProgram, checkTests } from './backend/checked-source.ts';
import { summarize } from '../src/frontend.ts';

const check = (text: string) => analyzeProgram({ id: 'loops.lm', path: 'loops.lm', text });

test('checks loop ownership rejections', () => {
    const results = checkTests(`
fn ping() { 1 }
type linear Ticket = Int
rejects "loop-state" "outer" {
    fn consume(mut outer: String) {
        for i in 0..2 { outer }
    }
}
rejects "loop-state" "same type" {
    fn retype() {
        let mut state = 1
        for i in 0..2 { state := "text" }
    }
}
rejects "use-while-borrowed" {
    fn naming(mut ~values: mut ~Vector(Int)) {
        for ~value in ~values { dup(~values) }
    }
}
rejects "use-while-borrowed" {
    fn shared() {
        let values = [:1, 2:]
        for ~value in ~values { dup(~values) }
    }
}
rejects "linear-unconsumed" {
    fn abandoned() {
        for i in 0..2 {
            let mut ticket = Ticket.(i + 0)
            ()
        }
    }
}
rejects "linear-unconsumed" {
    fn discarded() {
        for i in 0..2 { Ticket.(i + 0) }
    }
}
rejects "unused-task" {
    fn leavesTask() {
        for i in 0..2 {
            let task = ~async ping()
            ()
        }
    }
}
rejects "loop-state" "callback" {
    fn callsOnce() {
        fn callback() { () }
        for i in 0..2 { callback() }
    }
}
rejects "borrowed-capture" {
    fn keepsLens(mut ~values: mut ~Vector(Int)) {
        for ~value in ~values {
            fn callback() { dup(~value) }
            ()
        }
    }
}
rejects "readonly-lens-write" {
    fn writes(~values: ~Vector(Int)) {
        for ~value in ~values { value := 1 }
    }
}
rejects "type-mismatch" "start" {
    { for i in "zero"..1 { () } }
}
rejects "type-mismatch" "vector lens" {
    {
        let mut value = 0
        for ~part in ~value { () }
    }
}
`);
    expect(results).toHaveLength(12);
    expect(
        results.flatMap((result) => ('program' in result || result.failure ? [result] : [])),
    ).toEqual([]);
});

test('checks restored state, shared range bindings, and readonly and writable vector loops', () => {
    const source = `
fn sameType(mut ~values: mut ~Vector(Int)) {
    let mut current = "old"
    for i in 0..2 {
        let old = current
        current := dup(old)
        i + i
    }
    for ~value in ~values { value := dup(~value) + 1 }
    current
}
fn iterates(~values: ~Vector(Int)) {
    for ~value in ~values { dup(~value) }
}
fn failInside(~values: ~Vector(Int)) {
    for ~value in ~values {
        throw Stopped(dup(~value))
    }
}
fn effectInside() {
    for i in 0..2 { print("ok") }
}
fn needsAndSlices(mut ~values: mut ~Vector(Int)) {
    for ~value in ~Vector.slice(0, 1, ~values) {
        value := #get()
    }
}
`;
    const checked = check(source);
    expect(checked.diagnostics).toEqual([]);
    const { items } = summarize(checked, source);
    expect(items.find((item) => item.name === 'iterates')?.throws).toBeUndefined();
    expect(
        items.find((item) => item.name === 'failInside')?.throws?.map((error) => error.name),
    ).toEqual(['Stopped']);
    expect(items.find((item) => item.name === 'effectInside')?.effects).toEqual(['Stdout']);
    expect(items.find((item) => item.name === 'needsAndSlices')?.type).toContain('get:');
    expect(
        items.find((item) => item.name === 'needsAndSlices')?.throws?.map((error) => error.name),
    ).toEqual(['InvalidSlice']);
});
