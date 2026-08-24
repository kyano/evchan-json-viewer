#!/usr/bin/env python3
"""Dev server for the manual JSON fixtures (test tooling; never shipped).

Serves this directory on 127.0.0.1. Usage: python3 tests/manual/serve.py [port]
"""
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent


class FixtureHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(directory=str(ROOT), *args, **kwargs)

    def guess_type(self, path):
        name = Path(path).name
        if name == "hal.json":
            return "application/hal+json"
        if name.endswith(".json"):
            return "application/json"
        return super().guess_type(path)


def main(port: int) -> None:
    ThreadingHTTPServer(("127.0.0.1", port), FixtureHandler).serve_forever()


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 8000)
