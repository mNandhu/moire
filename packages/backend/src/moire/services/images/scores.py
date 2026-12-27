"""What the Scores of some images say of what they share (a character, a
model): one average, once enough of them have one."""

from __future__ import annotations

# An average shows only once this many of the images are scored.
SCORED_ENOUGH = 5


def average(count: int, total: float | None) -> float | None:
    """Of ``count`` scored images whose Scores add up to ``total``."""
    return round((total or 0) / count, 2) if count >= SCORED_ENOUGH else None
