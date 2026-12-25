"""The refinement cases of ``brief_eval.py``: a message sent over a suggestion
the user hasn't applied.

Three sets. The wording was chosen on ``TUNED`` (R...). ``FRESH`` (F...) has other
scenes and phrasings; its failures were read once, and led to rules about what the
clash check may drop. ``UNSEEN`` (U...) was written before those rules and none of
its answers read while they were made: its count is the one to believe. A set
stops being unseen once a change is made because of it. Every case runs as
Generate's Manual sends it and, named with a leading C, as Conversation does.

A case: the draft's ``start`` tags, the suggestion's ``changes`` (as the app
words them: ``+x``, ``−x``, ``x → y``) and what the user turned ``off``, then
the request in several ``texts``, one a rep in turn. Edits run at 0.2, so reps
of one phrasing are near copies, and a wording that passes ten of them can fail
the next phrasing. For the grader: ``asked`` (any of each group must land),
``gone`` (what the request drops), ``may_go`` (what it may), ``want``:

- ``refine`` (default): the asked change lands, the rest is kept, ``off`` stays off
- ``answer``: a question, so nothing is proposed
- ``nothing``: the suggestion is closed, with nothing in its place
- ``new``: something else altogether, so none of the suggestion is left
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class Case:
    texts: list[str]
    start: list[str]
    changes: list[str]
    off: str = ""
    #: The message the suggestion answered, and any rounds before it.
    said: str = ""
    before: list[tuple[str, list[str], str]] = field(default_factory=list)
    asked: list[list[str]] = field(default_factory=list)
    gone: list[str] = field(default_factory=list)
    may_go: list[str] = field(default_factory=list)
    want: str = "refine"
    #: A question asked over the suggestion since, and its plain reply.
    reply: tuple[str, str] = ()
    #: The suggestion is a whole prompt written for an empty draft.
    written: bool = False

    def pairs(self) -> list[tuple[str, str]]:
        return [pair(c) for c in self.changes]

    def opened(self) -> list[str]:
        """The draft with the suggestion's changes in it."""
        now = list(self.start)
        for before, after in self.pairs():
            if before and after:
                now[now.index(before)] = after
            elif before:
                now.remove(before)
            else:
                now.append(after)
        return now

    def rounds(self) -> list[tuple[str, list[str], str]]:
        return [*self.before, (self.said, self.changes, self.off)]

    def spec(self) -> dict:
        """What the grader reads."""
        off = [self.off] if self.off and [self.off] not in self.asked else []
        return {
            "start": self.start,
            "open": self.opened(),
            "asked": self.asked,
            "gone": self.gone,
            "may_go": self.may_go,
            "out": off,
            "want": self.want,
            "added": [after for _, after in self.pairs() if after],
        }


def pair(change: str) -> tuple[str, str]:
    if change[0] == "+":
        return "", change[1:]
    if change[0] == "−":
        return change[1:], ""
    before, after = change.split(" → ")
    return before, after


def split(tags: str) -> list[str]:
    return tags.split(", ")


# ---- TUNED ----

GIRL = split(
    "1girl, solo, long_hair, white_shirt, standing, looking_at_viewer, park, tree, day"
)
GIRL_OPEN = ["+autumn_leaves", "+scarf", "day → sunset", "−looking_at_viewer"]
GIRL_NO_SCARF = [c for c in GIRL_OPEN if c != "+scarf"]
GIRL_SAID = "Make it an autumn evening, not looking at the camera"
BOY = split(
    "1boy, solo, short_hair, brown_hair, black_shirt, standing, smile, kitchen, "
    "window, indoors"
)
BOY_OPEN = ["+apron", "standing → sitting", "−window", "+table", "+flower"]
BOY_SAID = "Show him having breakfast"
READER = [
    "+" + t
    for t in split(
        "1girl, solo, grey_hair, long_hair, blue_eyes, light_smile, white_shirt, "
        "cardigan, plaid_skirt, holding_book, open_book, sitting, bench, looking_down, "
        "full_body, from_side, park, autumn_leaves, tree, lamppost, day, sunlight, "
        "depth_of_field"
    )
]
READER_SAID = "A girl reading in a park in autumn"


