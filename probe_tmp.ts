import { resourceMetrics } from './test/backend/resource-metrics.ts';
console.log(await resourceMetrics('fn f(x) {"${x}"}\nf(1)'));
