"""Conversations kept for every browser (services/llm/conversations.py,
api/llm_conversations.py): the light list, writes on a known revision,
deletes that stay deleted, and nothing private taken."""

from __future__ import annotations

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import conversations

KEY = "thread-key-0001"
URL = f"/llm/conversations/{KEY}"
SECRET = "a quiet secret"


def turn(order=1, **kw) -> dict:
    return {"order": order, "message": "a garden", "reply": "", **kw}


async def post(client, rev, parts, last=1.0, by="page-a", key=KEY):
    return await client.post(
        f"/llm/conversations/{key}",
        json={"rev": rev, "last": last, "parts": parts, "by": by},
    )


async def test_list_is_light_and_latest_first(client):
    await post(client, 0, {"name": {"name": "Garden"}, "turn:1": turn()}, last=5)
    await post(client, 0, {"turn:1": turn()}, last=9, key="thread-key-0002")
    rows = (await client.get("/llm/conversations")).json()
    assert rows == [
        {"key": "thread-key-0002", "name": "", "last": 9, "rev": 1},
        {"key": KEY, "name": "Garden", "last": 5, "rev": 1},
    ]


async def test_a_write_on_an_old_revision_changes_nothing_and_gets_what_it_missed(
    client,
):
    assert (await post(client, 0, {"turn:1": turn()})).json() == {
        "rev": 1,
        "refused": [],
    }
    # Two pages on revision 1: the second to write is behind.
    assert (await post(client, 1, {"turn:2": turn(2)}, by="page-b")).json()["rev"] == 2
    late = (await post(client, 1, {"turn:1": turn(reply="late")})).json()
    assert late["behind"] and late["rev"] == 2
    assert late["parts"] == [{"id": "turn:2", "data": turn(2), "by": "page-b"}]
    got = (await client.get(URL)).json()
    assert {p["id"]: p["data"] for p in got["parts"]} == {
        "turn:1": turn(),
        "turn:2": turn(2),
    }
    # Merged and written again, both stand.
    assert (await post(client, 2, {"turn:1": turn(reply="late")})).json()["rev"] == 3
    since = (await client.get(f"{URL}?since=2")).json()
    assert [p["id"] for p in since["parts"]] == ["turn:1"]


async def test_a_first_upload_sent_twice_is_kept_once(client):
    parts = {"turn:1": turn(), "name": {"name": "Garden"}}
    await post(client, 0, parts)
    again = (await post(client, 0, parts)).json()
    assert again["behind"] and {p["id"] for p in again["parts"]} == set(parts)
    assert len((await client.get("/llm/conversations")).json()) == 1


async def test_a_deleted_part_is_told_to_a_page_that_had_it(client):
    await post(client, 0, {"turn:1": turn(), "turn:2": turn(2)})
    await post(client, 1, {"turn:2": None})
    since = (await client.get(f"{URL}?since=1")).json()
    assert since["parts"] == [{"id": "turn:2", "data": None, "by": "page-a"}]
    assert [p["id"] for p in (await client.get(URL)).json()["parts"]] == ["turn:1"]


async def test_a_delete_stays_and_takes_the_trials(client):
    await client.put("/llm/memory/settings", json={"trial_history": True})
    await post(client, 0, {"turn:1": turn()})
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.llm_trials).values(
                _id="t1",
                thread_key=KEY,
                batch_id=1,
                baseline_image="a",
                baseline={},
                trial={},
                diff=[],
                created_at=1,
            )
        )
    assert (await client.delete(URL)).json() == {"trials": 1, "outcomes": 0}
    assert (await client.get("/llm/conversations")).json() == []
    assert (await client.get(URL)).status_code == 410
    # A browser that was away: as new, or on the revision it had.
    for rev in (0, 1, 2):
        assert (await post(client, rev, {"turn:1": turn()})).status_code == 410
    with db.sync_conn() as conn:
        for table in (t.conversation_parts, t.llm_trials):
            n = conn.execute(sa.select(sa.func.count()).select_from(table)).scalar()
            assert n == 0


async def test_one_never_uploaded_can_be_deleted_first(client):
    assert (await client.delete(URL)).status_code == 200
    assert (await post(client, 0, {"turn:1": turn()})).status_code == 410