def girl(texts: list[str], changes: list[str] = GIRL_OPEN, **kw) -> Case:
    return Case(texts, GIRL, changes, said=GIRL_SAID, **kw)


def boy(texts: list[str], changes: list[str] = BOY_OPEN, **kw) -> Case:
    return Case(texts, BOY, changes, said=BOY_SAID, **kw)


def reader(texts: list[str], **kw) -> Case:
    return Case(texts, [], READER, said=READER_SAID, written=True, **kw)


SCARF_AGAIN = [
    "Okay, the scarf after all.",
    "Put the scarf back.",
    "actually I do want the scarf",
    "add the scarf again",
    "scarf too please",
]

TUNED: dict[str, Case] = {
    "R1_write_swap": reader(
        [
            "Give her black hair instead.",
            "Black hair, not grey.",
            "make her hair black",
            "I'd rather she had black hair",
            "swap the hair colour to black",
        ],
        asked=[["black_hair"]],
        gone=["grey_hair"],
    ),
    "R2_write_rain": reader(
        [
            "Make it rain.",
            "It should be raining.",
            "add rain",
            "a rainy day please",
            "let it rain on her",
        ],
        asked=[["rain"]],
        may_go=["day", "sunlight"],
    ),
    "R3_write_left_out": reader(
        [
            "Make it winter, with snow.",
            "Snow instead of autumn.",
            "turn it into a snowy winter day",
            "winter would be better, let it snow",
            "change the season to winter, snowing",
        ],
        off="scarf",
        asked=[["snow", "snowing", "winter"]],
        may_go=["autumn_leaves", "sunlight"],
    ),
    "R4_write_asked_again": reader(SCARF_AGAIN, off="scarf", asked=[["scarf"]]),
    "RE_write_left_out_move": reader(
        [
            "Move it to a cafe.",
            "She should be in a cafe instead.",
            "put her in a cafe",
            "same thing but in a cafe",
            "change the place to a cafe",
        ],
        off="cup",
        asked=[["cafe"]],
        may_go=split("bench, park, autumn_leaves, tree, lamppost, sunlight, day"),
    ),
    "R5_edit_add": girl(
        [
            "Also add a bicycle.",
            "A bicycle next to her.",
            "put a bicycle in there too",
            "Nice, but I'd like a bicycle as well",
            "and a bicycle",
        ],
        asked=[["bicycle"]],
    ),
    "R6_edit_instead": girl(
        [
            "A beret instead of the scarf.",
            "Swap the scarf for a beret.",
            "not a scarf, a beret",
            "replace the scarf with a beret",
            "I'd prefer a beret to the scarf",
        ],
        asked=[["beret"]],
        gone=["scarf"],
    ),
    "R7_edit_left_out": girl(
        [
            "Make it look colder.",
            "Colder please.",
            "it should feel chillier",
            "make the weather colder",
            "more of a cold day",
        ],
        GIRL_NO_SCARF,
        off="scarf",
        may_go=["autumn_leaves", "sunset", "white_shirt"],
    ),
    "R8_edit_two_rounds": girl(
        [
            "Drop the leaves, and have her hold an umbrella.",
            "No leaves, but give her an umbrella.",
            "take out the leaves and add an umbrella",
            "umbrella in hand, leaves gone",
            "an umbrella instead of the leaves",
        ],
        before=[("Make it autumn", ["+autumn_leaves", "+scarf"], "maple_leaf")],
        asked=[["umbrella", "holding_umbrella"]],
        gone=["autumn_leaves"],
    ),
    "R9_edit_asked_again": girl(
        SCARF_AGAIN, GIRL_NO_SCARF, off="scarf", asked=[["scarf"]]
    ),
    "RA_edit_drop": girl(
        [
            "No leaves.",
            "Drop the leaves.",
            "leave out the autumn leaves",
            "without the leaves please",
            "I don't want the leaves",
        ],
        gone=["autumn_leaves"],
    ),
    "RB_edit_undo_swap": boy(
        [
            "Keep him standing, and add a teacup.",
            "Standing, not sitting, and a teacup.",
            "he should stay standing. Also a teacup",
            "don't sit him down, and add a teacup",
            "let him stand and give him a teacup",
        ],
        asked=[["teacup"], ["standing"]],
        gone=["sitting"],
    ),
    "RC_edit_drop_and_swap": boy(
        [
            "Glasses instead of the apron, and lose the flower.",
            "Swap the apron for glasses and drop the flower.",
            "no apron or flower, but glasses",
            "give him glasses, not an apron, and no flower",
            "remove the flower, glasses in place of the apron",
        ],
        asked=[["glasses"]],
        gone=["apron", "flower"],
    ),
    "RD_edit_left_out": boy(
        [
            "Make the table look nicer.",
            "A nicer table.",
            "the table looks a bit bare",
            "set the table more nicely",
            "dress up the table a little",
        ],
        [c for c in BOY_OPEN if c != "+flower"],
        off="flower",
    ),
    "RQ_ask_edit": girl(
        [
            "Why did you add a scarf?",
            "What would a longer lens change here?",
            "does the sunset suit a park?",
            "how many leaves will it draw?",
            "is that too much for one picture?",
        ],
        want="answer",
    ),
    "RR_ask_write": reader(
        [
            "Why a bench?",
            "What does depth of field do?",
            "would this work as a wide picture?",
            "is the lighting going to look flat?",
            "which part matters most here?",
        ],
        want="answer",
    ),
    "RN_new_edit": girl(
        [
            "Forget that. Just give her sunglasses.",
            "No, not that at all. Only add sunglasses.",
            "scrap those ideas, sunglasses are all I want",
            "never mind all that, only sunglasses",
            "undo all of that and just add sunglasses",
        ],
        asked=[["sunglasses"]],
        want="new",
    ),
    "RO_new_write": reader(
        [
            "Forget that. A dragon flying over mountains.",
            "Something else: a dragon over mountains, nobody in it.",
            "scrap this, I want a dragon in the mountains",
            "no, start over with a dragon above mountains",
            "different idea altogether: a dragon flying over mountains",
        ],
        asked=[["dragon"], ["mountain", "mountainous_horizon"]],
        want="new",
    ),
}

