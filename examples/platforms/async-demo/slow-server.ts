// The server that `requests.lm` asks. `/slow/<text>` answers `<text>` after a second, and any other
// path is a 404 at once. It says when a client gives up.
import { createServer } from 'node:http';

createServer((request, response) => {
    const [, kind, text] = (request.url ?? '').split('/');
    if (kind !== 'slow') {
        response.writeHead(404).end();
        return;
    }
    console.log(`${text} asked for`);
    const answer = setTimeout(() => response.end(text), 1000);
    response.on('close', () => {
        clearTimeout(answer);
        console.log(`${text} ${response.writableFinished ? 'answered' : 'aborted'}`);
    });
}).listen(18081, '127.0.0.1', () => console.log('listening on http://127.0.0.1:18081'));
