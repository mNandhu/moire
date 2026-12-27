"""Samplers by the names A1111 and CivitAI write, as ComfyUI spells them."""

from __future__ import annotations

import re

_SAMPLERS = {
    "euler a": "euler_ancestral",
    "euler ancestral": "euler_ancestral",
    "dpm2": "dpm_2",
    "dpm2 a": "dpm_2_ancestral",
    "dpm fast": "dpm_fast",
    "dpm adaptive": "dpm_adaptive",
    "dpm++ 2s a": "dpmpp_2s_ancestral",
    "dpm++ 2m": "dpmpp_2m",
    "dpm++ sde": "dpmpp_sde",
    "dpm++ 2m sde": "dpmpp_2m_sde",
    "dpm++ 2m sde heun": "dpmpp_2m_sde_heun",
    "dpm++ 3m sde": "dpmpp_3m_sde",
    "ddim cfg++": "ddim",
    "unipc": "uni_pc",
    "er sde": "er_sde",
    "res multistep": "res_multistep",
}
#: The schedules as they end a sampler's name, longest first.
_SCHEDULERS = {
    "sgm uniform": "sgm_uniform",
    "ddim uniform": "ddim_uniform",
    "kl optimal": "kl_optimal",
    "exponential": "exponential",
    "karras": "karras",
    "simple": "simple",
    "normal": "normal",
    "beta": "beta",
}


def comfy_sampler(name: str) -> tuple[str, str | None]:
    """(sampler, scheduler) as ComfyUI names them: "DPM++ 2M Karras" is
    ("dpmpp_2m", "karras"). A name with no schedule in it says nothing of one,
    and one of ComfyUI's own comes back as it is. Pure."""
    text = re.sub(r"\s+", " ", name.strip().lower())
    scheduler = None
    for words, value in _SCHEDULERS.items():
        # ComfyUI's own joins the two with an underscore.
        if m := re.fullmatch(rf"(.+?)[ _]{words.replace(' ', '[ _]')}", text):
            text, scheduler = m[1], value
            break
    return _SAMPLERS.get(text) or text.replace(" ", "_"), scheduler
