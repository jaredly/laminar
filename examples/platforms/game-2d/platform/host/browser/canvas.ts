import { glyphRows } from './font.ts';
import type { Color, DrawCommand } from './state.ts';

const cssColor = ({ r, g, b, a }: Color, opaque = false) =>
    `rgba(${r}, ${g}, ${b}, ${opaque ? 1 : a / 255})`;

function paintPath(ctx: CanvasRenderingContext2D, filled: boolean, color: Color) {
    if (filled) {
        ctx.fillStyle = cssColor(color);
        ctx.fill();
    } else {
        ctx.strokeStyle = cssColor(color);
        ctx.lineWidth = 1;
        ctx.stroke();
    }
}

export function paintFrame(ctx: CanvasRenderingContext2D, commands: readonly DrawCommand[]) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    for (const command of commands) {
        switch (command[0]) {
            case 'clear': {
                ctx.fillStyle = cssColor(command[1], true);
                ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
                break;
            }
            case 'rect': {
                const [, x, y, width, height, filled, color] = command;
                if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
                    break;
                ctx.beginPath();
                ctx.rect(x, y, width, height);
                paintPath(ctx, filled, color);
                break;
            }
            case 'circle': {
                const [, x, y, radius, filled, color] = command;
                if (![x, y, radius].every(Number.isFinite) || radius <= 0) break;
                ctx.beginPath();
                ctx.arc(x, y, radius, 0, 2 * Math.PI);
                paintPath(ctx, filled, color);
                break;
            }
            case 'line': {
                const [, x1, y1, x2, y2, thickness, color] = command;
                if (![x1, y1, x2, y2, thickness].every(Number.isFinite) || thickness <= 0) break;
                if (x1 === x2 && y1 === y2) {
                    ctx.fillStyle = cssColor(color);
                    ctx.fillRect(x1 - thickness / 2, y1 - thickness / 2, thickness, thickness);
                    break;
                }
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.lineWidth = thickness;
                ctx.strokeStyle = cssColor(color);
                ctx.stroke();
                break;
            }
            case 'triangle': {
                const [, x1, y1, x2, y2, x3, y3, filled, color] = command;
                if (![x1, y1, x2, y2, x3, y3].every(Number.isFinite)) break;
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.lineTo(x3, y3);
                ctx.closePath();
                paintPath(ctx, filled, color);
                break;
            }
            case 'text': {
                const [, x, y, size, text, color] = command;
                if (![x, y, size].every(Number.isFinite) || size <= 0) break;
                const scale = Math.max(1, Math.min(4096, Math.floor(size)));
                ctx.fillStyle = cssColor(color);
                let left = x;
                for (const character of text) {
                    const rows = glyphRows(character.codePointAt(0)!);
                    for (let row = 0; row < 8; row++) {
                        for (let column = 0; column < 8; column++) {
                            if (rows[row] & (1 << column))
                                ctx.fillRect(left + column * scale, y + row * scale, scale, scale);
                        }
                    }
                    left += 8 * scale;
                }
                break;
            }
        }
    }
}
