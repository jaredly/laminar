// The imageDraw application shared by the native and browser conformance tests.

export const MODE = `type Mode := [
    /// Checkerboard tiles.
    Blocks
    /// Diagonal stripes.
    Stripes
]

impl Mode {
    derive schema
}
`;

export const SETTINGS = `import ./Mode
import pf.Rgb

type Settings := {
    /// Canvas background.
    background: Rgb,
    /// Canvas foreground.
    foreground: Rgb,
    /// Optional accent used every eleventh pixel.
    accent: Option(Rgb),
    /// Pattern to draw.
    mode: Mode,
    /// Panel width in pixels.
    width: U8 = 16,
    /// Panel height in pixels.
    height: U8 = 12,
    /// Repeat factor mixed into the pattern.
    repeats: U8 = 1,
    /// Draw a one-pixel border.
    border: Bool = true,
    /// A free-form label that is not drawn.
    title: String = "image",
}

impl Settings {
    derive schema
}
`;

export const MAIN = `app { pf: platform "../pf" }
import ./Settings as Config
import ./Mode
import pf.Canvas
import pf.Rgb

fn base(shade: Int, background: Rgb, foreground: Rgb): Rgb {
    if shade == 0 then background else foreground
}

fn shadeOf(x: Int, y: Int, mode: Mode, repeats: Int): Int {
    match mode {
        Mode.Blocks -> ((x / 2) + (y / 2) + repeats) % 2
        Mode.Stripes -> (x + y + repeats) % 4
    }
}

fn choose(
    shade: Int,
    x: Int,
    y: Int,
    width: Int,
    height: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
): Rgb {
    if border && (x == 0 || y == 0 || x == width - 1 || y == height - 1) then {
        foreground
    } else {
        match accent {
            Option.Some(color) -> {
                if (x * 3 + y * 5) % 11 == 0 then color else base(shade, background, foreground)
            }
            Option.None -> base(shade, background, foreground)
        }
    }
}

fn row(
    x: Int,
    y: Int,
    width: Int,
    height: Int,
    mode: Mode,
    repeats: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
    mut ~canvas: mut ~Canvas,
) {
    if x >= width then { () } else {
        let color = choose(
            shadeOf(x, y, mode, repeats),
            x,
            y,
            width,
            height,
            border,
            background,
            foreground,
            accent,
        )
        Canvas.putPixel(~canvas, x, y, color)
        row(
            x + 1,
            y,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    }
}

fn rows(
    y: Int,
    width: Int,
    height: Int,
    mode: Mode,
    repeats: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
    mut ~canvas: mut ~Canvas,
) {
    if y >= height then { () } else {
        row(
            0,
            y,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
        rows(
            y + 1,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    }
}

fn main(config, mut ~canvas) {
    let Config.{background, foreground, accent, mode, width, height, repeats, border, title: _} = config
    try {
        rows(
            0,
            Int.fromInteger(width),
            Int.fromInteger(height),
            mode,
            Int.fromInteger(repeats),
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    } catch {
        OutOfBounds(_) -> {
            try { Canvas.putPixel(~canvas, 0, 0, foreground) } catch { _ -> () }
        }
        DivisionByZero -> { () }
    }
}
`;