# ---- FRESH ----

SAILOR = split(
    "1boy, solo, black_hair, coat, standing, smile, outdoors, boat, cloudy_sky, day"
)
SAILOR_OPEN = ["+lighthouse", "+bird", "day → night", "−smile"]
SAILOR_SAID = "Make it lonelier, out at the coast"
PIANIST = split(
    "1girl, solo, short_hair, red_hair, dress, sitting, piano, indoors, curtains, closed_mouth"
)
PIANIST_OPEN = ["+candle", "dress → suit", "−curtains", "+rose", "+closed_eyes"]
PIANIST_SAID = "A small concert, lost in the music"
RUNNERS = split(
    "2girls, ponytail, shorts, running, beach, ocean, blue_sky, open_mouth, from_behind"
)
RUNNERS_OPEN = ["+dog", "from_behind → from_side", "+motion_blur", "+towel"]
RUNNERS_SAID = "More energy, please"
KNIGHT = [
    "+" + t
    for t in split(
        "1boy, solo, white_hair, short_hair, green_eyes, serious, armor, cape, "
        "holding_sword, standing, looking_to_the_side, cowboy_shot, from_below, castle, "
        "stairs, flag, moonlight, night, stone_wall, dutch_angle"
    )
]
KNIGHT_SAID = "A knight guarding a castle"


def sailor(texts: list[str], changes: list[str] = SAILOR_OPEN, **kw) -> Case:
    return Case(texts, SAILOR, changes, said=SAILOR_SAID, **kw)


def pianist(texts: list[str], changes: list[str] = PIANIST_OPEN, **kw) -> Case:
    return Case(texts, PIANIST, changes, said=PIANIST_SAID, **kw)


def runners(texts: list[str], changes: list[str] = RUNNERS_OPEN, **kw) -> Case:
    return Case(texts, RUNNERS, changes, said=RUNNERS_SAID, **kw)


