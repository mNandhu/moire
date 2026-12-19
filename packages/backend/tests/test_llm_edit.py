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


def test_bundled_additions_keep_source_and_filter_each_tag():
    vocab = Mock()
    vocab.boilerplate.side_effect = lambda tag: tag == "masterpiece"
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {
            "before": "soft_lighting",
            "after": "soft_lighting, smile, cinematic_lighting",
        },
        {"before": "forest", "after": "wind, forest, smile, invented, masterpiece"},
        {"before": "", "after": "rain, wind, ,"},
    ]
    assert validated_changes(changes, ["soft_lighting", "forest"], vocab) == [
        {"before": "", "after": tag}
        for tag in ["smile", "cinematic_lighting", "wind", "rain"]
    ]


def test_bundle_only_replaces_with_a_valid_first_tag():
    vocab = Mock()
    vocab.boilerplate.return_value = False
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {"before": "daytime", "after": "night, stars"},
        {"before": "forest", "after": "invented, moon"},
    ]
    assert validated_changes(changes, ["daytime", "forest"], vocab) == [
        {"before": "daytime", "after": "night"},
        {"before": "", "after": "stars"},
        {"before": "", "after": "moon"},
    ]


def test_recommendations_use_distinct_library_ids_and_preserve_other_slots(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    from moire.services.llm import recommend

    rows = [{"tag": "first"}, {"tag": "second"}, {"tag": "third"}]
    monkeypatch.setattr(recommend, "candidates", AsyncMock(return_value=rows))
    monkeypatch.setattr(
        recommend.client,
        "chat_json",
        AsyncMock(
            return_value={
                "picks": [
                    {"id": i, "reason": "Matches the pose"} for i in [2, 2, 99, 1, 3]
                ]
            }
        ),
    )
    original = ["keep", "replace"]
    results = asyncio.run(recommend.recommend(Mock(), "scene", [], original, 2, 3, []))
    assert [r["characters"] for r in results] == [
        ["keep", "second"],
        ["keep", "first"],
        ["keep", "third"],
    ]
    assert all(r["reason"] and not r["changes"] for r in results)
    assert original == ["keep", "replace"]
    single = asyncio.run(recommend.recommend(Mock(), "scene", [], [], 1, 1, []))
    assert len(single) == 1 and single[0]["characters"] == ["second"]
