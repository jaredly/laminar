// Native decoder interoperability and error handling, separate from timing.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { expected } from './fixtures.ts';
import { successfulValue } from '../../src/entry-boundary.ts';
const out = resolve(process.argv[2] ?? `/tmp/algorithm-interop-${Date.now()}`);
mkdirSync(out, { recursive: true });
const root = import.meta.dir;
const lm =
    readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
    '\n' +
    readFileSync(join(root, 'laminar/zlib-stored.lm'), 'utf8').split('// BENCH_ENTRY')[0] +
    `
{ let n = readInt()
  readInt()
  let mut stream = Vector.array(n, 0)
  readValues(0, ~stream)
  match decode(~stream) { Some(bytes) -> bytes
                         None -> [: -1 :] } }
`;
const c =
    readFileSync(join(root, 'c/zlib-stored.c'), 'utf8').split('int main(void)')[0] +
    `
int main(void){size_t n,b;if(scanf("%zu%zu",&n,&b)!=2)return 2;int64_t *s=calloc(n+1,sizeof(*s));if(!s)return 3;for(size_t i=0;i<n;i++)if(scanf("%" SCNd64,&s[i])!=1)return 2;int64_t *v=decode(s,n);if(!v){puts("[-1]");}else{size_t len=(size_t)(s[3]+s[4]*256);printf("[");for(size_t i=0;i<len;i++)printf("%s%" PRId64,i?",":"",v[i]);puts("]");}free(s);free(v);(void)encode;return 0;}
`;
const go =
    readFileSync(join(root, 'go/zlib-stored.go'), 'utf8').split('func main()')[0] +
    `
func main(){in:=bufio.NewReader(os.Stdin);var n,b int;if _,e:=fmt.Fscan(in,&n,&b);e!=nil||n<0 {os.Exit(2)};s:=make([]int64,n);for i:=range s{fmt.Fscan(in,&s[i])};v,ok:=decode(s);if !ok{v=[]int64{-1}};json.NewEncoder(os.Stdout).Encode(v)}
`;
const cases: { stream: number[]; expected: number[] }[] = [];
for (const bytes of [
    [],
    [255],
    [0, 255, 0, 128],
    Array(257).fill(65),
    Array.from({ length: 65535 }, (_, i) => i % 256),
]) {
    const oracle = spawnSync(
        'python3',
        [
            '-c',
            'import json,sys,zlib;print(json.dumps(list(zlib.compress(bytes(json.load(sys.stdin)),0))))',
        ],
        { input: JSON.stringify(bytes), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    if (oracle.status !== 0) throw Error(oracle.stderr);
    const oracleStream = JSON.parse(oracle.stdout) as number[];
    // A valid multi-block stream exceeds this milestone's declared profile.
    cases.push({
        stream: oracleStream,
        expected: oracleStream[2] === 1 && oracleStream.length === bytes.length + 11 ? bytes : [-1],
    });
    const encoded = expected(
        { id: 'oracle', workload: 'zlib-stored', values: bytes },
        1,
    )[0] as number[];
    const check = spawnSync(
        'python3',
        [
            '-c',
            'import json,sys,zlib;print(json.dumps(list(zlib.decompress(bytes(json.load(sys.stdin))))))',
        ],
        { input: JSON.stringify(encoded), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    if (check.status !== 0 || JSON.stringify(JSON.parse(check.stdout)) !== JSON.stringify(bytes))
        throw Error('independent decompression failed');
    cases.push({ stream: encoded, expected: bytes });
    cases.push({ stream: encoded.slice(0, -1), expected: [-1] });
    const bad = [...encoded];
    bad[bad.length - 1] ^= 1;
    cases.push({ stream: bad, expected: [-1] });
}
const valid = expected({ id: 'bad', workload: 'zlib-stored', values: [1, 2] }, 1)[0] as number[];
for (const [index, value] of [
    [0, 0],
    [1, 32],
    [2, 3],
    [5, 0],
    [7, 256],
]) {
    const bad = [...valid];
    bad[index] = value;
    cases.push({ stream: bad, expected: [-1] });
}
cases.push({ stream: [], expected: [-1] });
const results: any[] = [];
let failed = false;
for (const implementation of ['laminar-c', 'laminar-go', 'c', 'go']) {
    const directory = join(out, implementation);
    mkdirSync(directory, { recursive: true });
    const source = join(
        directory,
        implementation.startsWith('laminar')
            ? 'decoder.lm'
            : implementation === 'c'
              ? 'decoder.c'
              : 'decoder.go',
    );
    writeFileSync(
        source,
        implementation.startsWith('laminar') ? lm : implementation === 'c' ? c : go,
    );
    const build = spawnSync(
        process.execPath,
        [join(root, 'build.ts'), implementation, 'decoder', directory, 'timing', source],
        { encoding: 'utf8', timeout: 120000 },
    );
    writeFileSync(join(directory, 'build.stderr'), build.stderr ?? '');
    if (build.status !== 0) {
        failed = true;
        results.push({ implementation, status: 'compile-failure' });
        continue;
    }
    const built = JSON.parse(readFileSync(join(directory, 'build.json'), 'utf8'));
    for (const [index, test] of cases.entries()) {
        const input = [test.stream.length, 1, ...test.stream].join('\n') + '\n';
        writeFileSync(join(directory, `${index}.input`), input);
        const run = spawnSync(built.command, built.args, {
            input,
            encoding: 'utf8',
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
        });
        writeFileSync(join(directory, `${index}.stdout`), run.stdout ?? '');
        writeFileSync(join(directory, `${index}.stderr`), run.stderr ?? '');
        let status = 'ok';
        try {
            const parsed = JSON.parse(run.stdout.trim().replace(/^\x1e/, ''));
            const value = implementation.startsWith('laminar') ? successfulValue(parsed) : parsed;
            if (run.status !== 0 || JSON.stringify(value) !== JSON.stringify(test.expected))
                status = 'failed';
        } catch {
            status = 'failed';
        }
        if (status !== 'ok') failed = true;
        results.push({ implementation, index, inputBytes: test.stream.length, status });
    }
}
writeFileSync(join(out, 'interop.json'), JSON.stringify(results, null, 2));
console.log(`${results.filter((r) => r.status === 'ok').length} passed; artifacts: ${out}`);
if (failed) process.exitCode = 1;
