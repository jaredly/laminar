//! One frame as an owned tree, and how to draw it.

use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::Text;
use ratatui::widgets::{Block, Gauge, List, ListState, Paragraph, Row, Sparkline, Table, Wrap};
use ratatui::Frame;

pub enum Widget {
    Text(Style, String),
    Items(Vec<String>, Option<usize>, Style),
    Gauge(Style, f64, String),
    Sparkline(Style, Vec<u64>),
    /// The first row is the header.
    Table(Vec<Vec<String>>, Vec<Constraint>),
    Block(Style, String, Box<Widget>),
    /// Vertical or horizontal, with one size per child.
    Split(bool, Vec<Constraint>, Vec<Widget>),
}

impl Widget {
    pub fn draw(&self, frame: &mut Frame, area: Rect) {
        match self {
            Widget::Text(style, text) => {
                let text = Text::raw(text.as_str());
                let paragraph = Paragraph::new(text)
                    .style(*style)
                    .wrap(Wrap { trim: false });
                frame.render_widget(paragraph, area);
            }
            Widget::Items(items, selected, style) => {
                let list = List::new(items.iter().map(String::as_str)).highlight_style(*style);
                // The state is new each frame, so ratatui scrolls just enough to show the selection.
                let mut state = ListState::default().with_selected(*selected);
                frame.render_stateful_widget(list, area, &mut state);
            }
            Widget::Gauge(style, ratio, label) => {
                let gauge = Gauge::default()
                    .gauge_style(*style)
                    .ratio(*ratio)
                    .label(label.as_str());
                frame.render_widget(gauge, area);
            }
            Widget::Sparkline(style, data) => {
                frame.render_widget(Sparkline::default().style(*style).data(data), area);
            }
            Widget::Table(rows, columns) => {
                let row = |cells: &Vec<String>| Row::new(cells.clone());
                let mut rows = rows.iter();
                let mut table = Table::default().widths(columns.iter().copied());
                if let Some(header) = rows.next() {
                    table = table.header(row(header).style(Modifier::BOLD));
                }
                frame.render_widget(table.rows(rows.map(row)), area);
            }
            Widget::Block(style, title, child) => {
                let block = Block::bordered().title(title.as_str()).border_style(*style);
                let inner = block.inner(area);
                frame.render_widget(block, area);
                child.draw(frame, inner);
            }
            Widget::Split(vertical, sizes, children) => {
                let direction = if *vertical {
                    Direction::Vertical
                } else {
                    Direction::Horizontal
                };
                let areas = Layout::new(direction, sizes.iter().copied()).split(area);
                for (child, area) in children.iter().zip(areas.iter()) {
                    child.draw(frame, *area);
                }
            }
        }
    }
}
