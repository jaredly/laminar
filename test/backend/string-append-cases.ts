/** Programs that append to strings, for the backends that can do it in place. */

export const go = `fn go(n: Int, s: String): String {if n == 0 { s } else { go(n - 1, "\${s}x") }}\n`;
const x = (length: number) => 'x'.repeat(length);

/** `size` is a length at which the backend appends in place. */
export function appendCases(size: number): { name: string; source: string; expected: unknown }[] {
    return [
        { name: 'from the empty string', source: `${go}go(300, "")`, expected: x(300) },
        {
            name: 'a string given twice',
            source: `fn twice(n: Int, s: String): String {if n == 0 { s } else { twice(n - 1, "\${s}\${s}") }}
twice(9, "x")`,
            expected: x(512),
        },
        {
            name: 'a string given twice around other text',
            source: `${go}{let s = go(${size}, "")\n "\${s}-\${s}"}`,
            expected: `${x(size)}-${x(size)}`,
        },
        {
            name: 'a string that is read again',
            source: `${go}{let s = go(${size}, "")\n let t = "\${s}y"\n let u = "\${s}z"\n (s, t, u)}`,
            expected: [x(size), `${x(size)}y`, `${x(size)}z`],
        },
        {
            name: 'a string that was itself appended to, twice',
            source: `${go}{let s = go(${size}, "")
 let t = "\${s}y"
 let u = "\${t}1"
 let v = "\${t}2"
 let w = "\${u}3"
 (s, t, u, v, w, "\${v}4")}`,
            expected: ['', 'y', 'y1', 'y2', 'y13', 'y24'].map((tail) => x(size) + tail),
        },
        {
            name: 'a string in a list',
            source: `${go}fn head(l: List(String)): String {match l {[] -> ""\n[h, ..._] -> h}}
fn f(l: List(String)): (String, List(String)) {("\${head(l)}y", l)}
f([go(${size}, "")])`,
            expected: [`${x(size)}y`, [x(size)]],
        },
        {
            name: 'a string in a closure that runs twice',
            source: `${go}{let s = go(${size}, "")\n let f = fn (n: Int) "\${s}\${n}"\n (f(1), f(2))}`,
            expected: [`${x(size)}1`, `${x(size)}2`],
        },
        {
            name: 'a constant',
            source: `const k = "${x(size)}"\nfn f(n: Int) {"\${k}\${n}"}\n(f(1), f(2), k)`,
            expected: [`${x(size)}1`, `${x(size)}2`, x(size)],
        },
        {
            name: 'a constant made by appending',
            source: `${go}const k = "\${go(${size}, "")}y"\n("\${k}1", "\${k}2")`,
            expected: [`${x(size)}y1`, `${x(size)}y2`],
        },
        {
            name: 'a later part that throws',
            source: `${go}fn part(n: Int): String {if n == 2 { throw No } else { "y" }}
fn f(n: Int): String {let s = go(${size}, "")\n try {"\${s}\${part(n)}"} catch {No -> "no"}}
(f(1), f(2))`,
            expected: [`${x(size)}y`, 'no'],
        },
        {
            name: 'parts of every kind, longer than the room left',
            source: `${go}"\${go(${size}, "")}\${1}\${true}\${2.5}\${'c'}\${("a", 2)}\${go(500, "")}!"`,
            expected: `${x(size)}1true2.5c("a", 2)${x(500)}!`,
        },
    ];
}
