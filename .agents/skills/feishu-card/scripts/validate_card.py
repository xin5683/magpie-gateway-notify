#!/usr/bin/env python3
"""Card JSON 2.0 离线校验：在发给飞书之前抓出会被服务端拒收的结构问题。

飞书 2.0 对不支持的属性直接报错（1.0 是忽略），所以字段白名单是这里最有价值
的一项检查：写错拼写或照抄 1.0 例子，都会在发送时整张卡片失败。

用法:
    python validate_card.py card.json
    python validate_card.py card.json --strict   # 把警告也当错误
    cat card.json | python validate_card.py -

退出码: 0 无错误；1 有错误（--strict 下含警告）；2 读不到输入。
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

TOKEN_FILE = Path(__file__).resolve().parent.parent / "references" / "icon-tokens.txt"
TOKEN_RE = re.compile(r"\b([A-Za-z0-9][A-Za-z0-9_-]*_(?:outlined|filled|colorful))\b")
_icon_tokens: Optional[set] = None


def icon_tokens() -> Optional[set]:
    """已下载的官方图标 token 清单；文件缺失时返回 None 表示不做存在性校验。"""
    global _icon_tokens
    if _icon_tokens is None:
        try:
            text = TOKEN_FILE.read_text(encoding="utf-8")
        except OSError:
            return None
        _icon_tokens = set(TOKEN_RE.findall(text))
    return _icon_tokens

# ---------------------------------------------------------------- 字段白名单

TEXT_SIZE = {
    "heading-0", "heading-1", "heading-2", "heading-3", "heading-4", "heading",
    "normal", "notation",
    "xxxx-large", "xxx-large", "xx-large", "x-large",
    "large", "medium", "small", "x-small",
}
SPACING_ENUM = {"small", "medium", "large", "extra_large"}
TEXT_ALIGN = {"left", "center", "right"}
TEXT_COLOR = {
    "default", "white", "bg-white",
    "blue", "wathet", "turquoise", "green", "lime", "yellow", "sunflower",
    "orange", "red", "carmine", "violet", "purple", "indigo", "grey",
}

ICON_FIELDS = {"tag", "token", "color", "img_key", "size"}
FALLBACK_FIELDS = {"tag", "text"}
TEXT_ELEMENT_FIELDS = {"tag", "element_id", "content", "text_size", "text_color", "text_align", "lines"}
FIELD_ITEM_FIELDS = {"is_short", "text"}

COMMON = {"tag", "element_id", "margin"}

# 每个 tag 允许的属性集合（必填项另行检查）。来源: references/upstream/*.md
TAG_FIELDS: Dict[str, set] = {
    "div": COMMON | {"width", "text", "icon", "fields"},
    "markdown": COMMON | {"content", "text_size", "text_align", "icon"},
    "img": COMMON | {"img_key", "alt", "title", "corner_radius", "scale_type", "size",
                     "transparent", "preview"},
    "hr": COMMON,
    "table": COMMON | {"page_size", "row_height", "row_max_height", "header_style",
                       "freeze_first_column", "columns", "rows"},
    "chart": COMMON | {"aspect_ratio", "color_theme", "chart_spec", "preview", "height"},
    "person": COMMON | {"size", "user_id", "show_avatar", "show_name", "style"},
    "person_list": COMMON | {"drop_invalid_user_id", "lines", "show_name", "show_avatar",
                             "size", "persons", "icon", "ud_icon"},
    "img_combination": COMMON | {"combination_mode", "combination_transparent",
                                 "corner_radius", "img_list"},
    "video": COMMON | {"file_key", "i18n_file_key", "enable_download", "show_time",
                       "cover", "hover_tips", "fallback"},
    "audio": COMMON | {"file_key", "i18n_file_key", "audio_id", "disabled", "disabled_tips",
                       "show_progress_bar", "show_time", "time_display", "time_position",
                       "border", "style", "padding", "background_style", "fill_color",
                       "width", "fallback"},
    "column_set": COMMON | {"horizontal_spacing", "horizontal_align", "flex_mode",
                            "background_style", "action", "columns"},
    "column": {"tag", "element_id", "background_style", "width", "weight",
               "horizontal_spacing", "horizontal_align", "vertical_align",
               "vertical_spacing", "direction", "padding", "margin", "action", "elements"},
    "form": COMMON | {"direction", "horizontal_spacing", "vertical_spacing",
                      "horizontal_align", "vertical_align", "padding", "name",
                      "elements", "fallback"},
    "interactive_container": COMMON | {"width", "height", "direction", "horizontal_spacing",
                                       "horizontal_align", "vertical_spacing", "vertical_align",
                                       "background_style", "has_border", "border_color",
                                       "corner_radius", "padding", "behaviors", "hover_tips",
                                       "disabled", "disabled_tips", "confirm", "elements"},
    "collapsible_panel": COMMON | {"direction", "vertical_spacing", "horizontal_spacing",
                                   "vertical_align", "horizontal_align", "padding", "expanded",
                                   "background_color", "header", "border", "elements"},
    "button": COMMON | {"type", "size", "width", "text", "icon", "hover_tips", "disabled",
                        "disabled_tips", "confirm", "behaviors", "form_action_type", "name"},
    "input": COMMON | {"name", "required", "placeholder", "default_value", "disabled",
                       "disabled_tips", "width", "behaviors", "max_length", "input_type",
                       "rows", "auto_resize", "max_rows", "show_icon", "label",
                       "label_position", "value", "confirm", "fallback"},
    "overflow": COMMON | {"width", "options", "behaviors", "confirm"},
}

# 1.0 已废弃/不存在的 tag，命中即报错
REMOVED_TAGS = {
    "note": "备注组件在 2.0 已废弃：用 div + text_size=notation + text_color=grey + icon 替代",
    "action": "交互模块在 2.0 已废弃：用 button / overflow 并调整 vertical_spacing 替代",
}

CONTAINER_CHILDREN: Dict[str, str] = {
    "body": "elements",
    "column": "elements",
    "form": "elements",
    "interactive_container": "elements",
    "collapsible_panel": "elements",
}

TABLE_COLUMN_FIELDS = {"name", "display_name", "width", "data_type", "vertical_align",
                       "horizontal_align", "format", "date_format"}
TABLE_HEADER_FIELDS = {"text_align", "text_size", "background_style", "text_color",
                       "bold", "lines"}
DATA_TYPES = {"text", "lark_md", "options", "number", "persons", "date", "markdown"}

HEADER_FIELDS = {"title", "subtitle", "text_tag_list", "i18n_text_tag_list", "template",
                 "icon", "padding"}
BODY_FIELDS = {"direction", "padding", "horizontal_spacing", "vertical_spacing",
               "horizontal_align", "vertical_align", "elements"}
CONFIG_FIELDS = {"streaming_mode", "streaming_config", "summary", "locales",
                 "enable_forward", "update_multi", "width_mode",
                 "use_custom_translation", "enable_forward_interaction", "style"}
ROOT_FIELDS = {"schema", "config", "card_link", "header", "body", "fallback"}
REMOVED_ROOT_FIELDS = {
    "elements": "2.0 下 elements 必须放在 body 内；根节点的 elements 会被拒绝",
    "i18n_elements": "2.0 不再支持全局多语言；改用组件级 i18n_* 字段",
    "i18n_header": "2.0 不再支持全局多语言；改用 header 内的 i18n_text_tag_list 等",
}

ELEMENT_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,19}$")
PX_RE = re.compile(r"^-?\d+(?:px)?$")
MAX_ELEMENTS = 200
MAX_TABLES = 5
MAX_COLUMNS = 50
PAGE_SIZE_RANGE = (1, 10)


class Report:
    def __init__(self) -> None:
        self.errors: List[str] = []
        self.warnings: List[str] = []

    def error(self, path: str, message: str) -> None:
        self.errors.append(f"{path}: {message}")

    def warn(self, path: str, message: str) -> None:
        self.warnings.append(f"{path}: {message}")

    def unknown(self, path: str, keys: Iterable[str], allowed: set) -> None:
        for key in sorted(set(keys) - allowed):
            self.warn(path, f"未知属性 `{key}`（2.0 不支持未声明属性，发送时会报错）")


def check_px(report: Report, path: str, value: Any, low: int, high: int) -> None:
    """校验 `4px 0` / `4px 0 4px 0` / 枚举值这类间距写法。"""
    if value is None:
        return
    if not isinstance(value, str):
        report.error(path, f"间距应为字符串，实际是 {type(value).__name__}")
        return
    if value in SPACING_ENUM:
        return
    parts = value.split()
    if not 1 <= len(parts) <= 4:
        report.error(path, f"间距写法只能是 1/2/4 段，实际是 `{value}`")
        return
    for part in parts:
        if not PX_RE.match(part):
            report.error(path, f"间距只接受 px 数值或 small/medium/large/extra_large，实际是 `{value}`")
            return
        number = float(part.rstrip("px") or 0)
        if not low <= number <= high:
            report.error(path, f"间距 {number}px 超出允许范围 [{low},{high}]")


def check_token(report: Report, path: str, token: Any) -> None:
    """图标 token 写错时飞书会直接拒收整张卡片，这里对照官方清单提前拦下。"""
    known = icon_tokens()
    if known is None or not isinstance(token, str):
        return
    if token in known:
        return
    hint = difflib.get_close_matches(token, known, n=3, cutoff=0.7)
    suffix = "，相近的有：" + " / ".join(hint) if hint else "；在 references/icon-tokens.txt 里搜关键词"
    report.error(path, f"图标 token `{token}` 不在官方图标库中{suffix}")


def check_icon(report: Report, path: str, icon: Any) -> None:
    if icon is None:
        return
    if not isinstance(icon, dict):
        report.error(path, "icon 应为对象")
        return
    report.unknown(path, icon.keys(), ICON_FIELDS)
    tag = icon.get("tag")
    if tag not in (None, "standard_icon", "custom_icon"):
        report.error(path, f"icon.tag 只能是 standard_icon / custom_icon，实际是 `{tag}`")
    if tag == "standard_icon" and not icon.get("token"):
        report.error(path, "standard_icon 需要 token（图标库里的名字，如 done_outlined）")
    if tag == "standard_icon" and icon.get("token"):
        check_token(report, path, icon["token"])
    if tag == "custom_icon" and not icon.get("img_key"):
        report.error(path, "custom_icon 需要 img_key（先上传图片拿 key）")
    color = icon.get("color")
    if color is not None and color not in TEXT_COLOR:
        report.warn(path, f"icon.color `{color}` 不在常见颜色枚举中，请确认")


def check_text_element(report: Report, path: str, text: Any) -> None:
    if not isinstance(text, dict):
        report.error(path, "text 应为对象，如 {\"tag\": \"plain_text\", \"content\": \"...\"}")
        return
    report.unknown(path, text.keys(), TEXT_ELEMENT_FIELDS)
    if text.get("tag") not in ("plain_text", "lark_md"):
        report.error(path, f"text.tag 只能是 plain_text / lark_md，实际是 `{text.get('tag')}`")
    if not isinstance(text.get("content"), str):
        report.error(path, "text.content 应为字符串")
    size = text.get("text_size")
    if size is not None and size not in TEXT_SIZE:
        report.warn(path, f"text_size `{size}` 不是标准字号，客户端会回落成 normal")
    align = text.get("text_align")
    if align is not None and align not in TEXT_ALIGN:
        report.error(path, f"text_align 只能是 left/center/right，实际是 `{align}`")
    color = text.get("text_color")
    if color is not None and color not in TEXT_COLOR:
        report.warn(path, f"text_color `{color}` 不在常见颜色枚举中，请确认")


def walk(
    report: Report,
    node: Any,
    path: str,
    *,
    parent_tag: str,
    depth: int,
    seen_ids: Dict[str, str],
    counters: Dict[str, int],
) -> None:
    if not isinstance(node, dict):
        report.error(path, f"组件应为对象，实际是 {type(node).__name__}")
        return

    tag = node.get("tag")
    if tag is None:
        report.error(path, "缺少 tag，无法判断组件类型")
        return
    if tag in REMOVED_TAGS:
        report.error(path, f"`{tag}` 组件已废弃 —— {REMOVED_TAGS[tag]}")
        return
    if tag not in TAG_FIELDS:
        report.error(path, f"未知组件 tag `{tag}`")
        return

    report.unknown(path, node.keys(), TAG_FIELDS[tag])
    counters["elements"] = counters.get("elements", 0) + 1
    counters[tag] = counters.get(tag, 0) + 1

    element_id = node.get("element_id")
    if element_id is not None:
        if not isinstance(element_id, str) or not ELEMENT_ID_RE.match(element_id):
            report.error(path, f"element_id `{element_id}` 不合法：字母开头，仅字母数字下划线，≤20 字符")
        elif element_id in seen_ids:
            report.error(path, f"element_id `{element_id}` 与 {seen_ids[element_id]} 重复，卡片内必须全局唯一")
        else:
            seen_ids[element_id] = path

    if "margin" in node:
        check_px(report, f"{path}.margin", node["margin"], -99, 99)
    if "padding" in node:
        check_px(report, f"{path}.padding", node["padding"], 0, 99)
    if "horizontal_spacing" in node:
        check_px(report, f"{path}.horizontal_spacing", node["horizontal_spacing"], 0, 99)
    if "vertical_spacing" in node:
        check_px(report, f"{path}.vertical_spacing", node["vertical_spacing"], 0, 99)

    # 嵌套约束
    if tag == "table":
        if parent_tag != "body":
            report.error(path, "表格只能作为 body 的直接子元素，不能内嵌在容器里")
        if counters[tag] > MAX_TABLES:
            report.error(path, f"单张卡片最多 {MAX_TABLES} 个表格")
    if tag == "form" and parent_tag in ("form", "table"):
        report.error(path, f"表单容器不能内嵌在 {parent_tag} 内")
    if parent_tag in CONTAINER_CHILDREN:
        if depth > 5:
            report.error(path, "容器嵌套超过 5 层，客户端展示会被压缩甚至异常")

    if tag == "div":
        if node.get("text") is not None:
            check_text_element(report, f"{path}.text", node.get("text"))
        check_icon(report, f"{path}.icon", node.get("icon"))
        fields = node.get("fields")
        if fields is None and node.get("text") is None:
            report.warn(path, "div 既没有 text 也没有 fields，会渲染成空白块")
        if fields is not None:
            if not isinstance(fields, list):
                report.error(f"{path}.fields", "fields 应为数组")
            else:
                for index, item in enumerate(fields):
                    item_path = f"{path}.fields[{index}]"
                    if not isinstance(item, dict):
                        report.error(item_path, "fields 项应为对象")
                        continue
                    report.unknown(item_path, item.keys(), FIELD_ITEM_FIELDS)
                    check_text_element(report, f"{item_path}.text", item.get("text"))

    elif tag == "markdown":
        if not isinstance(node.get("content"), str):
            report.error(path, "markdown 需要字符串 content")
        size = node.get("text_size")
        if size is not None and size not in TEXT_SIZE:
            report.warn(path, f"text_size `{size}` 不是标准字号，客户端会回落成 normal")
        align = node.get("text_align")
        if align is not None and align not in TEXT_ALIGN:
            report.error(path, f"text_align 只能是 left/center/right，实际是 `{align}`")
        check_icon(report, f"{path}.icon", node.get("icon"))

    elif tag == "img":
        key = node.get("img_key")
        if not isinstance(key, str) or not key:
            report.error(path, "图片必须提供 img_key：先调 `/open-apis/im/v1/images` 上传拿 key，卡片不能直接用 URL")
        elif not key.startswith("img_"):
            report.warn(path, f"img_key `{key}` 通常以 img_ 开头，请确认是上传接口返回的 key")
        scale = node.get("scale_type")
        if scale is not None and scale not in ("crop_center", "crop_top", "fit_horizontal"):
            report.error(path, f"scale_type 只能是 crop_center / crop_top / fit_horizontal，实际是 `{scale}`")
        if node.get("size") == "stretch_without_padding":
            report.error(path, "2.0 不再支持 size=stretch_without_padding；用 margin 负值实现通栏")

    elif tag == "table":
        page_size = node.get("page_size")
        if page_size is not None and (not isinstance(page_size, int) or not
                                     PAGE_SIZE_RANGE[0] <= page_size <= PAGE_SIZE_RANGE[1]):
            report.error(path, f"page_size 应为 {PAGE_SIZE_RANGE[0]}~{PAGE_SIZE_RANGE[1]} 的整数")
        report.unknown(f"{path}.header_style", (node.get("header_style") or {}).keys(),
                       TABLE_HEADER_FIELDS)
        columns = node.get("columns")
        if not isinstance(columns, list) or not columns:
            report.error(path, "表格需要非空的 columns")
            return
        if len(columns) > MAX_COLUMNS:
            report.error(path, f"列数 {len(columns)} 超过上限 {MAX_COLUMNS}")
        names = set()
        for index, column in enumerate(columns):
            column_path = f"{path}.columns[{index}]"
            if not isinstance(column, dict):
                report.error(column_path, "列应为对象")
                continue
            report.unknown(column_path, column.keys(), TABLE_COLUMN_FIELDS)
            name = column.get("name")
            if not name:
                report.error(column_path, "列必须有 name（行数据按它取单元格）")
            names.add(name)
            data_type = column.get("data_type", "text")
            if data_type not in DATA_TYPES:
                report.error(column_path, f"data_type `{data_type}` 不支持，可选 {sorted(DATA_TYPES)}")
        rows = node.get("rows")
        if rows is not None:
            if not isinstance(rows, list):
                report.error(f"{path}.rows", "rows 应为数组")
            else:
                for index, row in enumerate(rows):
                    if not isinstance(row, dict):
                        report.error(f"{path}.rows[{index}]", "行应为对象")
                        continue
                    stray = set(row.keys()) - names
                    if stray:
                        report.warn(f"{path}.rows[{index}]",
                                    f"字段 {sorted(stray)} 没有对应的列，不会被渲染")

    elif tag == "chart":
        spec = node.get("chart_spec")
        if not isinstance(spec, dict) or not spec:
            report.error(path, "图表必须提供 chart_spec（VChart 定义，含 type / data / xField / yField）")
        else:
            values = (spec.get("data") or {}).get("values")
            if not values:
                report.warn(path, "chart_spec.data.values 为空，图表会是空白")
        if counters["chart"] > 5:
            report.warn(path, "单张卡片建议最多 5 个图表，超过后移动端渲染压力明显")

    elif tag == "person":
        if not node.get("user_id"):
            report.error(path, "person 需要 user_id（open_id / user_id / union_id）")
    elif tag == "person_list":
        persons = node.get("persons")
        if not isinstance(persons, list) or not persons:
            report.error(path, "person_list 需要非空的 persons 数组")
        else:
            for index, person in enumerate(persons):
                if not isinstance(person, dict) or not person.get("id"):
                    report.error(f"{path}.persons[{index}]", "每项需要 id")
    elif tag == "img_combination":
        mode = node.get("combination_mode")
        if mode not in ("double", "triple", "bisect", "trisect"):
            report.error(path, "combination_mode 只能是 double/triple/bisect/trisect")
        images = node.get("img_list")
        if not isinstance(images, list) or not images:
            report.error(path, "img_combination 需要非空的 img_list")
        else:
            for index, image in enumerate(images):
                key = (image or {}).get("img_key") if isinstance(image, dict) else None
                if not key:
                    report.error(f"{path}.img_list[{index}]", "每项需要 img_key")
    elif tag in ("video", "audio"):
        if not node.get("file_key"):
            report.error(path, f"{tag} 需要 file_key（通过 im/v1/files 上传，视频限 MP4 并带 duration）")
    elif tag == "column_set":
        columns = node.get("columns")
        if not isinstance(columns, list) or not columns:
            report.error(path, "column_set 需要非空的 columns")
            return
        for index, column in enumerate(columns):
            walk(report, column, f"{path}.columns[{index}]", parent_tag="column_set",
                 depth=depth + 1, seen_ids=seen_ids, counters=counters)
    elif tag == "column":
        children = node.get("elements")
        if not isinstance(children, list):
            report.error(path, "列容器需要 elements 数组")
            return
        for index, child in enumerate(children):
            walk(report, child, f"{path}.elements[{index}]", parent_tag="column",
                 depth=depth + 1, seen_ids=seen_ids, counters=counters)
    elif tag in ("form", "interactive_container", "collapsible_panel"):
        if tag == "form":
            if not node.get("name"):
                report.error(path, "表单容器需要 name：回调靠它识别是哪个表单")
        if tag == "collapsible_panel":
            header = node.get("header") or {}
            if not isinstance(header, dict):
                report.error(f"{path}.header", "header 应为对象")
            elif not (header.get("title") or {}).get("content"):
                report.error(f"{path}.header.title", "折叠面板需要标题文本")
        children = node.get("elements")
        if not isinstance(children, list):
            report.error(path, "容器需要 elements 数组")
            return
        for index, child in enumerate(children):
            walk(report, child, f"{path}.elements[{index}]", parent_tag=tag,
                 depth=depth + 1, seen_ids=seen_ids, counters=counters)
        if tag == "form":

            def has_submit(elements: List[Any]) -> bool:
                for element in elements:
                    if not isinstance(element, dict):
                        continue
                    if element.get("tag") == "button" and element.get("form_action_type") == "submit":
                        return True
                    for column in element.get("columns") or []:
                        if isinstance(column, dict) and has_submit(column.get("elements") or []):
                            return True
                return False

            if not has_submit(children):
                report.error(path, "表单容器内必须至少有一个 form_action_type=submit 的按钮")
    elif tag == "button":
        behavior_types = set()
        for index, behavior in enumerate(node.get("behaviors") or []):
            if not isinstance(behavior, dict):
                report.error(f"{path}.behaviors[{index}]", "behaviors 项应为对象")
                continue
            behavior_types.add(behavior.get("type"))
            if behavior.get("type") not in ("open_url", "callback"):
                report.error(f"{path}.behaviors[{index}]",
                             f"behaviors.type 只能是 open_url / callback，实际是 `{behavior.get('type')}`")
            if behavior.get("type") == "open_url" and not (
                behavior.get("default_url") or behavior.get("pc_url")
                or behavior.get("ios_url") or behavior.get("android_url")
            ):
                report.error(f"{path}.behaviors[{index}]", "open_url 至少需要一个 *_url")
        check_text_element(report, f"{path}.text", node.get("text"))
        check_icon(report, f"{path}.icon", node.get("icon"))
        form_action = node.get("form_action_type")
        if form_action is not None and form_action not in ("submit", "reset"):
            report.error(path, f"form_action_type 只能是 submit / reset，实际是 `{form_action}`")
        if parent_tag == "form" and not node.get("name"):
            report.error(path, "表单容器内的交互组件必须有 name，否则提交数据会失败")
    elif tag == "input":
        if node.get("required") is not None and parent_tag != "form":
            report.warn(path, "required 仅在表单容器内生效")
        if node.get("placeholder") is not None:
            check_text_element(report, f"{path}.placeholder", node["placeholder"])

    # 兜底文案
    if "fallback" in node and isinstance(node["fallback"], dict):
        report.unknown(f"{path}.fallback", node["fallback"].keys(), FALLBACK_FIELDS)


def validate(card: Any) -> Report:
    report = Report()
    if not isinstance(card, dict):
        report.error("$", "卡片 JSON 顶层应为对象")
        return report

    report.unknown("$", card.keys(), ROOT_FIELDS)
    for key, hint in REMOVED_ROOT_FIELDS.items():
        if key in card:
            report.error(f"$.{key}", hint)

    if card.get("schema") != "2.0":
        report.error("$.schema", f'必须显式写 "2.0"（1.0 与 2.0 结构不兼容），实际是 `{card.get("schema")}`')

    config = card.get("config")
    if isinstance(config, dict):
        report.unknown("$.config", config.keys(), CONFIG_FIELDS)
        if config.get("update_multi") is False:
            report.error("$.config.update_multi", "2.0 仅支持共享卡片，必须为 true 或不填")
        width_mode = config.get("width_mode")
        if width_mode is not None and width_mode not in ("default", "compact", "fill"):
            report.error("$.config.width_mode", f"只能是 default / compact / fill，实际是 `{width_mode}`")

    header = card.get("header")
    if header is not None:
        if not isinstance(header, dict):
            report.error("$.header", "header 应为对象")
        else:
            report.unknown("$.header", header.keys(), HEADER_FIELDS)
            check_text_element(report, "$.header.title", header.get("title"))
            if header.get("subtitle") is not None:
                check_text_element(report, "$.header.subtitle", header["subtitle"])
            check_icon(report, "$.header.icon", header.get("icon"))
            if "padding" in header:
                check_px(report, "$.header.padding", header["padding"], 0, 99)
            tags = header.get("text_tag_list") or []
            if len(tags) > 3:
                report.warn("$.header.text_tag_list", "最多展示 3 个后缀标签，超出的不会显示")

    body = card.get("body")
    if not isinstance(body, dict):
        report.error("$.body", "缺少 body；组件必须放在 body.elements 里")
        return report

    report.unknown("$.body", body.keys(), BODY_FIELDS)
    for key in ("padding",):
        if key in body:
            check_px(report, f"$.body.{key}", body[key], 0, 99)
    for key in ("horizontal_spacing", "vertical_spacing"):
        if key in body:
            check_px(report, f"$.body.{key}", body[key], 0, 99)

    elements = body.get("elements")
    if not isinstance(elements, list):
        report.error("$.body.elements", "应为组件数组")
        return report
    if not elements:
        report.warn("$.body.elements", "卡片正文为空，只会显示标题")

    counters: Dict[str, int] = {}
    seen_ids: Dict[str, str] = {}
    for index, element in enumerate(elements):
        walk(report, element, f"$.body.elements[{index}]", parent_tag="body",
             depth=1, seen_ids=seen_ids, counters=counters)

    if counters.get("elements", 0) > MAX_ELEMENTS:
        report.error("$.body.elements", f"元素总数 {counters['elements']} 超过上限 {MAX_ELEMENTS}")

    if counters.get("audio") or counters.get("video"):
        if not isinstance(config, dict) or config.get("enable_forward") is not False:
            report.error("$.config.enable_forward",
                         "含音频/视频的卡片必须设置 enable_forward=false，否则发送失败")
    return report


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="校验飞书卡片 JSON 2.0 结构")
    parser.add_argument("source", help="卡片 JSON 文件，或 - 从 stdin 读取")
    parser.add_argument("--strict", action="store_true", help="把警告也视为失败")
    args = parser.parse_args(argv)

    try:
        if args.source == "-":
            raw = sys.stdin.read()
        else:
            with open(args.source, "r", encoding="utf-8") as handle:
                raw = handle.read()
    except OSError as exc:
        print(f"无法读取输入: {exc}", file=sys.stderr)
        return 2

    try:
        card = json.loads(raw)
    except json.JSONDecodeError as exc:
        print(f"JSON 解析失败: {exc}", file=sys.stderr)
        return 1

    report = validate(card)
    for line in report.errors:
        print(f"ERROR {line}")
    for line in report.warnings:
        print(f"WARN  {line}")

    size = len(raw.encode("utf-8"))
    print(f"-- {size} bytes (im/v1/messages 上限 30720，超出需走 cardkit 卡片实体)"
          f"，{len(report.errors)} errors，{len(report.warnings)} warnings")

    if report.errors or (args.strict and report.warnings):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())