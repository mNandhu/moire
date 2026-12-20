"""This suite's bench env: ``benvcore`` with BENCH = ``$BENCH_WORK/llm``.

The LLM connection comes from the process environment (``LLM_BASE_URL``,
``LLM_API_KEY``, ``LLM_MODEL``, ``LLM_CA_BUNDLE``), as for the app.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benvcore import *  # noqa: E402,F401,F403
from benvcore import LIVE_DATA, setup as _setup, work  # noqa: E402

BENCH = work("llm")
DB = BENCH / "moire.db"
THUMBS = BENCH / "thumbs"
RESULTS = BENCH / "results"


def setup(**extra: str) -> None:
    if not DB.exists():
        raise SystemExit(
            f"bench: no {DB}. Make it with data/snapshot.py and data/make_safe.py (README)."
        )
    THUMBS.mkdir(exist_ok=True)
    _setup(BENCH, DB, THUMBS, **extra)


def copy_thumb(key: str) -> bool:
    """Copy one live thumbnail into scratch (read-only on the live side)."""
    src, dst = LIVE_DATA / "thumbs" / key, THUMBS / key
    if dst.exists():
        return True
    if not src.exists():
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(src.read_bytes())
    return True
