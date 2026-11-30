export type Workload = 'mergesort' | 'ring-queue';
export type Fixture = { id: string; workload: Workload; values: number[] };
export function fixtures(sizes: readonly number[], seed: number): Fixture[] {
    let state = seed >>> 0;
    const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
    return sizes.flatMap(n => {
        const values = Array.from({length:n}, () => random() % 1001);
        const sorted = [...values].sort((a,b) => a-b);
        const sorts = [values, sorted, [...sorted].reverse(), values.map(x=>x%4)];
        const names = ['random', 'sorted', 'reverse', 'duplicates'];
        const traces = [
            [...values, ...values.map(()=>-1), -1],
            values.flatMap(x=>[x,-1]),
            [0,1,-1,2,-1,3,4,-1,-1,-1,-1],
            values.map(x=>x%3===0?-1:x),
        ];
        return [
            ...sorts.map((v,i)=>({id:`sort-${names[i]}-${n}`,workload:'mergesort' as const,values:v})),
            ...traces.map((v,i)=>({id:`queue-${['grow-drain','alternating','wraparound','mixed'][i]}-${n}`,workload:'ring-queue' as const,values:v})),
        ];
    });
}
export function expected(f: Fixture, batches: number): [number[] | number[][], number] {
    if (f.workload === 'mergesort') {
        const out = f.values.map((key,i)=>[key,i]).sort((a,b)=>a[0]!-b[0]! || a[1]!-b[1]!);
        const d = out.reduce((a,[k,i]) => (a*131+k!*17+i!)%1000000007,0);
        return [out, d*batches%1000000007];
    }
    const model: number[]=[];
    const out=f.values.map(x=>x<0?(model.shift()??-1):(model.push(x),-2));
    const d=out.reduce((a,x)=>(a*131+x+3)%1000000007,0);
    return [out,d*batches%1000000007];
}
export const input = (f: Fixture, batches: number) => [f.values.length,batches,...f.values].join('\n')+'\n';
