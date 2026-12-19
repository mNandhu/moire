from unittest.mock import Mock

from moire.services.llm.writer import validated_changes


def test_edit_only_accepts_unambiguous_grounded_changes():
    vocab = Mock()
    vocab.boilerplate.return_value = False
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {"before": "forest", "after": "invented"},
        {"before": "forest"},
        {"before": "missing", "after": "rain"},
        {"before": "hat", "after": ""},
        {"before": "daytime", "after": "night"},
        {"before": "daytime", "after": "sunset"},
        {"before": "", "after": "night"},
        {"before": "", "after": "wind"},
        {"before": "smile", "after": ""},
    ]
    assert validated_changes(
        changes, ["forest", "hat", "hat", "daytime", "smile"], vocab
    ) == [
        changes[4],
        changes[7],
        changes[8],
    ]


def test_swap_resolves_library_name_without_reordering_other_slots():
    from moire.services.llm.writer import resolve_swaps

    rows = [{"tag": "hestia_(danmachi)", "aliases": []}]
    original = ["other", "nahida_(genshin_impact)"]
    assert resolve_swaps(original, [{"slot": 2, "name": "Hestia"}], rows) == [
        "other",
        "hestia_(danmachi)",
    ]
    assert original[1] == "nahida_(genshin_impact)"
