"""Convert Tree-sitter's nested spans to Vim byte-column ranges."""
import json
import os
from html.parser import HTMLParser
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


class HighlightRanges(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_code = False
        self.captures = []
        self.ranges = []
        self.line = 1
        self.column = 1

    def handle_starttag(self, tag, attrs):
        if tag == "code":
            self.in_code = True
        elif tag == "span" and self.in_code:
            self.captures.append(dict(attrs).get("class", ""))

    def handle_endtag(self, tag):
        if tag == "code":
            self.in_code = False
        elif tag == "span" and self.in_code:
            self.captures.pop()

    def handle_data(self, data):
        if not self.in_code:
            return
        capture = self.captures[-1] if self.captures else ""
        for index, part in enumerate(data.split("\n")):
            if index:
                self.line += 1
                self.column = 1
            end = self.column + len(part.encode("utf-8"))
            if capture and capture != "variable" and end > self.column:
                self.ranges.append(
                    (capture, [self.line, self.column, self.line, end])
                )
            self.column = end


def main():
    support = Path(__file__).resolve().parent
    checkout = support.parent.parent.parent
    tree_sitter = checkout / "node_modules" / "tree-sitter-cli" / "tree-sitter"
    if not tree_sitter.is_file():
        sys.exit("Run bun install from the Laminar checkout to install Tree-sitter.")
    languages = support / "languages"
    if not (languages / "tree-sitter-laminar" / "src" / "parser.c").is_file():
        sys.exit(
            "Generate the Vim parser with the command in docs/tree-sitter-workflow.md."
        )

    with TemporaryDirectory() as temp:
        source = Path(temp, "buffer.lm")
        source.write_bytes(sys.stdin.buffer.read())
        config = Path(temp, "config.json")
        config.write_text(json.dumps({"parser-directories": [str(languages)]}))
        result = subprocess.run(
            [
                tree_sitter, "highlight", "--config-path", config,
                "--html", "--style", "minimal", "--layout", "fragment", source,
            ],
            env={**os.environ, "XDG_CACHE_HOME": str(support / "cache")},
            capture_output=True,
            encoding="utf-8",
            timeout=30,
        )
    if result.returncode:
        sys.exit(result.stderr.strip() or "tree-sitter highlight failed")
    ranges = HighlightRanges()
    ranges.feed(result.stdout)
    ranges.close()
    print(json.dumps(ranges.ranges, separators=(",", ":")))


if __name__ == "__main__":
    main()
