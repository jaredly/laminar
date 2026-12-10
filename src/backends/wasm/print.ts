import type { Instruction, WasmModule } from './syntax.ts';
const quote = (s: string) => JSON.stringify(s);
/** Folded WAT for failure artifacts; uses the same tree as binary encoding. */
export function printWasm(module: WasmModule): string {
    const lines = ['(module'];
    const sig = (params: string[], results: string[]) =>
        `${params.length ? ` (param ${params.join(' ')})` : ''}${results.length ? ` (result ${results.join(' ')})` : ''}`;
    const indirect = new Set<number>();
    function scan(body: Instruction[]): void {
        body.forEach((i) => {
            if (i.op === 'call_indirect') indirect.add(Number(i.immediate));
            scan(i.args);
            scan(i.then ?? []);
            scan(i.else ?? []);
        });
    }
    module.functions.forEach((f) => scan(f.body));
    for (const n of indirect)
        lines.push(`  (type $indirect${n} (func${sig(Array(n).fill('i32'), ['i32'])}))`);
    for (const i of module.imports)
        lines.push(
            `  (import ${quote(i.module)} ${quote(i.name)} (func $${i.name}${sig(i.params, i.results)}))`,
        );
    lines.push(
        `  (memory ${module.memory.min} ${module.memory.max})`,
        `  (table ${module.table.length + 1} funcref)`,
    );
    for (const g of module.globals)
        lines.push(
            `  (global $${g.name} ${g.mutable ? '(mut i32)' : 'i32'} (i32.const ${g.value}))`,
        );
    if (module.table.length)
        lines.push(`  (elem (i32.const 1) ${module.table.map((n) => '$' + n).join(' ')})`);
    const instruction = (i: Instruction): string => {
        let imm = '';
        if (
            [
                'call',
                'local.get',
                'local.set',
                'local.tee',
                'global.get',
                'global.set',
                'br',
                'br_if',
                'block',
                'loop',
            ].includes(i.op) &&
            i.immediate !== undefined
        )
            imm = ` $${i.immediate}`;
        else if (i.op === 'call_indirect') imm = ` (type $indirect${i.immediate})`;
        else if (i.op.endsWith('.const'))
            imm = ` ${typeof i.immediate === 'number' && Number.isNaN(i.immediate) ? 'nan' : i.immediate === Infinity ? 'inf' : i.immediate === -Infinity ? '-inf' : Object.is(i.immediate, -0) ? '-0' : i.immediate}`;
        else if (i.immediate !== undefined) imm = ` offset=${i.immediate}`;
        const args = i.args.map(instruction).join(' ');
        const children =
            i.op === 'if'
                ? ` (then ${(i.then ?? []).map(instruction).join(' ')})${i.else?.length ? ` (else ${i.else.map(instruction).join(' ')})` : ''}`
                : i.then
                  ? ' ' + i.then.map(instruction).join(' ')
                  : '';
        return `(${i.op}${imm}${args ? ' ' + args : ''}${children})`;
    };
    for (const f of module.functions) {
        lines.push(
            `  (func $${f.name}${f.params.map((p) => ` (param $${p.name} ${p.type})`).join('')}${sig([], f.results)}`,
        );
        for (const l of f.locals) lines.push(`    (local $${l.name} ${l.type})`);
        f.body.forEach((i) => lines.push('    ' + instruction(i)));
        lines.push('  )');
    }
    for (const e of module.exports)
        lines.push(
            `  (export ${quote(e.name)} (${e.kind === 'function' ? 'func' : e.kind} ${e.kind === 'memory' ? '0' : '$' + e.value}))`,
        );
    for (const d of module.data)
        lines.push(
            `  (data (i32.const ${d.offset}) "${[...d.bytes].map((b) => '\\' + b.toString(16).padStart(2, '0')).join('')}")`,
        );
    lines.push(')', '');
    return lines.join('\n');
}