async def test_a_page_still_open_on_a_deleted_one_keeps_no_judgment(client, seed):
    await client.put("/llm/memory/settings", json={"trial_history": True})
    seed("L1:a.png")
    seed("L1:b.png")
    body = {"thread": KEY, "first": "L1:a.png", "second": "L1:b.png"}
    judged = {"id": "event-0001", "preference": "first"}
    before = await client.post("/llm/trials/outcomes", json={**body, **judged})
    assert before.json()["stored"] is True
    await client.delete(URL)
    after = await client.post(
        "/llm/trials/outcomes", json={**body, **judged, "id": "event-0002"}
    )
    assert after.json()["stored"] is False


@pytest.mark.parametrize(
    "part,data",
    [
        ("turn:1", {"private": True, "order": 1, "message": SECRET}),
        ("turn:1", {"private": 1, "order": 1}),
        ("turn:1", turn(batch={"id": 1, "private": True, "recipe": {"p": SECRET}})),
        ("turn:1", turn(batch={"trial": {"private": True, "p": SECRET}})),
        ("turn:1", turn(reopens={"turn": {"private": True, "message": SECRET}})),
        ("turn:1", turn(sending={"message": SECRET})),
        ("turn:1", {"message": SECRET}),
        ("compare:0:ab", {"private": True, "note": SECRET}),
        ("desk", {"draft": {}, "text": SECRET}),
        ("desk", {"draft": {}, "draftMemory": {}}),
        ("text", {"text": SECRET}),
        ("sending", {"message": SECRET}),
        ("undo:0", {"keep": [SECRET]}),
        ("turn:1", SECRET),
        ("name", {"name": [SECRET]}),
    ],
)
async def test_nothing_private_or_malformed_is_taken_or_repeated(client, part, data):
    res = await post(client, 0, {part: data, "turn:9": turn(9)})
    assert res.json() == {"rev": 1, "refused": [part]}
    with db.sync_conn() as conn:
        rows = conn.execute(sa.select(t.conversation_parts)).all()
    assert [r.part for r in rows] == ["turn:9"]
    assert SECRET not in str(rows)


async def test_a_private_turn_leaves_its_place_alone(client):
    res = await post(client, 0, {"turn:1": {"private": True, "order": 4}})
    assert res.json()["refused"] == []
    # And takes the place of what was there before it turned private.
    await post(client, 1, {"turn:2": turn(2, message=SECRET)})
    await post(client, 2, {"turn:2": {"private": True, "order": 2}})
    assert SECRET not in (await client.get(URL)).text


async def test_a_bad_body_is_refused_without_repeating_it(client):
    for body in ({"rev": SECRET, "parts": {}}, [SECRET], {"rev": 0, "parts": SECRET}):
        res = await client.post(URL, json=body)
        assert res.status_code == 422 and SECRET not in res.text
    res = await client.post(URL, content=SECRET)
    assert res.status_code == 422 and SECRET not in res.text


async def test_unknown_ones_and_bad_keys(client):
    assert (await client.get(URL)).status_code == 404
    assert (await post(client, 3, {"turn:1": turn()})).status_code == 404
    assert (await client.get("/llm/conversations/a.b")).status_code == 422


def test_part_ids():
    ok = conversations.acceptable
    assert ok("item:123:456", {"text": "grain"}) and ok("top", {"n": 3})
    assert ok("feel:0:3", {"text": "dusk", "source": "chat", "turn": 3})
    assert ok("verdict:0:3", {"image": "x", "verdict": "works"})
    assert not ok("verdict:0:3", {"image": "x", "verdict": "works", "private": True})
    assert ok("advice:3", {"current": {"key": "hazel_v1"}, "other": None, "tags": []})
    assert not ok("advice:3", {"private": True})
    assert ok("run:0f3c", {"after": 3, "at": 9}) and ok("run:0f3c", {"at": 9})
    assert ok("run:0f3c", {"after": 3, "at": 9, "dismissed": True})
    # The run itself is the server's: none of it is taken from a page.
    assert not ok("run:0f3c", {"at": 9, "goal": "dusk"})
    # A kind no longer written is only taken back.
    assert ok("once:0", None) and not ok("once:0", {"text": "dusk"})
    for bad in ("turn:", "turn:a b", "turn:1:2:3", "nope:1", "TURN:1", ""):
        assert not ok(bad, turn()), bad
