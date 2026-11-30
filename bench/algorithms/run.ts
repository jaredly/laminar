import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync, statSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {cpus, platform, arch, release, totalmem} from 'node:os';
import {manifest} from './manifest.ts';
import {fixtures, expected, input} from './fixtures.ts';
const args=process.argv.slice(2);
const quick=args.includes('--quick'), sanitize=args.includes('--sanitize');
const outIndex=args.indexOf('--out');
const out=resolve(outIndex<0?`bench/algorithms/results/${Date.now()}`:args[outIndex+1]!);
mkdirSync(out,{recursive:true});
const root=resolve(import.meta.dir,'../..');
const command=(cmd:string,args:string[])=>spawnSync(cmd,args,{cwd:root,encoding:'utf8',timeout:manifest.timeoutMs});
const git=(...args:string[])=>command('git',args).stdout.trim();
const write=(path:string,value:unknown)=>writeFileSync(join(out,path),JSON.stringify(value,null,2)+'\n');
const versions=Object.fromEntries([['bun',['--version']],['clang',['--version']],['go',['version']]].map(([cmd,args])=>{const r=command(cmd as string,args as string[]);return [cmd,r.stdout||r.stderr||r.error?.message]}));
write('environment.json',{revision:git('rev-parse','HEAD'),dirty:git('status','--porcelain'),platform:platform(),arch:arch(),os:release(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,memory:totalmem(),versions,powerMode:'unavailable',goRuntime:{GOGC:process.env.GOGC??'default',GOMAXPROCS:process.env.GOMAXPROCS??'default',GOMEMLIMIT:process.env.GOMEMLIMIT??'default'},manifest});
const builds: any[]=[]; const results: any[]=[];
let failed=false;
for(const workload of manifest.workloads) for(const implementation of manifest.implementations) {
    if(sanitize && implementation.endsWith('go')) continue;
    const id=`${workload}-${implementation}`,directory=join(out,id);mkdirSync(directory,{recursive:true});
    const start=performance.now();
    const r=command(process.execPath,[join(import.meta.dir,'build.ts'),implementation,workload,directory,sanitize?'sanitize':'timing']);
    writeFileSync(join(directory,'build.stdout'),r.stdout??'');writeFileSync(join(directory,'build.stderr'),r.stderr??'');
    const record:any={id,workload,implementation,directory,sourceToExecutableMs:performance.now()-start};
    if(r.status!==0) {record.status=(r.error as NodeJS.ErrnoException | undefined)?.code==='ETIMEDOUT'?'timeout':/required for this target|ENOENT/.test(r.stderr??'')?'missing-toolchain':'compile-failure';failed=true;}
    else Object.assign(record,JSON.parse(readFileSync(join(directory,'build.json'),'utf8')),{status:'ok',binaryBytes:statSync(join(directory,'program')).size});
    builds.push(record);console.log(`build ${id}: ${record.status}`);
}
write('builds.json',builds);
const cases=fixtures(quick?[0,1,16]:manifest.sizes,manifest.seed);
for(const f of cases) {
    const batches=quick||sanitize?1:manifest.batches;
    const data=input(f,batches), want=JSON.stringify(expected(f,batches));
    writeFileSync(join(out,`${f.id}.input`),data);
    const identity=createHash('sha256').update(data).digest('hex');
    const candidates=builds.filter(b=>b.workload===f.workload && b.status==='ok');
    const records=new Map<string,any>(candidates.map(b=>[b.id,{fixture:f.id,implementation:b.implementation,inputSha256:identity,batches,status:'ok',samplesMs:[],warmups:quick?0:manifest.warmups}]));
    for(let sample=-(quick?0:manifest.warmups);sample<(quick||sanitize?1:manifest.samples);sample++) {
        // Deterministically shuffle each round, avoiding fixed implementation order.
        const order=[...candidates];let state=(manifest.seed+sample+f.values.length)>>>0;
        for(let i=order.length-1;i>0;i--) {state=(Math.imul(state,1664525)+1013904223)>>>0;const j=state%(i+1);[order[i],order[j]]=[order[j],order[i]];}
        for(const b of order) {
            const record=records.get(b.id);if(record.status!=='ok') continue;
            const start=performance.now();const r=spawnSync(b.command,b.args,{input:data,encoding:'utf8',timeout:manifest.timeoutMs,maxBuffer:32*1024*1024});const ms=performance.now()-start;
            const prefix=join(out,`${f.id}-${b.implementation}-${sample}`);
            writeFileSync(prefix+'.stdout',r.stdout??'');writeFileSync(prefix+'.stderr',r.stderr??'');
            if(r.status!==0) record.status=(r.error as NodeJS.ErrnoException | undefined)?.code==='ETIMEDOUT'?'timeout':'crash';
            else {try {if(JSON.stringify(JSON.parse(r.stdout.trim().replace(/^\x1e/,'')))!==want) record.status='wrong-result';} catch {record.status='wrong-result';}}
            if(record.status!=='ok') {failed=true;record.exitStatus=r.status;record.signal=r.signal;record.error=r.error?.message;}
            else if(sample>=0) record.samplesMs.push(ms);
        }
    }
    results.push(...records.values());console.log(`validated ${f.id}`);
}
write('results.json',results);
write('summary.json',{status:failed?'failed':'ok',profile:sanitize?'ASan/UBSan correctness':'timing',buildCount:builds.length,resultCount:results.length,unavailable:['kernel-only time','allocation volume','peak live bytes','retains/releases','copied bytes','Go GC statistics','peak process RSS','compile peak memory','individual lowering/emission subphases'],out});
console.log(`Artifacts: ${out}`);if(failed) process.exitCode=1;