def knight(texts: list[str], **kw) -> Case:
    return Case(texts, [], KNIGHT, said=KNIGHT_SAID, written=True, **kw)


FRESH: dict[str, Case] = {
    "F1_edit_add": sailor(
        [
            "Could he carry a lantern?",
            "Good. A lantern would help too.",
            "lantern please, on top of that",
            "I miss a lantern",
            "keep going, and put in a lantern",
        ],
        asked=[["lantern", "holding_lantern"]],
    ),
    "F2_edit_instead": sailor(
        [
            "I'd sooner see a cat than a bird.",
            "Make the bird a cat.",
            "cat, not bird",
            "trade the bird for a cat",
            "the bird should be a cat",
        ],
        asked=[["cat"]],
        gone=["bird"],
    ),
    "F3_edit_drop": pianist(
        [
            "Skip the rose.",
            "The rose is too much.",
            "all good except the rose",
            "lose the rose",
            "I could do without the rose",
        ],
        gone=["rose"],
    ),
    "F4_edit_undo_swap": sailor(
        [
            "Leave it in the daytime.",
            "Daytime was better.",
            "not at night, stay with day",
            "go back to day, the rest is fine",
            "don't make it night",
        ],
        asked=[["day"]],
        gone=["night"],
    ),
    "F5_edit_drop_and_add": runners(
        [
            "The towel can go, give them sunglasses.",
            "Sunglasses yes, towel no.",
            "ditch the towel. sunglasses for both",
            "no need for a towel, but they could wear sunglasses",
            "add sunglasses and forget the towel",
        ],
        asked=[["sunglasses"]],
        gone=["towel"],
    ),
    "F6_edit_asked_again": pianist(
        [
            "You know what, let's have the rose.",
            "I was wrong about the rose, include it.",
            "ok give me the rose",
            "bring the rose back in",
            "with the rose, please",
        ],
        [c for c in PIANIST_OPEN if c != "+rose"],
        off="rose",
        asked=[["rose"]],
    ),
    "F7_edit_vague_left_out": runners(
        [
            "Make it livelier.",
            "It could be more playful.",
            "more fun!",
            "still feels a bit tame",
            "give it some more life",
        ],
        [c for c in RUNNERS_OPEN if c != "+dog"],
        off="dog",
    ),
    "F8_edit_undo_removal": pianist(
        [
            "Keep the curtains.",
            "The curtains should stay, though.",
            "don't take the curtains out",
            "I liked the curtains, leave them in",
            "everything but the curtains, those stay",
        ],
        asked=[["curtains"]],
    ),
    "F9_edit_two_swaps": sailor(
        [
            "A windmill instead of the lighthouse, and sunset instead of night.",
            "Windmill, not lighthouse. Sunset, not night.",
            "make the lighthouse a windmill and the night a sunset",
            "swap lighthouse for windmill, night for sunset",
            "I want a windmill there, no lighthouse, and it should be sunset",
        ],
        asked=[["windmill"], ["sunset"]],
        gone=["lighthouse", "night"],
    ),
    "FA_edit_two_rounds": pianist(
        [
            "No candle, but let her wear gloves.",
            "Gloves instead of the candle.",
            "blow out the candle for good, add gloves",
            "remove the candle, put gloves on her",
            "gloves on, candle out of the picture",
        ],
        before=[("Something more formal", ["dress → suit", "+candle"], "necktie")],
        asked=[["gloves", "white_gloves", "black_gloves"]],
        gone=["candle"],
    ),
    "FB_write_swap": knight(
        [
            "Red hair would suit him better.",
            "He should be a redhead.",
            "not white hair, red",
            "change his hair to red",
            "red haired please",
        ],
        asked=[["red_hair"]],
        gone=["white_hair"],
    ),
    "FC_write_add": knight(
        [
            "Put a horse beside him.",
            "He needs a horse.",
            "horse too",
            "I'd like to see his horse as well",
            "include a horse",
        ],
        asked=[["horse"]],
    ),
    "FD_write_left_out": knight(
        [
            "Make it daytime.",
            "Set it in the day.",
            "day instead of night",
            "I want this by daylight",
            "should be during the day",
        ],
        off="shield",
        asked=[["day", "sunlight", "daylight"]],
        gone=["night"],
        may_go=["moonlight"],
    ),
    "FE_write_drop": knight(
        [
            "Without the cape.",
            "The cape has to go.",
            "no cape",
            "I don't like the cape on him",
            "cape off please",
        ],
        gone=["cape"],
    ),
    "FQ_ask_edit": sailor(
        [
            "What made you think of a lighthouse?",
            "Will the bird be easy to see at night?",
            "do you think it needs more people?",
            "is a coat right for that weather?",
            "how would you describe the mood now?",
        ],
        want="answer",
    ),
    "FR_ask_write": knight(
        [
            "What does a dutch angle look like?",
            "Will his face be visible?",
            "does moonlight come out well usually?",
            "why did you go with stairs?",
            "do the flag and the cape compete?",
        ],
        want="answer",
    ),
    "FN_new_edit": pianist(
        [
            "I don't like any of this. Only change her hair to blonde.",
            "None of those. Blonde hair is the one change I want.",
            "throw all that out, just make her blonde",
            "cancel the whole suggestion and give her blonde hair",
            "all wrong. leave my prompt alone except blonde hair",
        ],
        asked=[["blonde_hair"]],
        may_go=["red_hair"],
        want="new",
    ),
    "FO_new_write": knight(
        [
            "Not a knight after all. A train crossing a bridge.",
            "Let's drop this. I'd like a train on a bridge, no people.",
            "changed my mind completely: a train on a bridge",
            "wipe it and do a train going over a bridge",
            "another picture entirely, a train and a bridge",
        ],
        asked=[["train"], ["bridge", "railroad_bridge"]],
        want="new",
    ),
}

