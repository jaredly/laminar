// A source-complexity axis, independent of runtime fixture size.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resourceRun } from './measure.ts';
const out = resolve(process.argv[2] ?? `/tmp/laminar-algorithm-scale-${Date.now()}`);
mkdirSync(out, { recursive: true });
const records: any[] = [];
let failed = false;
for (const count of [1, 4, 16]) {
    const lm = [
        readFileSync(join(import.meta.dir, 'laminar/io.lm'), 'utf8'),
        'fn identity(x) { x }',
        '{ let seed = readInt()',
    ];
    const c = ['#include <stdint.h>', '#include <stdio.h>', '#include <inttypes.h>'];
    const go = ['package main', 'import ("fmt"; "os")', 'func identity[T any](x T) T {return x}'];
    const cbody = [
        'int main(void) { int64_t seed; if(scanf("%" SCNd64,&seed)!=1)return 2; int64_t sum=0;',
    ];
    const gobody = [
        'func main() {var seed int64;if _,err:=fmt.Fscan(os.Stdin,&seed);err!=nil {os.Exit(2)};var sum int64',
    ];
    const terms: string[] = [];
    for (let i = 2; i < count + 2; i++) {
        lm.push(
            `let (x${i},${Array(i - 1)
                .fill('_')
                .join(',')}) = identity((${Array(i).fill('seed').join(',')}))`,
        );
        terms.push(`x${i}`);
        const fields = Array.from({ length: i }, (_, j) => `int64_t f${j};`).join('');
        c.push(`typedef struct {${fields}} T${i}; static T${i} identity${i}(T${i} x){return x;}`);
        cbody.push(
            `T${i} x${i}=identity${i}((T${i}){${Array(i).fill('seed').join(',')}});sum+=x${i}.f0;`,
        );
        go.push(
            `type T${i} struct {${Array.from({ length: i }, (_, j) => `f${j} int64`).join(';')}}`,
        );
        gobody.push(`x${i}:=identity(T${i}{${Array(i).fill('seed').join(',')}});sum+=x${i}.f0`);
    }
    lm.push(terms.join(' + '), ' }');
    cbody.push('printf("%" PRId64 "\\n",sum);return 0;}');
    gobody.push('fmt.Println(sum)}');
    for (const implementation of ['laminar-c', 'laminar-go', 'c', 'go']) {
        const directory = join(out, `${implementation}-${count}`);
        mkdirSync(directory, { recursive: true });
        const source = join(
            directory,
            implementation.startsWith('laminar')
                ? 'input.lm'
                : implementation === 'c'
                  ? 'input.c'
                  : 'input.go',
        );
        writeFileSync(
            source,
            implementation.startsWith('laminar')
                ? lm.join('\n')
                : implementation === 'c'
                  ? [...c, ...cbody].join('\n')
                  : [...go, ...gobody].join('\n'),
        );
        const args = [
            join(import.meta.dir, 'build.ts'),
            implementation,
            'scaling',
            directory,
            'timing',
            source,
        ];
        const start = performance.now();
        const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 120000 });
        const wallMs = performance.now() - start;
        writeFileSync(join(directory, 'stderr'), result.stderr ?? '');
        const built =
            result.status === 0
                ? JSON.parse(readFileSync(join(directory, 'build.json'), 'utf8'))
                : null;
        const run = built
            ? spawnSync(built.command, built.args, {
                  input: '7\n',
                  encoding: 'utf8',
                  timeout: 120000,
              })
            : null;
        const status =
            result.status === 0 &&
            run?.status === 0 &&
            run.stdout.trim().replace(/^\x1e/, '') === String(count * 7)
                ? 'ok'
                : 'failed';
        if (status !== 'ok') failed = true;
        records.push({
            implementation,
            reachableTupleShapes: count,
            sourceBytes: Buffer.byteLength(readFileSync(source)),
            wallMs,
            status,
            phases: built?.phases,
            resource: built ? resourceRun(built.command, built.args, '7\n') : null,
        });
        console.log(implementation, count, status);
    }
}
writeFileSync(
    join(out, 'scaling.json'),
    JSON.stringify(
        {
            axis: 'reachable generic identity instantiations over growing tuple/struct shapes; total scalar fields grows quadratically',
            cache: 'warm inherited toolchain; OS filesystem cache uncontrolled',
            records,
        },
        null,
        2,
    ),
);
console.log(out);
if (failed) process.exitCode = 1;
