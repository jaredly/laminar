import {parsers} from 'prettier/parser-babel.js'
import {migratePure} from './scripts/migrate-pure.ts'
import fs from 'node:fs'
for (const path of process.argv.slice(2)){
let text=fs.readFileSync(path,'utf8')
let edits:number[]=[]
const file=parsers['babel-ts'].parse(text,{})
function visit(n:ts.Node){
if(n.type==='StringLiteral'||n.type==='TemplateLiteral'){
const start=n.start+1;
let raw=text.slice(start,n.end-1)
if(!/\b(fn|let|match)\b|::/.test(raw)||/laminar:|\bmut\b/.test(raw))return;
if(n.type==='TemplateLiteral'){
let prev=n.quasis[0];
for(const span of n.quasis.slice(1)){
const a=prev.end-start,b=span.start-start;
raw=raw.slice(0,a)+(a===0?' '.repeat(b-a):raw.slice(a,b)==='${loan}'?'~a    ':'v'.repeat(b-a))+raw.slice(b); prev=span
}
}
let map:number[]=[]
let source=''
for(let i=0;i<raw.length;i++){
map.push(start+i)
if(raw[i]==='\\'){i++;source+=raw[i]==='n'?'\n':raw[i]}else source+=raw[i]
}
let after=migratePure(source,{pragma:false})
let j=0
for(let i=0;i<source.length;i++){
if(after.slice(j,j+4)==='mut '&&source.slice(i,i+4)!=='mut '){edits.push(map[i]);j+=4}
if(after[j++]!==source[i]) throw Error(source)
}
}else for(const child of Object.values(n)){if (Array.isArray(child)) child.forEach(v=>v?.type&&visit(v));else if(child?.type) visit(child)}
}
visit(file)
for(const off of edits.sort((a,b)=>b-a)) text=text.slice(0,off)+'mut '+text.slice(off)
if(edits.length)fs.writeFileSync(path,text)
}
