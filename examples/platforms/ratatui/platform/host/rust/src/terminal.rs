//! The real terminal, or a scripted one for tests.

use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ratatui::backend::TestBackend;
use ratatui::crossterm::event::{self, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::style::Color;
use ratatui::DefaultTerminal;
use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};

use crate::widgets::Widget;

pub enum Event {
    /// A browser `KeyboardEvent.key` name.
    Key(String),
    Tick,
    Resize(u16, u16),
    Closed,
    Interrupted,
}

/// How long a wait can go without noticing a signal.
const SLICE: Duration = Duration::from_millis(50);

pub enum Terminal {
    Real {
        terminal: DefaultTerminal,
        stop: Arc<AtomicBool>,
        last_tick: Instant,
    },
    Scripted {
        terminal: ratatui::Terminal<TestBackend>,
        frame: u32,
    },
}

impl Terminal {
    /// `headless` is a size such as `80x24`.
    pub fn open(headless: Option<&str>) -> io::Result<Terminal> {
        if let Some(size) = headless {
            let invalid = || io::Error::other(format!("{size:?} is not a size such as 80x24"));
            let (width, height) = size.split_once('x').ok_or_else(invalid)?;
            let parse = |text: &str| text.parse::<u16>().map_err(|_| invalid());
            let backend = TestBackend::new(parse(width)?, parse(height)?);
            let terminal = ratatui::Terminal::new(backend).map_err(io::Error::other)?;
            return Ok(Terminal::Scripted { terminal, frame: 0 });
        }
        let stop = Arc::new(AtomicBool::new(false));
        for signal in [SIGINT, SIGTERM, SIGHUP] {
            signal_hook::flag::register(signal, stop.clone())?;
        }
        // Also installs a panic hook that restores the terminal.
        let terminal = ratatui::try_init()?;
        Ok(Terminal::Real {
            terminal,
            stop,
            last_tick: Instant::now(),
        })
    }

    pub fn draw(&mut self, root: &Widget) -> io::Result<()> {
        match self {
            Terminal::Real { terminal, .. } => {
                terminal.draw(|frame| root.draw(frame, frame.area()))?;
                Ok(())
            }
            Terminal::Scripted {
                terminal,
                frame: count,
            } => {
                terminal
                    .draw(|frame| root.draw(frame, frame.area()))
                    .map_err(io::Error::other)?;
                let buffer = terminal.backend().buffer();
                let mut out = io::stdout().lock();
                writeln!(out, "--- frame {count}")?;
                let rows = || buffer.content.chunks(buffer.area.width.max(1).into());
                for row in rows() {
                    let line: String = row.iter().map(|cell| cell.symbol()).collect();
                    writeln!(out, "{}", line.trim_end())?;
                }
                // Then each run of cells whose style is not the default, as `@x,y fg bg modifiers text`.
                for (y, row) in rows().enumerate() {
                    let mut x = 0;
                    for run in row.chunk_by(|a, b| a.style() == b.style()) {
                        let (fg, bg, modifier) = (run[0].fg, run[0].bg, run[0].modifier);
                        if (fg, bg) != (Color::Reset, Color::Reset) || !modifier.is_empty() {
                            let text: String = run.iter().map(|cell| cell.symbol()).collect();
                            writeln!(out, "@{x},{y} {fg:?} {bg:?} {modifier:?} {text:?}")?;
                        }
                        x += run.len();
                    }
                }
                *count += 1;
                out.flush()
            }
        }
    }

    pub fn next(&mut self, tick_ms: u32) -> io::Result<Event> {
        match self {
            Terminal::Scripted { terminal, .. } => scripted(terminal),
            Terminal::Real {
                stop, last_tick, ..
            } => {
                let tick = (tick_ms > 0).then(|| Duration::from_millis(tick_ms.into()));
                loop {
                    if stop.load(Ordering::Relaxed) {
                        return Ok(Event::Closed);
                    }
                    let left = tick.map(|tick| tick.saturating_sub(last_tick.elapsed()));
                    if left == Some(Duration::ZERO) {
                        *last_tick = Instant::now();
                        return Ok(Event::Tick);
                    }
                    if event::poll(left.unwrap_or(SLICE).min(SLICE))? {
                        if let Some(event) = translate(event::read()?) {
                            return Ok(event);
                        }
                    }
                }
            }
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        if let Terminal::Real { .. } = self {
            ratatui::restore();
        }
    }
}

/// One event per line: `key ArrowUp`, `tick` or `resize 40 10`. End of input is `Closed`.
fn scripted(terminal: &mut ratatui::Terminal<TestBackend>) -> io::Result<Event> {
    let mut line = String::new();
    if io::stdin().lock().read_line(&mut line)? == 0 {
        return Ok(Event::Closed);
    }
    let line = line.trim_end_matches(['\r', '\n']);
    let invalid = || io::Error::other(format!("unknown scripted event {line:?}"));
    if let Some(key) = line.strip_prefix("key ") {
        return Ok(Event::Key(key.to_string()));
    }
    if line == "tick" {
        return Ok(Event::Tick);
    }
    let size = line
        .strip_prefix("resize ")
        .and_then(|size| size.split_once(' '));
    let (width, height) = size.ok_or_else(invalid)?;
    let (width, height) = match (width.parse(), height.parse()) {
        (Ok(width), Ok(height)) => (width, height),
        _ => return Err(invalid()),
    };
    terminal.backend_mut().resize(width, height);
    Ok(Event::Resize(width, height))
}

/// Ctrl, Alt and Meta chords are ignored, except that Ctrl-C interrupts.
fn translate(event: event::Event) -> Option<Event> {
    match event {
        event::Event::Resize(width, height) => Some(Event::Resize(width, height)),
        event::Event::Key(key) if key.kind != KeyEventKind::Release => translate_key(key),
        _ => None,
    }
}

fn translate_key(key: KeyEvent) -> Option<Event> {
    if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
        return Some(Event::Interrupted);
    }
    let chord =
        KeyModifiers::CONTROL | KeyModifiers::ALT | KeyModifiers::SUPER | KeyModifiers::META;
    if key.modifiers.intersects(chord) {
        return None;
    }
    let name = match key.code {
        KeyCode::Char(c) => return Some(Event::Key(c.to_string())),
        KeyCode::Up => "ArrowUp",
        KeyCode::Down => "ArrowDown",
        KeyCode::Left => "ArrowLeft",
        KeyCode::Right => "ArrowRight",
        KeyCode::Enter => "Enter",
        KeyCode::Esc => "Escape",
        KeyCode::Tab | KeyCode::BackTab => "Tab",
        KeyCode::Backspace => "Backspace",
        KeyCode::Delete => "Delete",
        KeyCode::Home => "Home",
        KeyCode::End => "End",
        KeyCode::PageUp => "PageUp",
        KeyCode::PageDown => "PageDown",
        _ => return None,
    };
    Some(Event::Key(name.to_string()))
}
