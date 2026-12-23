"""A drive that unmounts drops its watches: the watcher sets them up again
once a new mount is on the same mount point, and never while it is away."""

from pathlib import Path

from moire.services.library import mounts
from moire.services.library import watch as library_watch

MOUNTINFO = """\
34 2 259:8 / / rw,relatime shared:1 - ext4 /dev/nvme1n1p3 rw
146 34 0:48 / /mnt/ssd-data rw,relatime shared:52 - autofs systemd-1 rw,fd=90
382 146 259:6 / /mnt/ssd-data rw,relatime shared:170 - ntfs3 /dev/nvme1n1p1 rw
400 34 0:50 / /mnt/my\\040drive rw - ext4 /dev/sdb1 rw
"""


def test_parse_reads_id_point_and_type_and_unescapes_spaces():
    found = mounts.parse_mountinfo(MOUNTINFO)
    assert found[2] == mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    assert found[3].point == "/mnt/my drive"


def test_top_mount_takes_the_deepest_point_and_the_one_on_top():
    found = mounts.parse_mountinfo(MOUNTINFO)
    assert mounts.top_mount("/mnt/ssd-data/out/a", found).id == 382
    assert mounts.top_mount("/mnt/ssd-database", found).id == 34
    assert mounts.top_mount("/mnt/my drive/x", found).id == 400


def test_rewatch_only_for_a_new_real_mount_on_the_same_point():
    seen = mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    away = mounts.Mount(146, "/mnt/ssd-data", "autofs")
    back = mounts.Mount(390, "/mnt/ssd-data", "ntfs3")
    bare = mounts.Mount(34, "/", "ext4")
    assert not mounts.needs_rewatch(seen, seen)
    assert not mounts.needs_rewatch(seen, away)
    assert not mounts.needs_rewatch(seen, bare)
    assert mounts.needs_rewatch(seen, back)
    # Set up while the drive was away: its next mount is new to the watch.
    assert mounts.needs_rewatch(away, back)
    # Not mounted at all when watched: the drive mounting deeper is new.
    assert mounts.needs_rewatch(bare, mounts.Mount(410, "/mnt/x", "ext4"))


def test_a_drive_back_under_its_old_id_still_counts_as_new():
    seen = mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    away = mounts.after_check(seen, mounts.Mount(146, "/mnt/ssd-data", "autofs"))
    assert away.id == mounts.AWAY
    assert mounts.needs_rewatch(away, seen)
    # Unmounted with no automount: the bare mount point shows the parent.
    gone = mounts.after_check(seen, mounts.Mount(34, "/", "ext4"))
    assert mounts.needs_rewatch(gone, seen)


def _watching(monkeypatch, root: Path, seen: mounts.Mount, *, current=True):
    w = library_watch._Watch("L1", root)
    w.mount = seen
    w.mount_path = "/mnt/ssd-data/out"
    # Alone: other tests' libraries may still be watched.
    monkeypatch.setattr(library_watch, "_watches", {"L1": w})
    restarted, scanned = [], []

    def _start(lib, path, replacing=None):
        if not current:
            return False
        restarted.append(lib)
        return True

    monkeypatch.setattr(library_watch, "_start_watch", _start)
    monkeypatch.setattr(library_watch.scanner, "is_scanning", lambda lib: False)
    monkeypatch.setattr(
        library_watch.scanner,
        "scan_library_async",
        lambda lib, path: scanned.append(lib),
    )
    return restarted, scanned


def _mounted(monkeypatch, *ms: mounts.Mount):
    monkeypatch.setattr(mounts, "read_mounts", lambda: list(ms))


def test_check_rewatches_and_scans_a_remounted_library(monkeypatch, tmp_path):
    root = mounts.Mount(34, "/", "ext4")
    restarted, scanned = _watching(
        monkeypatch, tmp_path, mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    )

    _mounted(monkeypatch, root, mounts.Mount(146, "/mnt/ssd-data", "autofs"))
    library_watch._check_mounts()
    assert restarted == [] and scanned == []

    # Back under the same id it had: still a new mount to the watch.
    _mounted(
        monkeypatch,
        root,
        mounts.Mount(146, "/mnt/ssd-data", "autofs"),
        mounts.Mount(382, "/mnt/ssd-data", "ntfs3"),
    )
    library_watch._check_mounts()
    assert restarted == ["L1"] and scanned == ["L1"]


def test_check_never_scans_a_library_missing_from_the_new_mount(monkeypatch, tmp_path):
    restarted, scanned = _watching(
        monkeypatch, tmp_path / "gone", mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    )
    _mounted(monkeypatch, mounts.Mount(390, "/mnt/ssd-data", "ntfs3"))
    library_watch._check_mounts()
    assert restarted == [] and scanned == []


def test_check_does_not_scan_a_library_stopped_meanwhile(monkeypatch, tmp_path):
    restarted, scanned = _watching(
        monkeypatch,
        tmp_path,
        mounts.Mount(382, "/mnt/ssd-data", "ntfs3"),
        current=False,
    )
    _mounted(monkeypatch, mounts.Mount(390, "/mnt/ssd-data", "ntfs3"))
    library_watch._check_mounts()
    assert scanned == []


def test_check_leaves_a_library_on_an_unchanged_mount(monkeypatch, tmp_path):
    seen = mounts.Mount(382, "/mnt/ssd-data", "ntfs3")
    restarted, scanned = _watching(monkeypatch, tmp_path, seen)
    _mounted(monkeypatch, mounts.Mount(34, "/", "ext4"), seen)
    library_watch._check_mounts()
    assert restarted == [] and scanned == []


def test_start_watch_replacing_a_stopped_watch_does_nothing(monkeypatch, tmp_path):
    stale = library_watch._Watch("L1", tmp_path)
    monkeypatch.setitem(
        library_watch._watches, "L1", library_watch._Watch("L1", tmp_path)
    )
    sent = []
    monkeypatch.setattr(library_watch._child, "send", sent.append)
    assert not library_watch._start_watch("L1", str(tmp_path), replacing=stale)
    assert sent == []
