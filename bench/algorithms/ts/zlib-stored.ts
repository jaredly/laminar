import { kernel as adler } from './adler32.ts';
export function kernel(input: number[] | Uint8Array) {
    const n = input.length;
    if (n > 65535) throw Error('stored block too large');
    const allocate = (size: number) =>
        input instanceof Uint8Array ? new Uint8Array(size) : new Array<number>(size);
    const stream = allocate(n + 11);
    stream[0] = 120;
    stream[1] = stream[2] = 1;
    stream[3] = n & 255;
    stream[4] = n >>> 8;
    stream[5] = 255 - stream[3];
    stream[6] = 255 - stream[4];
    for (let i = 0; i < n; i++) stream[i + 7] = input[i];
    const checksum = adler(input);
    for (let i = 0; i < 4; i++) stream[n + 7 + i] = (checksum >>> (24 - 8 * i)) & 255;
    const length = stream[3] + 256 * stream[4];
    if (
        stream[0] !== 120 ||
        stream[1] !== 1 ||
        stream[2] !== 1 ||
        length + stream[5] + 256 * stream[6] !== 65535 ||
        length + 11 !== stream.length
    )
        throw Error('bad stored header');
    const decoded = allocate(length);
    for (let i = 0; i < length; i++) decoded[i] = stream[i + 7];
    let trailer = 0;
    for (let i = length + 7; i < stream.length; i++) trailer = trailer * 256 + stream[i];
    if (adler(decoded) !== trailer) throw Error('checksum');
    for (let i = 0; i < length; i++) if (input[i] !== decoded[i]) throw Error('round trip');
    return stream;
}
