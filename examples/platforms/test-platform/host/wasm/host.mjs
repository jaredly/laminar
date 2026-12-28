/** `Console.print :: (String) -> ()` */
export function consolePrint(text) {
    process.stdout.write(`${text}\n`);
    return { status: 'ok', value: null };
}
