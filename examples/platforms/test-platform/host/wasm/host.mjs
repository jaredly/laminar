/** `Console.print :: (String) -> ()` */
export function print(text) {
    process.stdout.write(`${text}\n`);
    return { status: 'ok', value: null };
}
