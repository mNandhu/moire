"""The gallery search query parser (services/images/query.py), held to the
cases the frontend parser shares."""

import json
from pathlib import Path

import pytest

from moire.services.images import query as q

CASES = json.loads(
    (Path(__file__).parent / "fixtures/mirrored/query_cases.json").read_text(
        encoding="utf-8"
    )
)["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["q"] or "<empty>" for c in CASES])
def test_mirrored_case(case):
    if "error" in case:
        with pytest.raises(q.QueryError) as exc:
            q.parse(case["q"])
        assert exc.value.code == case["error"]
        return
    node = q.parse(case["q"])
    assert q.to_json(node) == case["ast"]
    if "canonical" in case:
        assert q.serialize(node) == case["canonical"]
    # Whatever it parsed to, the serializer writes it back losslessly.
    assert q.parse(q.serialize(node)) == node


ODD_TAGS = [
    ":d",
    ";)",
    ":)",
    ">_<",
    "^_^",
    "-_-",
    "(9)",
    "o_o",
    "\\m/",
    "+_+",
    "(o)_(o)",
    "star*",
    "or",
    "AND",
    "not",
    "lora:x",
    'say "hi"',
    "a\\b",
    "x)",
    "(x",
    ")",
    "furina_(genshin_impact)",
    "2b_(nier:automata)",
    "#",
    "@_@",
    "?",
    "!",
]


@pytest.mark.parametrize("kind", ["tag", "ai", "manual", "prompt", "character", "file"])
@pytest.mark.parametrize("value", ODD_TAGS)
def test_term_text_reads_back_as_the_same_term(kind, value):
    term = q.Term(kind, value)
    toks = q.tokenize(q.term_text(term))
    assert [t.term for t in toks] == [term]


def test_error_marks_the_spot():
    with pytest.raises(q.QueryError) as exc:
        q.parse("a (b c")
    assert (exc.value.start, exc.value.end) == (2, 3)


def test_term_limit():
    with pytest.raises(q.QueryError) as exc:
        q.parse(" ".join(f"t{i}" for i in range(q.MAX_TERMS + 1)))
    assert exc.value.code == "too_many_terms"
