"""Typed request options and response fields. Product results remain open."""

from typing import Callable, Literal, Mapping, TypedDict

Transport = Callable[
    [str, str, Mapping[str, str], bytes | None, int],
    tuple[int, bytes],
]
Language = Literal[
    "en", "zh-CN", "zh-TW", "zh-HK", "ja", "ko", "fr", "de", "es", "it", "pt", "vi", "id",
]
OutputLanguage = Literal[
    "de-DE", "en-US", "es-ES", "fr-FR", "ja-JP", "ko-KR", "ru-RU", "zh-CN", "zh-TW",
]
MapName = Literal[
    "red_area", "brown_area", "texture_enhanced_pores", "texture_enhanced_blackheads",
    "texture_enhanced_oily_area", "texture_enhanced_lines", "water_area", "rough_area",
    "roi_outline_map", "texture_enhanced_bw", "right_roi_outline_map", "left_roi_outline_map",
]
MarkName = Literal[
    "wrinkle_mark", "right_nasolabial_list", "right_mouth_list", "right_eye_wrinkle_list",
    "right_crowsfeet_list", "right_cheek_list", "left_nasolabial_list", "left_mouth_list",
    "left_eye_wrinkle_list", "left_crowsfeet_list", "left_cheek_list",
    "glabella_wrinkle_list", "forehead_wrinkle_list", "dark_circle_outline",
    "sensitivity_mark", "melanin_mark", "cheekbone_mark",
]
Product = Literal[
    "skin_analysis_basic", "skin_analysis_advanced", "skin_analysis_pro",
    "skincare_recommendations", "face_rating", "attractiveness_test",
]


class RoiOutlineColor(TypedDict, total=False):
    pores_color: str
    blackhead_color: str
    wrinkle_color: str
    fine_line_color: str
    closed_comedones_color: str
    acne_pustule_color: str
    acne_nodule_color: str
    acne_color: str
    brown_spot_color: str


class _Timestamps(TypedDict, total=False):
    created_at: int
    completed_at: int | None
    expires_at: int | None


class _Metadata(_Timestamps):
    task_id: str
    product: Product


class Task(_Metadata):
    status: Literal["queued", "processing", "succeeded"]


class CompletedTask(_Metadata):
    status: Literal["succeeded"]
    result: dict[str, object]


class _Page(TypedDict, total=False):
    hasnext: int
    lastid: int | str


class _Success(_Page):
    error_code: Literal["OK"]
    code: Literal[0]
    msg: str


class Envelope(_Success):
    data: Task


class ResultEnvelope(_Success):
    data: CompletedTask
