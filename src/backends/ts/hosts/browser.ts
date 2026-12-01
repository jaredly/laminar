import type { TsHost } from '../runtime.ts';

/** Direct-style browser host: input callbacks must return synchronously. Files are virtual. */
export function browserHost(
    options: {
        stdout?: (text: string) => void;
        stdin?: () => string;
        key?: (milliseconds: number) => string;
        seed?: number;
        files?: Map<string, Uint8Array>;
    } = {},
): TsHost {
    const { files, ...host } = options;
    if (!files) return host;
    return {
        ...host,
        readFileSync(path) {
            const bytes = files.get(path);
            if (!bytes) throw new Error('Missing file: ' + path);
            return bytes.slice();
        },
        writeFileSync(path, bytes) {
            files.set(path, bytes.slice());
        },
    };
}
