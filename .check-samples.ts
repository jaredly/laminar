import {samples} from './test/backend/execution-samples.ts';
import {checkSource} from './test/backend/checked-source.ts';
import {checkedEntry} from './test/backend/checked-entry.ts';
let n=0;
for (const sample of samples) {
 try {checkSource(checkedEntry(sample.source))} catch(e:any) {console.log(sample.name,'|', e.code, e.message.split('\n')[0]); n++}
}
console.log(n,samples.length)
