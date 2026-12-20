from moire.services.llm import feedback


def test_text_the_prompt_did_not_ask_for_is_unwanted():
    base = {"missed": [], "unwanted": [], "fixes": [], "summary": ""}
    out = feedback.text_marks(
        base, ["1girl", "signature", "text"], "1girl, text", "lowres"
    )
    assert out["unwanted"] == [
        {"what": "signature", "note": "Text drawn into the image, not asked for"}
    ]
    assert out["fixes"] == [
        {
            "op": "add",
            "tag": "signature",
            "where": "negative",
            "why": "Keeps the signature out",
        }
    ]
    # Said already, or already in the negative: not twice.
    said = {**base, "unwanted": [{"what": "Artist signature top left", "note": ""}]}
    out = feedback.text_marks(said, ["signature"], "", "signature")
    assert len(out["unwanted"]) == 1 and out["fixes"] == []
