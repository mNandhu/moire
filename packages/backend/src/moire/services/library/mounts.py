"""Which mount a library's folder is on, read from /proc/self/mountinfo.

A drive that unmounts (an automount's idle timeout, a manual umount) takes
every inotify watch under it along, silently: the watcher keeps running and
sees nothing once the drive is back. The mount id tells a remount apart, and
reading mountinfo never touches the path, so it never wakes an automount.
Linux only: elsewhere `mount_of` returns None and nothing is checked.
"""

from __future__ import annotations

import os
import re
from typing import NamedTuple

MOUNTINFO = "/proc/self/mountinfo"
# The id remembered while a library's drive is away: no mount has it.
AWAY = -1


class Mount(NamedTuple):
    id: int
    point: str
    fstype: str


def _unescape(field: str) -> str:
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), field)


def parse_mountinfo(text: str) -> list[Mount]:
    mounts = []
    for line in text.splitlines():
        parts = line.split()
        if "-" not in parts:
            continue
        sep = parts.index("-")
        if sep < 5 or sep + 1 >= len(parts):
            continue
        mounts.append(Mount(int(parts[0]), _unescape(parts[4]), parts[sep + 1]))
    return mounts


def _under(path: str, point: str) -> bool:
    return point == "/" or path == point or path.startswith(point.rstrip("/") + "/")


def top_mount(path: str, mounts: list[Mount]) -> Mount | None:
    """The mount `path` is on: the deepest mount point holding it, and of
    mounts stacked on one point the last listed (the one on top)."""
    path = os.path.abspath(path)  # not realpath: that would wake an automount
    best: Mount | None = None
    for m in mounts:
        if _under(path, m.point) and (best is None or len(m.point) >= len(best.point)):
            best = m
    return best


def read_mounts() -> list[Mount] | None:
    try:
        with open(MOUNTINFO, encoding="utf-8", errors="replace") as f:
            return parse_mountinfo(f.read())
    except OSError:
        return None


def needs_rewatch(seen: Mount, now: Mount) -> bool:
    """Whether a watch set up on `seen` must be set up again: a real mount
    (not an automount's placeholder) newly holds the library, on the same
    point or on a deeper one (the drive was not mounted when watched). A
    shallower one means the drive is away: its bare mount point must not be
    watched or scanned as the library."""
    if now.fstype == "autofs":
        return False
    if now.point == seen.point:
        return now.id != seen.id
    return _under(now.point, seen.point)


def after_check(seen: Mount, now: Mount) -> Mount:
    """What to remember after a check that needs no rewatch: the drive's
    absence, as an id no mount has, so its return counts as new even when
    the kernel hands it the old id again."""
    if now.id != seen.id and seen.id != AWAY:
        return Mount(AWAY, seen.point, seen.fstype)
    return seen
