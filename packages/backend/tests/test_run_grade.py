from pathlib import Path
import runpy

import pytest


@pytest.mark.parametrize("count", [0, 1, 2, 3])
def test_no_vision_requires_both_candidates_and_their_waits(count):
    path = Path(__file__).resolve().parents[3] / "bench" / "llm" / "run_grade.py"
    grade = runpy.run_path(str(path))["grade"]
    rec = {
        "run": {
            "state": "ended",
            "reason": "budget",
            "steps": [{"n": n, "image_id": f"test:{n}.png"} for n in range(count + 1)],
        },
        "waits": ["no_vision"] * count,
        "images_sent": 0,
    }
    assert all(grade("M5i_no_vision", rec).values()) == (count == 2)