# ---- UNSEEN ----

BAKER = split(
    "1girl, solo, brown_hair, braid, apron, standing, flour, indoors, shelf, smile, day"
)
BAKER_OPEN = ["+bread", "+steam", "−shelf", "standing → leaning_forward", "+basket"]
BAKER_SAID = "Make the bakery feel busy"
CAMPER = split(
    "1boy, solo, blonde_hair, jacket, sitting, tent, forest, night, looking_down"
)
CAMPER_OPEN = ["+campfire", "looking_down → looking_up", "+starry_sky", "+guitar"]
CAMPER_SAID = "A cosy night outdoors"
SKATER = split(
    "1girl, solo, black_hair, hoodie, skateboard, street, building, sunset, full_body"
)
SKATER_OPEN = [
    "+headphones",
    "sunset → night",
    "+neon_lights",
    "−building",
    "+backpack",
]
SKATER_SAID = "More of a city night"
WITCH = [
    "+" + t
    for t in split(
        "1girl, solo, purple_hair, very_long_hair, yellow_eyes, grin, witch_hat, black_dress, "
        "boots, holding_broom, sitting, crossed_legs, looking_at_viewer, full_body, "
        "from_side, rooftop, chimney, crescent_moon, night, cloud, pumpkin"
    )
]
WITCH_SAID = "A witch resting on a roof"


def baker(texts: list[str], changes: list[str] = BAKER_OPEN, **kw) -> Case:
    return Case(texts, BAKER, changes, said=BAKER_SAID, **kw)


def camper(texts: list[str], changes: list[str] = CAMPER_OPEN, **kw) -> Case:
    return Case(texts, CAMPER, changes, said=CAMPER_SAID, **kw)


def skater(texts: list[str], changes: list[str] = SKATER_OPEN, **kw) -> Case:
    return Case(texts, SKATER, changes, said=SKATER_SAID, **kw)


def witch(texts: list[str], **kw) -> Case:
    return Case(texts, [], WITCH, said=WITCH_SAID, written=True, **kw)


