//! The Rust half of the `local:ratatui` platform: a C ABI over a subset of ratatui.
//! `include/laminar_ratatui.h` documents the contract. Keep the two in step.
//!
//! `widgets` and `terminal` are safe Rust. All `unsafe` is here, at the boundary.

mod terminal;
mod widgets;

use std::ffi::{c_char, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::slice;

use ratatui::layout::Constraint;
use ratatui::style::{Color, Modifier, Style};
use terminal::{Event, Terminal};
use widgets::Widget;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Str {
    data: *const u8,
    length: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RawColor {
    kind: u8,
    r: u8,
    g: u8,
    b: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RawStyle {
    fg: RawColor,
    bg: RawColor,
    bold: u8,
    reversed: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct RawSize {
    kind: u32,
    value: u32,
}

#[repr(C)]
pub struct RawEvent {
    key: Str,
    width: u32,
    height: u32,
}

impl From<RawColor> for Color {
    fn from(color: RawColor) -> Color {
        match color.kind {
            1 => Color::Black,
            2 => Color::Red,
            3 => Color::Green,
            4 => Color::Yellow,
            5 => Color::Blue,
            6 => Color::Magenta,
            7 => Color::Cyan,
            8 => Color::Gray,
            9 => Color::White,
            10 => Color::Rgb(color.r, color.g, color.b),
            _ => Color::Reset,
        }
    }
}

impl From<RawStyle> for Style {
    fn from(raw: RawStyle) -> Style {
        let mut style = Style::new().fg(raw.fg.into()).bg(raw.bg.into());
        if raw.bold != 0 {
            style = style.add_modifier(Modifier::BOLD);
        }
        if raw.reversed != 0 {
            style = style.add_modifier(Modifier::REVERSED);
        }
        style
    }
}

impl From<RawSize> for Constraint {
    fn from(size: RawSize) -> Constraint {
        let value = size.value.min(u16::MAX.into()) as u16;
        match size.kind {
            0 => Constraint::Length(value),
            1 => Constraint::Percentage(value.min(100)),
            2 => Constraint::Min(value),
            _ => Constraint::Fill(value),
        }
    }
}

/// The terminal with what the C side has built so far.
pub struct Handle {
    terminal: Terminal,
    stack: Vec<Widget>,
    strings: Vec<String>,
    rows: Vec<Vec<String>>,
    key: String,
    error: Option<String>,
}

type Outcome<T> = Result<T, String>;

impl Handle {
    /// Run one step unless an earlier one failed. A panic must not unwind into C, so it becomes
    /// the frame's error.
    fn step<T>(&mut self, f: impl FnOnce(&mut Handle) -> Outcome<T>) -> Option<T> {
        if self.error.is_some() {
            return None;
        }
        let error = match catch_unwind(AssertUnwindSafe(|| f(self))) {
            Ok(Ok(value)) => return Some(value),
            Ok(Err(error)) => error,
            Err(_) => "ratatui panicked".to_string(),
        };
        self.error = Some(error);
        None
    }

    fn push(&mut self, widget: impl FnOnce(&mut Handle) -> Widget) {
        self.step(|handle| {
            let widget = widget(handle);
            handle.stack.push(widget);
            Ok(())
        });
    }
}

/// # Safety
/// `data` must point to `length` readable values, unless `length` is 0.
unsafe fn view<'a, T>(data: *const T, length: usize) -> &'a [T] {
    if length == 0 {
        &[]
    } else {
        slice::from_raw_parts(data, length)
    }
}

/// # Safety
/// As for [`view`].
unsafe fn string(text: Str) -> String {
    String::from_utf8_lossy(view(text.data, text.length)).into_owned()
}

/// # Safety
/// As for [`view`].
unsafe fn constraints(sizes: *const RawSize, count: usize) -> Vec<Constraint> {
    view(sizes, count)
        .iter()
        .map(|size| (*size).into())
        .collect()
}

// Every function below trusts its C caller for the same things: `handle` came from `rt_open` and
// is not closed, no other call is using it, and each pointer matches its length.

#[no_mangle]
pub unsafe extern "C" fn rt_open(headless: *const c_char) -> *mut Handle {
    let size = (!headless.is_null()).then(|| CStr::from_ptr(headless).to_string_lossy());
    match catch_unwind(|| Terminal::open(size.as_deref())) {
        Ok(Ok(terminal)) => Box::into_raw(Box::new(Handle {
            terminal,
            stack: vec![],
            strings: vec![],
            rows: vec![],
            key: String::new(),
            error: None,
        })),
        Ok(Err(error)) => {
            eprintln!("cannot open the terminal: {error}");
            std::ptr::null_mut()
        }
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn rt_close(handle: *mut Handle) {
    if !handle.is_null() {
        let handle = Box::from_raw(handle);
        let _ = catch_unwind(AssertUnwindSafe(|| drop(handle)));
    }
}

#[no_mangle]
pub unsafe extern "C" fn rt_next(handle: *mut Handle, tick_ms: u32, out: *mut RawEvent) -> i32 {
    let handle = &mut *handle;
    let empty = Str {
        data: std::ptr::null(),
        length: 0,
    };
    let mut event = RawEvent {
        key: empty,
        width: 0,
        height: 0,
    };
    let kind = match handle.step(|h| h.terminal.next(tick_ms).map_err(|e| e.to_string())) {
        None => -1,
        Some(Event::Key(key)) => {
            handle.key = key;
            event.key = Str {
                data: handle.key.as_ptr(),
                length: handle.key.len(),
            };
            0
        }
        Some(Event::Tick) => 1,
        Some(Event::Resize(width, height)) => {
            (event.width, event.height) = (width.into(), height.into());
            2
        }
        Some(Event::Closed) => 3,
        Some(Event::Interrupted) => 4,
    };
    out.write(event);
    kind
}

#[no_mangle]
pub unsafe extern "C" fn rt_error(handle: *const Handle) -> Str {
    let error = (*handle).error.as_deref().unwrap_or("no error");
    Str {
        data: error.as_ptr(),
        length: error.len(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn rt_text(handle: *mut Handle, style: RawStyle, text: Str) {
    (*handle).push(|_| Widget::Text(style.into(), string(text)));
}

#[no_mangle]
pub unsafe extern "C" fn rt_gauge(handle: *mut Handle, style: RawStyle, ratio: f64, label: Str) {
    // ratatui panics on a ratio outside 0 through 1. NaN becomes 0.
    let ratio = if ratio.is_nan() {
        0.0
    } else {
        ratio.clamp(0.0, 1.0)
    };
    (*handle).push(|_| Widget::Gauge(style.into(), ratio, string(label)));
}

#[no_mangle]
pub unsafe extern "C" fn rt_sparkline(
    handle: *mut Handle,
    style: RawStyle,
    data: *const u32,
    count: usize,
) {
    (*handle).push(|_| {
        let data = view(data, count)
            .iter()
            .map(|value| u64::from(*value))
            .collect();
        Widget::Sparkline(style.into(), data)
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_string(handle: *mut Handle, text: Str) {
    (*handle).step(|h| {
        h.strings.push(string(text));
        Ok(())
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_items(handle: *mut Handle, selected: i64, style: RawStyle) {
    (*handle).push(|h| {
        let items = std::mem::take(&mut h.strings);
        let selected = usize::try_from(selected)
            .ok()
            .filter(|index| *index < items.len());
        Widget::Items(items, selected, style.into())
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_table_row(handle: *mut Handle) {
    (*handle).step(|h| {
        let row = std::mem::take(&mut h.strings);
        h.rows.push(row);
        Ok(())
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_table(handle: *mut Handle, columns: *const RawSize, count: usize) {
    (*handle).push(|h| Widget::Table(std::mem::take(&mut h.rows), constraints(columns, count)));
}

#[no_mangle]
pub unsafe extern "C" fn rt_block(handle: *mut Handle, style: RawStyle, title: Str) {
    (*handle).step(|h| {
        let child = h.stack.pop().ok_or("rt_block needs a child")?;
        h.stack
            .push(Widget::Block(style.into(), string(title), Box::new(child)));
        Ok(())
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_split(
    handle: *mut Handle,
    vertical: i32,
    sizes: *const RawSize,
    count: usize,
) {
    (*handle).step(|h| {
        let start = h
            .stack
            .len()
            .checked_sub(count)
            .ok_or("rt_split needs more children")?;
        let children = h.stack.split_off(start);
        h.stack.push(Widget::Split(
            vertical != 0,
            constraints(sizes, count),
            children,
        ));
        Ok(())
    });
}

#[no_mangle]
pub unsafe extern "C" fn rt_draw(handle: *mut Handle) -> i32 {
    let drawn = (*handle).step(|h| {
        let root = h.stack.pop().ok_or("rt_draw needs a widget")?;
        if !(h.stack.is_empty() && h.strings.is_empty() && h.rows.is_empty()) {
            return Err("rt_draw found unused widgets".to_string());
        }
        h.terminal.draw(&root).map_err(|e| e.to_string())
    });
    if drawn.is_some() {
        0
    } else {
        -1
    }
}
