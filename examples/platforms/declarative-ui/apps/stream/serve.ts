import { createServer } from 'node:http';

const chunks = ['first', ' second', ' third'];

createServer((request, response) => {
    if (request.url !== '/stream') {
        response.writeHead(404).end();
        return;
    }
    response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'text/plain; charset=utf-8',
    });
    response.write(chunks[0]);
    let next = 1;
    const timer = setInterval(() => {
        if (next === chunks.length) response.end();
        else response.write(chunks[next++]);
    }, 700);
    response.once('close', () => clearInterval(timer));
}).listen(18082, '127.0.0.1', () => {
    console.log('Streaming text at http://127.0.0.1:18082/stream');
});
