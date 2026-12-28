"""Integration tests for the batch-collapsed grouped view, AI coverage counts,
and the models filter list."""

import time

import pytest


async def test_groups_collapse_to_newest_representative(client, seed):
    # Three members of one batch + one standalone image.
    seed("L1:g1", gen={"group_id": "G", "workflow_sig": "s"})
    seed("L1:g2", gen={"group_id": "G", "workflow_sig": "s"})
    seed("L1:g3", gen={"group_id": "G", "workflow_sig": "s"})
    seed("L1:solo", gen={"workflow_sig": "s"})

    resp = await client.get("/images/groups")
    assert resp.status_code == 200, resp.text
    rows = resp.json()
    by_id = {r["_id"]: r for r in rows}

    # The batch folds into one entry: newest member (_id desc) is the rep, count 3.
    assert "L1:g3" in by_id
    assert by_id["L1:g3"]["group_count"] == 3
    # The standalone image stands alone with count 1.
    assert by_id["L1:solo"]["group_count"] == 1
    # Two visible entries total (the batch + the solo), not four.
    assert len(rows) == 2


async def test_groups_order_by_newest_member_time(client, seed):
    # The batch's newest member is by time, not id; batches sort by it too.
    seed("L1:z_old", mtime=100, gen={"group_id": "G", "workflow_sig": "s"})
    seed("L1:a_new", mtime=300, gen={"group_id": "G", "workflow_sig": "s"})
    seed("L2:solo", library_id="L2", mtime=200, gen={"workflow_sig": "s"})
    rows = (await client.get("/images/groups")).json()
    assert [(r["_id"], r["group_count"]) for r in rows] == [
        ("L1:a_new", 2),
        ("L2:solo", 1),
    ]


async def test_groups_project_the_same_columns_as_the_flat_feed(client, seed):
    """The grid draws the same triage state in both gallery views.

    `list_groups` built its result dicts from a hand-written key list, so a
    column added to FEED_COLUMNS reached `/images` and silently skipped
    `/images/groups`: the grouped view rendered tiles with no rating dot, no
    quarantine badge and no untagged marker.
    """
    seed("L1:g1", gen={"group_id": "G", "workflow_sig": "s"})
    seed(
        "L1:g2",
        gen={"group_id": "G", "workflow_sig": "s"},
        tags=("1girl",),
        score=4,
        rating="explicit",
    )

    flat = (await client.get("/images")).json()
    grouped = (await client.get("/images/groups")).json()
    assert flat and grouped

    # Every key the flat feed offers is present on the grouped representative.
    assert set(flat[0]) - {"thumb_url"} <= set(grouped[0])

    # And the values actually arrive, rather than arriving as None.
    rep = next(r for r in grouped if r["_id"] == "L1:g2")
    assert rep["score"] == 4
    assert rep["rating"] == "explicit"
    assert rep["has_ai_tags"] is True
    assert rep["quarantined"] is False


async def test_groups_span_page_order_desc(client, seed):
    seed("L1:a", gen={"group_id": "GA", "workflow_sig": "s"})
    seed("L1:b", gen={"group_id": "GB", "workflow_sig": "s"})
    resp = await client.get("/images/groups")
    ids = [r["_id"] for r in resp.json()]
    assert ids == ["L1:b", "L1:a"]  # rep _id desc


async def test_groups_honor_group_id_filter(client, seed):
    seed("L1:a1", gen={"group_id": "GA", "workflow_sig": "s"})
    seed("L1:a2", gen={"group_id": "GA", "workflow_sig": "s"})
    seed("L1:b1", gen={"group_id": "GB", "workflow_sig": "s"})
    rows = (await client.get("/images/groups", params={"group_id": "GA"})).json()
    assert [(r["_id"], r["group_count"]) for r in rows] == [("L1:a2", 2)]


async def test_ai_coverage_per_library_counts(client, seed):
    seed("L1:a", tags=("1girl",), library_id="L1")  # ai-tagged
    seed("L1:b", tags=("manual:fav",), library_id="L1")  # not ai-tagged
    seed("L1:c", library_id="L1")  # no tags at all
    seed("L2:a", tags=("1girl",), library_id="L2")
    seed("L2:q", tags=("1girl",), library_id="L2", quarantined=True)  # excluded

    resp = await client.get("/ai/coverage")
    data = resp.json()
    assert data["total"] == 4  # quarantined excluded
    assert data["ai_tagged"] == 2
    assert data["untagged"] == 2
    assert data["no_tags"] == 1
    per = {r["library_id"]: r for r in data["per_library"]}
    assert per["L1"] == {"library_id": "L1", "total": 3, "ai_tagged": 1}
    assert per["L2"] == {"library_id": "L2", "total": 1, "ai_tagged": 1}


