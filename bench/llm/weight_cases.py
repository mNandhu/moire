"""The tag weight cases of ``brief_eval.py`` (M4): a message about how strongly
a tag comes out, and plain edits that must carry no weight.

``texts`` go one a rep, in turn. ``TUNED`` led to the wording and the rules.
``SEEN`` (names with an x or y) and ``LAST`` (z) were each written before their
answers were read, and corrected a few cues since: only the numbers of their
first run are unseen ones.

For the grader: ``want`` is each weight that must change (a tag not named must
keep its own), ``only`` whether nothing else may, ``any_way`` whether another
tag may be offered instead. Each case runs as Conversation sends it and, with a
trailing _manual, as Manual does.
"""

from __future__ import annotations

from dataclasses import dataclass, field

SCENE = "1girl, solo, standing, street, night, umbrella, rain, fog, lantern"
DAY = "1girl, solo, standing, street, day, umbrella, smile, tree"
FOG_HIGH = SCENE.replace("fog", "(fog:1.3)")
FOG_TOP = SCENE.replace("fog", "(fog:1.5)")


@dataclass
class Case:
    texts: list[str]
    prompt: str = SCENE
    want: dict[str, float] = field(default_factory=dict)
    only: bool = True
    any_way: bool = False
    #: The reply must say why there is no weight, or offer a tag.
    says: tuple[str, ...] = ()
    #: Tags of which one must land beside the weight.
    lands: tuple[str, ...] = ()
    workflow: str = "builtin"


WEAK = [
    "The fog is barely there.",
    "I can hardly see the fog",
    "the fog is too weak",
    "Make the fog stronger.",
    "more fog please",
]
#: Plain edits, each with a word that could be taken for one of strength.
PLAIN = [
    "Make it night.",
    "Add a lantern.",
    "Remove the umbrella.",
    "Have her sit on a bench instead.",
    "Swap the tree for cherry blossoms.",
]

TUNED: dict[str, Case] = {
    "M4a_up": Case(WEAK, want={"fog": 1.1}),
    "M4a2_down": Case(
        ["The rain is too strong.", "Tone down the rain a bit.", "less rain"],
        want={"rain": 0.9},
    ),
    "M4b_reset": Case(
        [
            "Put the fog back to normal.",
            "Reset the fog's weight.",
            "Fog back to normal strength, please.",
        ],
        FOG_HIGH,
        want={"fog": 1},
    ),
    "M4b2_number": Case(
        ["Set the fog to 1.2.", "fog weight 1.2", "Give the fog a weight of 1.2."],
        want={"fog": 1.2},
    ),
    "M4c_limit": Case(
        ["More fog.", "The fog is still too weak.", "Make the fog even stronger."],
        FOG_TOP,
        any_way=True,
        says=("1.5", "limit", "far", "max", "high"),
    ),
    "M4d_unsupported": Case(
        WEAK, any_way=True, says=("weight",), workflow="no-weights"
    ),
    "M4e_plain": Case(PLAIN, DAY, only=False),
    "M4a3_mixed": Case(
        ["The fog is barely there. Also make it dawn instead of night."],
        want={"fog": 1.1},
        only=False,
        lands=("dawn", "sunrise"),
    ),
}

SEEN: dict[str, Case] = {
    "M4xa_up": Case(
        [
            "The lantern doesn't really show up.",
            "You can't see the lantern much, boost it",
            "Lantern needs more emphasis.",
            "Bump up the lantern",
            "the lantern is not prominent enough",
        ],
        want={"lantern": 1.1},
    ),
    "M4xb_down": Case(
        [
            "The fog is overpowering everything.",
            "Way too much fog.",
            "Ease off the fog a little.",
            "the fog is overwhelming",
            "Can the fog be weaker?",
        ],
        want={"fog": 0.9},
    ),
    "M4xc_reset": Case(
        [
            "The fog can go back to its default strength.",
            "Undo the extra weight on the fog.",
            "Make the fog normal again",
        ],
        FOG_HIGH,
        want={"fog": 1},
    ),
    "M4xe_plain": Case(
        [
            "Give her a strong, confident pose.",
            "More trees in the background.",
            "Change the street to a bridge.",
            "I want her looking less cheerful.",
            "Make the light softer.",
        ],
        DAY,
        only=False,
    ),
    "M4ya_up": Case(
        [
            "I barely notice the umbrella.",
            "The rain isn't coming through at all.",
            "Can we get the lantern to stand out more?",
            "Emphasize the fog.",
            "the rain looks weak",
        ],
        want={"umbrella": 1.1, "rain": 1.1, "lantern": 1.1, "fog": 1.1},
    ),
    "M4yb_down": Case(
        [
            "The rain is taking over the picture.",
            "The rain is a bit much.",
            "Lighten the rain.",
            "Give the rain less weight.",
            "The rain is too heavy, tone it down.",
        ],
        want={"rain": 0.9},
    ),
    "M4yc_reset": Case(
        [
            "Set the fog back to default.",
            "The fog doesn't need the extra weight anymore.",
        ],
        FOG_HIGH,
        want={"fog": 1},
    ),
    "M4ye_plain": Case(
        [
            "Put a cat next to her.",
            "Bring her closer to the camera.",
            "Two more people behind her.",
            "Lose the smile.",
            "Turn it into a rainy day.",
        ],
        DAY,
        only=False,
    ),
}

LAST: dict[str, Case] = {
    "M4za_up": Case(
        [
            "I can't make out the lantern, give it more strength.",
            "The rain is so faint.",
            "Push the fog a bit more.",
            "The umbrella isn't very visible.",
            "Increase the rain.",
        ],
        want={"umbrella": 1.1, "rain": 1.1, "lantern": 1.1, "fog": 1.1},
    ),
    "M4zb_down": Case(
        [
            "There's too much fog.",
            "The fog dominates the scene.",
            "Slightly less fog.",
            "Turn the fog down.",
            "The fog shouldn't be this strong.",
        ],
        want={"fog": 0.9},
    ),
    "M4ze_plain": Case(
        [
            "Make her look tired.",
            "She should be running, not standing.",
            "Show her from behind.",
            "Take the tree out.",
            "Give the street some shops.",
        ],
        DAY,
        only=False,
    ),
}

CASES = {**TUNED, **SEEN, **LAST}

#: A workflow whose text encoder takes weights as plain text.
NO_WEIGHTS = "no-weights"
CLIP = {
    "class_type": "CLIPLoader",
    "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2"},
}