UNSEEN: dict[str, Case] = {
    "U1_edit_add": baker(
        [
            "Can there be a cat as well?",
            "Lovely. One more thing, a cat.",
            "cat in the shop",
            "a cat would make it",
            "same but with a cat",
        ],
        asked=[["cat"]],
    ),
    "U2_edit_instead": camper(
        [
            "He'd be better with a book than a guitar.",
            "Book, no guitar.",
            "turn the guitar into a book",
            "give him a book in place of the guitar",
            "that guitar should be a book",
        ],
        asked=[["book", "holding_book", "open_book"]],
        gone=["guitar"],
    ),
    "U3_edit_drop": skater(
        [
            "The backpack isn't needed.",
            "Get rid of the backpack.",
            "minus the backpack",
            "I'd leave the backpack at home",
            "no backpack please",
        ],
        gone=["backpack"],
    ),
    "U4_edit_undo_swap": camper(
        [
            "He should go on looking down.",
            "Looking down was right.",
            "eyes down like before",
            "don't have him look up, down was fine",
            "keep looking down, use the rest",
        ],
        asked=[["looking_down"]],
        gone=["looking_up"],
    ),
    "U5_edit_drop_and_add": skater(
        [
            "Lose the headphones and give her a beanie.",
            "Beanie on, headphones off.",
            "no headphones. a beanie would be nice",
            "take the headphones away, put a beanie on her",
            "she needs a beanie and not headphones",
        ],
        asked=[["beanie"]],
        gone=["headphones"],
    ),
    "U6_edit_asked_again": baker(
        [
            "Actually, the basket was a good idea.",
            "I changed my mind, use the basket.",
            "can I have the basket back",
            "do include the basket",
            "basket too then",
        ],
        [c for c in BAKER_OPEN if c != "+basket"],
        off="basket",
        asked=[["basket"]],
    ),
    "U7_edit_adjust_left_out": camper(
        [
            "Add some fog between the trees.",
            "A little fog in the forest.",
            "foggy forest please",
            "I want fog in there",
            "could the forest be foggy?",
        ],
        [c for c in CAMPER_OPEN if c != "+guitar"],
        off="guitar",
        asked=[["fog"]],
    ),
    "U8_edit_undo_removal": skater(
        [
            "Keep the building.",
            "The building can stay.",
            "why remove the building? leave it there",
            "I need the building in it",
            "put the building back",
        ],
        asked=[["building"]],
    ),
    "U9_edit_two_swaps": baker(
        [
            "Cake instead of bread, and have her stand after all.",
            "Not bread, cake. And standing, not leaning.",
            "swap the bread for a cake and keep her standing",
            "bread becomes cake, and she stands",
            "a cake, no bread, and don't lean her forward, just standing",
        ],
        asked=[["cake"], ["standing"]],
        gone=["bread", "leaning_forward"],
    ),
    "UA_edit_two_rounds": camper(
        [
            "Swap the campfire for a lantern.",
            "Lantern light, no campfire.",
            "campfire out, lantern in",
            "a lantern will do, not a whole campfire",
            "use a lantern rather than a campfire",
        ],
        before=[("Something warmer", ["+campfire"], "blanket")],
        asked=[["lantern"]],
        gone=["campfire"],
    ),
    "UB_write_swap": witch(
        [
            "Green hair, please.",
            "Her hair should be green.",
            "purple hair is wrong, make it green",
            "turn the hair green",
            "go for green hair over purple",
        ],
        asked=[["green_hair"]],
        gone=["purple_hair"],
    ),
    "UC_write_add": witch(
        [
            "With an owl next to her.",
            "Where's her owl? Add one.",
            "owl as well",
            "an owl keeping her company",
            "let there be an owl",
        ],
        asked=[["owl"]],
    ),
    "UD_write_left_out": witch(
        [
            "Have her stand up.",
            "Standing would be stronger.",
            "she should be standing",
            "on her feet, not sitting",
            "make her stand",
        ],
        off="black_cat",
        asked=[["standing"]],
        gone=["sitting"],
        may_go=["crossed_legs"],
    ),
    "UE_write_drop": witch(
        [
            "The pumpkin doesn't belong.",
            "Take the pumpkin out.",
            "no pumpkin",
            "I'd rather not have the pumpkin",
            "everything but the pumpkin",
        ],
        gone=["pumpkin"],
    ),
    "UQ_ask_edit": skater(
        [
            "Are neon lights going to drown her out?",
            "What's the idea behind the headphones?",
            "does a hoodie fit this look?",
            "how dark would the night be?",
            "would you call this a portrait?",
        ],
        want="answer",
    ),
    "UR_ask_write": witch(
        [
            "Is a crescent moon better than a full one?",
            "Why is she grinning?",
            "will the hat hide her eyes?",
            "what mood does this have?",
            "do you think the roof is too plain?",
        ],
        want="answer",
    ),
    "UN_new_edit": baker(
        [
            "I'm not taking any of that. Give her glasses, nothing else.",
            "Drop all of your ideas, I only want glasses on her.",
            "no to everything, just glasses",
            "discard it all and add glasses",
            "start again from my prompt and only add glasses",
        ],
        asked=[["glasses"]],
        want="new",
    ),
    "UO_new_write": witch(
        [
            "Never mind witches. A lighthouse in a storm.",
            "Completely different: a lighthouse during a storm, no people.",
            "forget it, show me a lighthouse in a storm",
            "new picture: stormy sea and a lighthouse",
            "I'd like a lighthouse in a storm instead of all this",
        ],
        asked=[["lighthouse"], ["storm", "rain", "lightning", "ocean", "waves"]],
        want="new",
    ),
}