async def test_models_list_counts_and_sorted(client, seed):
    seed("L1:a", gen={"model": "sdxl", "workflow_sig": "s"})
    seed("L1:b", gen={"model": "sdxl", "workflow_sig": "s"})
    seed("L1:c", gen={"model": "pony", "workflow_sig": "s"})
    seed("L1:d", gen=None)  # no model -> excluded

    resp = await client.get("/images/models")
    rows = resp.json()
    assert rows[0] == {"model": "sdxl", "count": 2}  # most frequent first
    assert {"model": "pony", "count": 1} in rows
    assert all(r["model"] is not None for r in rows)


async def test_tag_untagged_skips_quarantined_like_coverage(client, seed, monkeypatch):
    from moire.services.ai.jobs import get_ai_job_manager

    seed("L1:a", tags=("1girl",))  # ai-tagged: skipped
    seed("L1:b")  # untagged: queued
    seed("L1:q", quarantined=True)  # untagged but quarantined: skipped

    queued: list[list[str]] = []

    async def fake_enqueue(self, *, ids, force=False, scope=None, **_):
        queued.append(ids)
        return None

    monkeypatch.setattr(type(get_ai_job_manager()), "enqueue", fake_enqueue)
    await get_ai_job_manager().enqueue_untagged(limit=10)

    assert queued == [["L1:b"]]
    cov = (await client.get("/ai/coverage")).json()
    assert cov["untagged"] == len(queued[0])


