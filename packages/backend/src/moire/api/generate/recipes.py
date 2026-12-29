"""Character names and recipes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...services.generate import character_guess, recipes, remix
from ...services.tags import categories as tag_categories

router = APIRouter()


# -- Character recipes -----------------------------------------------------------


@router.get("/character-names")
async def character_names():
    """Every character the AI tagger knows by name, in or out of the library:
    for prompt autocomplete and making a character from scratch."""
    return sorted((await tag_categories.load()).names)


class GuessIn(BaseModel):
    prompt: str
    picked: list[str] = []


@router.post("/character-guess")
async def guess_characters(body: GuessIn):
    """Who the prompt is of, besides those picked: ``by`` name or look."""
    return await character_guess.guess(body.prompt, body.picked)


class PromptIn(BaseModel):
    prompt: str


@router.post("/prompt-characters")
async def split_prompt(body: PromptIn):
    """A prompt taken from elsewhere, as the composer holds it: the characters
    it names, and the rest."""
    cast, prompt = await remix.split_characters(remix.strip_networks(body.prompt))
    return {"characters": cast, "prompt": prompt}


@router.get("/recipes/{tag}")
async def get_recipe(tag: str):
    r = await recipes.recipe(tag)
    if r is None:
        raise HTTPException(status_code=404, detail="Character not found")
    return r


@router.put("/recipes/{tag}")
async def put_recipe(tag: str, patch: dict[str, Any]):
    try:
        r = await recipes.update(tag, patch)
    except recipes.RecipeError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if r is None:
        raise HTTPException(status_code=404, detail="Character not found")
    return r