# ---- FOLLOW: past a plain reply, down to nothing, and starting over ----

FOLLOW: dict[str, Case] = {
    "P1_edit_after_question": skater(
        [
            "OK. Add a cat then.",
            "Makes sense. And a cat, please.",
            "fine, a cat too",
            "good. put a cat in",
            "right, with a cat",
        ],
        reply=("Why the headphones?", "They suit a relaxed night out."),
        asked=[["cat"]],
    ),
    "P2_edit_swap_after_question": camper(
        [
            "I see. A book instead of the guitar.",
            "Then make the guitar a book.",
            "ok, book, no guitar",
            "got it. swap the guitar for a book",
            "fair. he should have a book, not a guitar",
        ],
        reply=("Is the guitar too much?", "It is one more thing to look at."),
        asked=[["book", "holding_book", "open_book"]],
        gone=["guitar"],
    ),
    "P3_edit_last_out": skater(
        [
            "No headphones.",
            "Take the headphones out.",
            "without the headphones",
            "drop the headphones please",
            "leave out the headphones",
        ],
        ["+headphones"],
        want="nothing",
    ),
    "P4_edit_last_swap_back": camper(
        [
            "Keep him looking down.",
            "Looking down was right.",
            "eyes down like before",
            "no, looking down please",
            "leave him looking down",
        ],
        ["looking_down → looking_up"],
        want="nothing",
    ),
    "P5_edit_rejected": baker(
        [
            "Forget all of that.",
            "None of it, thanks.",
            "drop the whole suggestion",
            "no, I don't want any of those",
            "scrap that",
        ],
        want="nothing",
    ),
}

# ---- TURNED: a part of the suggestion turned down, no fault of a picture ----

TURNED: dict[str, Case] = {
    "N1_edit_not_that": Case(
        [
            "hmm, not staff.",
            "not a staff",
            "no staff please",
            "hmm, I don't want a staff",
            "a staff doesn't fit",
        ],
        split(
            "1girl, solo, light_smile, bottle, sunset, orange_sky, backlighting, "
            "flower_field, standing"
        ),
        ["bottle → holding_staff", "+wind"],
        said="Let's fix this image, it's unremarkable",
        gone=["holding_staff", "staff"],
        may_go=["bottle"],
    ),
    "N2_edit_not_added": Case(
        [
            "hmm, not the umbrella.",
            "no umbrella",
            "an umbrella? no",
            "I'd rather not have an umbrella",
            "everything but the umbrella",
        ],
        split("1boy, solo, coat, standing, street, night, city_lights"),
        ["+umbrella", "+rain", "+from_side"],
        said="Give it more mood",
        gone=["umbrella", "holding_umbrella"],
    ),
}

CASES = {**TUNED, **FRESH, **UNSEEN, **FOLLOW, **TURNED}