async def test_stats_counts_images_per_local_day_and_quarantine(client, seed):

    now = time.time()
    # Two on one day, one a day later, one far outside the window; a
    # quarantined one isn't counted (the gallery a day opens won't show it).
    day0 = (now // 86400 - 3) * 86400 + 3600  # 01:00 UTC, three days ago
    seed("L1:a", mtime=day0)
    seed("L1:a2", mtime=day0 + 30)
    seed("L1:b", mtime=day0 + 60, quarantined=True)
    seed("L2:c", library_id="L2", mtime=day0 + 86400)
    seed("L1:old", mtime=now - 400 * 86400)
    seed("L1:none")

    body = (await client.get("/images/stats", params={"days": 30})).json()
    assert [r["count"] for r in body["activity"]] == [2, 1]
    assert body["quarantined"] == 1

    # Two hours west of UTC, 01:00 UTC is still the previous local day.
    west = (
        await client.get("/images/stats", params={"days": 30, "tz": "Etc/GMT+2"})
    ).json()
    utc_days = [r["day"] for r in body["activity"]]
    assert [r["day"] for r in west["activity"]] != utc_days
    assert [r["count"] for r in west["activity"]] == [2, 1]


async def test_stats_days_follow_dst_and_half_hour_zones(client, seed):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    berlin = ZoneInfo("Europe/Berlin")
    # 23:30 local in winter (UTC+1) and in summer (UTC+2): both stay on their
    # own local date, whatever offset applies when the page is viewed.
    winter = datetime(2026, 1, 15, 23, 30, tzinfo=berlin).timestamp()
    summer = datetime(2026, 7, 15, 23, 30, tzinfo=berlin).timestamp()
    seed("L1:w", mtime=winter)
    seed("L1:s", mtime=summer)
    body = (
        await client.get("/images/stats", params={"days": 3660, "tz": "Europe/Berlin"})
    ).json()
    assert [r["day"] for r in body["activity"]] == ["2026-01-15", "2026-07-15"]

    # India is UTC+5:30: 18:40 UTC is already 00:10 the next day there.
    seed("L1:i", mtime=datetime(2026, 3, 1, 18, 40, tzinfo=ZoneInfo("UTC")).timestamp())
    body = (
        await client.get("/images/stats", params={"days": 3660, "tz": "Asia/Kolkata"})
    ).json()
    assert "2026-03-02" in [r["day"] for r in body["activity"]]


async def test_stats_rejects_unknown_zone(client):
    resp = await client.get("/images/stats", params={"tz": "Mars/Olympus"})
    assert resp.status_code == 422


async def test_stats_zone_aliases_and_offset_fallback(client, seed):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    # Chrome reports India as the legacy alias; tzdata knows it.
    seed("L1:i", mtime=datetime(2026, 3, 1, 18, 40, tzinfo=ZoneInfo("UTC")).timestamp())
    alias = await client.get(
        "/images/stats", params={"days": 3660, "tz": "Asia/Calcutta"}
    )
    assert alias.status_code == 200
    assert [r["day"] for r in alias.json()["activity"]] == ["2026-03-02"]
    # An unknown zone with the viewer's offset degrades instead of failing.
    fallback = await client.get(
        "/images/stats", params={"days": 3660, "tz": "Mars/Olympus", "tz_offset": 330}
    )
    assert [r["day"] for r in fallback.json()["activity"]] == ["2026-03-02"]


async def test_tag_untagged_queues_every_image_newest_first(client, seed, monkeypatch):
    from moire.services.ai.jobs import get_ai_job_manager

    for i in range(250):
        seed(f"L1:{i:03d}", mtime=1000.0 + i)

    queued: list[list[str]] = []

    async def fake_enqueue(self, *, ids, force=False, scope=None, **_):
        queued.append(ids)
        return None

    monkeypatch.setattr(type(get_ai_job_manager()), "enqueue", fake_enqueue)
    # No limit: the whole backlog, not a first 200.
    await client.post("/ai/tag-untagged", json={})
    assert len(queued[0]) == 250
    assert queued[0][:2] == ["L1:249", "L1:248"]
    # A limit still takes the newest files.
    await client.post("/ai/tag-untagged", json={"limit": 3})
    assert queued[1] == ["L1:249", "L1:248", "L1:247"]


async def test_auto_tag_only_runs_when_on_and_skips_what_it_gave_up_on(
    client, seed, monkeypatch
):
    from moire.services.ai import jobs as ai_jobs
    from moire.services.library import scanner

    mgr = ai_jobs.AIJobManager()
    seed("L1:a", mtime=1.0)
    seed("L1:b", mtime=2.0)
    seed("L1:c", mtime=3.0)
    seed("L1:done", tags=("1girl",))

    queued: list[tuple[list[str], str | None]] = []

    async def fake_enqueue(*, ids, force=False, scope=None, **_):
        queued.append((ids, scope))
        return None

    monkeypatch.setattr(mgr, "enqueue", fake_enqueue)
    assert await mgr.auto_tag() is None and queued == []  # off by default

    await client.post("/ai/settings", json={"auto_tag": True})
    monkeypatch.setattr(scanner, "any_scanning", lambda: True)
    await mgr.auto_tag()
    assert queued == []  # waits for the scan to end

    monkeypatch.setattr(scanner, "any_scanning", lambda: False)
    mgr._in_flight["L1:c"] += 1  # another job holds it
    mgr._skip_new.add("L1:a")  # given up on earlier
    await mgr._flush_skip()
    await mgr.auto_tag()
    assert queued == [(["L1:b"], "auto")]


async def test_auto_tag_remembers_what_it_gave_up_on_until_the_file_changes(
    client, seed, monkeypatch
):
    from moire.database import db
    from moire.database import schema as t
    from moire.services.ai import jobs as ai_jobs
    from moire.services.library import scanner

    seed("L1:a", mtime=1.0)
    seed("L1:b", mtime=2.0)
    await client.post("/ai/settings", json={"auto_tag": True})
    monkeypatch.setattr(scanner, "any_scanning", lambda: False)
    first = ai_jobs.AIJobManager()
    first._skip_new.update({"L1:a", "L1:b"})
    await first._flush_skip()

    # A restart: a new manager reads the list back.
    mgr = ai_jobs.AIJobManager()
    queued: list[list[str]] = []

    async def fake_enqueue(*, ids, **_):
        queued.append(ids)

    monkeypatch.setattr(mgr, "enqueue", fake_enqueue)
    await mgr.auto_tag()
    assert queued == []

    # The file changed (written again): it gets another go.
    with db.sync_tx() as conn:
        conn.execute(
            t.images.update().where(t.images.c._id == "L1:b").values(mtime=5.0)
        )
    await mgr.auto_tag()
    assert queued == [["L1:b"]]
    assert set(mgr._auto_skip) == {"L1:a"}


async def test_auto_tag_tries_a_failed_image_again_before_giving_up(
    client, seed, monkeypatch
):
    from moire.services.ai import jobs as ai_jobs
    from moire.services.library import scanner

    seed("L1:a", mtime=1.0)
    await client.post("/ai/settings", json={"auto_tag": True})
    monkeypatch.setattr(scanner, "any_scanning", lambda: False)
    mgr = ai_jobs.AIJobManager()
    queued: list[list[str]] = []

    async def fake_enqueue(*, ids, **_):
        queued.append(ids)

    monkeypatch.setattr(mgr, "enqueue", fake_enqueue)
    for tries in range(1, len(ai_jobs._RETRY_WAITS_S) + 1):
        mgr._note_failure("L1:a")
        await mgr.auto_tag()
        assert len(queued) == tries - 1  # not straight away
        count, due = mgr._retry["L1:a"]
        assert count == tries
        mgr._retry["L1:a"] = (count, due - ai_jobs._RETRY_WAITS_S[tries - 1])
        await mgr.auto_tag()
        assert queued == [["L1:a"]] * tries

    mgr._note_failure("L1:a")
    await mgr._flush_skip()
    await mgr.auto_tag()
    assert set(mgr._auto_skip) == {"L1:a"} and not mgr._retry
    assert len(queued) == len(ai_jobs._RETRY_WAITS_S)


async def test_cancelling_a_backlog_run_turns_auto_tag_off(client, seed):
    from moire.services.ai import jobs as ai_jobs

    await client.post("/ai/settings", json={"auto_tag": True})
    mgr = ai_jobs.AIJobManager()  # no worker: the job stays queued
    auto = await mgr.enqueue(ids=["L1:a", "L1:b"], scope="auto", backlog=True)
    # "Tag them" took it over: still the backlog run auto-tag would requeue.
    await mgr.enqueue(ids=["L1:a"], scope="unknown")
    assert auto.scope == "unknown"
    await mgr.cancel(auto.id)
    assert (await client.get("/ai/settings")).json()["auto_tag"] is False


async def test_cancelling_a_selection_leaves_auto_tag_on(client):
    from moire.services.ai import jobs as ai_jobs

    await client.post("/ai/settings", json={"auto_tag": True})
    mgr = ai_jobs.AIJobManager()
    picked = await mgr.enqueue(ids=["L1:a"], urgent=True)
    await mgr.cancel(picked.id)
    assert (await client.get("/ai/settings")).json()["auto_tag"] is True


async def test_status_carries_a_time_estimate(client):
    body = (await client.get("/ai/status")).json()
    est = body["estimate"]
    assert est["device"] in ("cpu", "gpu")
    assert est["seconds_per_image"] is None  # nothing measured yet


async def test_a_long_run_stores_its_rate_for_the_estimate(client):
    from moire.services.ai import estimate as ai_estimate

    model = "org/tagger"
    await ai_estimate.record("cpu", model, 2.0, images=5)  # too short to count
    await ai_estimate.record("gpu", model, 8.0, images=5)
    est = await ai_estimate.estimate(model)
    assert est["seconds_per_image"] is None

    await ai_estimate.record(est["device"], model, 4.0, images=ai_estimate.MIN_IMAGES)
    est = await ai_estimate.estimate(model)
    assert est["seconds_per_image"] == 0.25
    # Another model is its own speed: not measured yet.
    assert (await ai_estimate.estimate("org/heavier-tagger"))[
        "seconds_per_image"
    ] is None


async def test_a_rate_kept_by_device_alone_is_dropped(client):
    """From before rates were kept per model: of no known model."""
    from moire.services import app_settings
    from moire.services.ai import estimate as ai_estimate

    model = "org/tagger"
    device = ai_estimate.current_device()
    await app_settings.write(ai_estimate.ROW, {device: {"rate": 5.0, "images": 100}})
    ai_estimate._rates = None
    assert (await ai_estimate.estimate(model))["seconds_per_image"] is None

    await ai_estimate.record(device, model, 10.0, images=ai_estimate.MIN_IMAGES)
    assert set(await app_settings.read(ai_estimate.ROW)) == {f"{device}|{model}"}


def test_a_short_run_barely_moves_a_long_runs_rate():
    from moire.services.ai import estimate as ai_estimate

    long = ai_estimate.blend(None, 6.0, 5000)
    assert long["rate"] == 6.0 and long["images"] == 5000
    after = ai_estimate.blend(long, 2.0, 20)  # a short, cold run
    assert 5.5 < after["rate"] < 6.0
    # Weighed at most MAX_WEIGHT: a later long run still moves it.
    moved = ai_estimate.blend(long, 3.0, ai_estimate.MAX_WEIGHT)
    assert abs(moved["rate"] - 4.0) < 1e-9


@pytest.mark.parametrize("max_level", [None, 1])
def test_coverage_reads_its_narrow_index(monkeypatch, max_level):
    import sqlalchemy as sa

    from moire.database import schema as t
    from moire.services.ai import coverage
    from moire.services.tags import sensitivity_filter

    monkeypatch.setattr(sensitivity_filter, "_max", max_level)
    engine = sa.create_engine("sqlite://")
    t.metadata.create_all(engine)
    sql = str(
        coverage.coverage_stmt().compile(engine, compile_kwargs={"literal_binds": True})
    )
    with engine.connect() as conn:
        plan = " ".join(
            r[-1] for r in conn.exec_driver_sql("EXPLAIN QUERY PLAN " + sql)
        )
    assert "COVERING INDEX ix_images_coverage_level" in plan, plan
