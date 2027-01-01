declare module 'virtual:playground-host-types' {
    export const files: Record<string, string>;
    export const contract: string;
    export const requests: string;
}

declare module 'virtual:playground-host-runner' {
    const source: string;
    export default source;
}
