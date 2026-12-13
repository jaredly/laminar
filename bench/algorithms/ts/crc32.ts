export function kernel(input: ArrayLike<number>) {
    let crc = -1;
    for (let i = 0; i < input.length; i++) {
        crc ^= input[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return ~crc >>> 0;
}
