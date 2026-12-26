#!/usr/bin/env python3
"""本地视觉辅助：坐标网格、透视拉正、可选的本地 Tesseract OCR。不联网。"""

import argparse
import csv
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps


OCR_UNAVAILABLE = (
    "OCR 引擎不可用：未检测到 tesseract；"
    "但仍可用 grid 精确定位并裁切给视觉模型读取"
)
LANG_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_+./-]{0,79}$")
LANG_FAILURE_PATTERN = re.compile(
    r"failed loading language|error opening data file|"
    r"couldn't load any languages|tessdata",
    re.IGNORECASE,
)
CJK_PATTERN = re.compile(
    r"[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]"
)
NO_SPACE_BEFORE = set(",.!?;:%)]}，。！？；：、）》」』】")
NO_SPACE_AFTER = set("([{（《「『【")
FONT_CACHE = {}


def force_utf8():
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8")
        except Exception:
            pass


def load_rgb(path):
    """按 EXIF 方向加载图片，并把透明区域合成到浅色底；坐标为显示方向像素。"""
    if not os.path.isfile(path):
        raise ValueError(f"读不到图片：{path}")
    try:
        with Image.open(path) as source:
            source.load()
            image = ImageOps.exif_transpose(source)
            image.load()
            if image.mode in ("RGBA", "LA") or (
                image.mode == "P" and "transparency" in image.info
            ):
                rgba = image.convert("RGBA")
                background = Image.new("RGB", rgba.size, (250, 250, 250))
                background.paste(rgba, mask=rgba.getchannel("A"))
                return background
            return image.convert("RGB")
    except Exception as exc:
        raise ValueError(f"无法读取图片 {path}：{exc}") from exc


def save_png(image, output_path):
    target = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    image.save(target, "PNG", compress_level=6)
    return target


def font_for(size):
    size = max(8, int(size))
    if size in FONT_CACHE:
        return FONT_CACHE[size]
    windir = os.environ.get("WINDIR", "C:/Windows")
    candidates = [
        os.path.join(windir, "Fonts", "arialbd.ttf"),
        "arialbd.ttf",
        "DejaVuSans-Bold.ttf",
        os.path.join(windir, "Fonts", "msyhbd.ttc"),
        "msyhbd.ttc",
    ]
    font = None
    for candidate in candidates:
        try:
            font = ImageFont.truetype(candidate, size)
            break
        except OSError:
            continue
    if font is None:
        try:
            font = ImageFont.load_default(size=size)
        except TypeError:
            font = ImageFont.load_default()
    FONT_CACHE[size] = font
    return font


def badge_dimensions(draw, text, font, pad_x=5, pad_y=3):
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    return right - left + 2 * pad_x, bottom - top + 2 * pad_y


def draw_badge(
    draw,
    x,
    y,
    text,
    font,
    foreground,
    background,
    outline=None,
    bounds=None,
    pad_x=5,
    pad_y=3,
):
    """在 RGBA overlay 上画带底色的标签，可限制在给定矩形内。"""
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    width = right - left + 2 * pad_x
    height = bottom - top + 2 * pad_y
    if bounds is not None:
        min_x, min_y, max_x, max_y = bounds
        if width <= max_x - min_x:
            x = max(min_x, min(x, max_x - width))
        else:
            x = min_x
        if height <= max_y - min_y:
            y = max(min_y, min(y, max_y - height))
        else:
            y = min_y
    x = int(round(x))
    y = int(round(y))
    draw.rounded_rectangle(
        (x, y, x + width, y + height),
        radius=4,
        fill=background,
        outline=outline,
    )
    draw.text(
        (x + pad_x - left, y + pad_y - top),
        text,
        font=font,
        fill=foreground,
    )
    return (x, y, x + width, y + height)


def cmd_grid(src, grid_out, cells_out, cell_size=256):
    if not 32 <= int(cell_size) <= 4096:
        raise ValueError("cellSize 需为 32–4096 的整数像素")
    if os.path.abspath(grid_out) == os.path.abspath(cells_out):
        raise ValueError("grid 输出与单元格候选图输出不能是同一路径")
    cell_size = int(cell_size)
    image = load_rgb(src)
    width, height = image.size
    if width < 1 or height < 1:
        raise ValueError("图片尺寸无效")
    columns = int(math.ceil(width / cell_size))
    rows = int(math.ceil(height / cell_size))
    cell_count = columns * rows
    if cell_count > 10000:
        raise ValueError(
            f"按 cellSize={cell_size} 会得到 {cell_count} 个单元格，超过 10000 上限；请增大 cellSize"
        )

    # 1) 坐标网格 / 标尺：不改变像素尺寸，坐标始终指原图（EXIF 方向已规范化）。
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    for row in range(rows):
        for col in range(columns):
            if (row + col) % 2 == 0:
                left = col * cell_size
                top = row * cell_size
                right = min(width, left + cell_size)
                bottom = min(height, top + cell_size)
                draw.rectangle(
                    (left, top, right - 1, bottom - 1), fill=(110, 210, 255, 12)
                )

    internal_x = list(range(cell_size, width, cell_size))
    internal_y = list(range(cell_size, height, cell_size))
    for x in internal_x:
        draw.line((x, 0, x, height - 1), fill=(0, 0, 0, 150), width=3)
    for y in internal_y:
        draw.line((0, y, width - 1, y), fill=(0, 0, 0, 150), width=3)
    for x in internal_x:
        draw.line((x, 0, x, height - 1), fill=(0, 235, 255, 225), width=1)
    for y in internal_y:
        draw.line((0, y, width - 1, y), fill=(0, 235, 255, 225), width=1)
    draw.rectangle(
        (0, 0, width - 1, height - 1), outline=(0, 0, 0, 170), width=3
    )
    draw.rectangle(
        (0, 0, width - 1, height - 1), outline=(0, 235, 255, 235), width=1
    )

    font_size = max(11, min(22, int(cell_size * 0.08)))
    tick_font = font_for(font_size)
    tick_step = cell_size
    min_gap = max(96, font_size * 5)
    while tick_step < min_gap:
        tick_step *= 2

    draw_badge(
        draw,
        3,
        3,
        "x=0,y=0",
        tick_font,
        (255, 255, 255, 255),
        (0, 10, 24, 215),
        outline=(255, 225, 80, 210),
        bounds=(3, 3, width - 3, height - 3),
        pad_x=4,
        pad_y=2,
    )
    for x in range(tick_step, width, tick_step):
        draw_badge(
            draw,
            x + 4,
            3,
            f"x={x}",
            tick_font,
            (255, 244, 170, 255),
            (0, 10, 24, 205),
            outline=(0, 220, 255, 170),
            bounds=(2, 3, width - 2, height - 2),
            pad_x=4,
            pad_y=2,
        )
    for y in range(tick_step, height, tick_step):
        draw_badge(
            draw,
            3,
            y + 4,
            f"y={y}",
            tick_font,
            (190, 245, 255, 255),
            (0, 10, 24, 205),
            outline=(0, 220, 255, 170),
            bounds=(2, y + 3, width - 2, height - 2),
            pad_x=4,
            pad_y=2,
        )

    extent_font = font_for(max(10, font_size - 5))
    extent_text = f"{width}×{height}px  cell={cell_size}px"
    extent_w, extent_h = badge_dimensions(
        draw, extent_text, extent_font, pad_x=4, pad_y=2
    )
    draw_badge(
        draw,
        max(3, width - extent_w - 4),
        max(3, height - extent_h - 4),
        extent_text,
        extent_font,
        (255, 255, 255, 255),
        (0, 10, 24, 210),
        outline=(0, 220, 255, 160),
        bounds=(3, 3, width - 3, height - 3),
        pad_x=4,
        pad_y=2,
    )

    grid_image = Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    saved_grid = save_png(grid_image, grid_out)

    # 2) 单元格候选标注图：格号行优先从左到右、从上到下，并标出实际 bbox。
    cells_overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    cdraw = ImageDraw.Draw(cells_overlay)
    cdraw.rectangle((0, 0, width - 1, height - 1), fill=(0, 8, 20, 24))
    for row in range(rows):
        for col in range(columns):
            left = col * cell_size
            top = row * cell_size
            right = min(width, left + cell_size)
            bottom = min(height, top + cell_size)
            tint = (0, 190, 255, 18) if (row + col) % 2 == 0 else (255, 205, 40, 18)
            cdraw.rectangle((left, top, right - 1, bottom - 1), fill=tint)

    for x in internal_x:
        cdraw.line((x, 0, x, height - 1), fill=(0, 0, 0, 180), width=4)
    for y in internal_y:
        cdraw.line((0, y, width - 1, y), fill=(0, 0, 0, 180), width=4)
    for x in internal_x:
        cdraw.line((x, 0, x, height - 1), fill=(0, 232, 255, 235), width=2)
    for y in internal_y:
        cdraw.line((0, y, width - 1, y), fill=(0, 232, 255, 235), width=2)
    cdraw.rectangle(
        (0, 0, width - 1, height - 1), outline=(0, 0, 0, 180), width=4
    )
    cdraw.rectangle(
        (0, 0, width - 1, height - 1), outline=(0, 232, 255, 235), width=2
    )

    id_font = font_for(max(10, min(22, int(cell_size * 0.085))))
    bbox_font = font_for(max(10, min(14, int(cell_size * 0.055))))
    number_width = max(2, len(str(cell_count)))
    for row in range(rows):
        for col in range(columns):
            left = col * cell_size
            top = row * cell_size
            right = min(width, left + cell_size)
            bottom = min(height, top + cell_size)
            cell_width = right - left
            cell_height = bottom - top
            number = row * columns + col + 1
            cell_id = f"G{number:0{number_width}d}"
            id_w, id_h = badge_dimensions(cdraw, cell_id, id_font)
            if id_w + 4 <= cell_width and id_h + 4 <= cell_height:
                id_bounds = (left + 2, top + 2, right - 2, bottom - 2)
            else:
                # 极窄的残余格不裁掉编号；尽量在整张图内可见。
                id_bounds = (2, 2, width - 2, height - 2)
            id_rect = draw_badge(
                cdraw,
                left + 4,
                top + 4,
                cell_id,
                id_font,
                (255, 235, 75, 255),
                (0, 10, 24, 218),
                outline=(255, 225, 90, 210),
                bounds=id_bounds,
            )
            if cell_width >= 150 and cell_height >= 64:
                bbox_text = f"[{left},{top},{right},{bottom})"
                draw_badge(
                    cdraw,
                    left + 4,
                    id_rect[3] + 2,
                    bbox_text,
                    bbox_font,
                    (235, 245, 250, 255),
                    (0, 10, 24, 198),
                    outline=(0, 220, 255, 150),
                    bounds=(left + 2, top + 2, right - 2, bottom - 2),
                )

    cells_image = Image.alpha_composite(image.convert("RGBA"), cells_overlay).convert(
        "RGB"
    )
    saved_cells = save_png(cells_image, cells_out)
    return {
        "ok": True,
        "source": os.path.abspath(src),
        "sourceWidth": width,
        "sourceHeight": height,
        "cellSize": cell_size,
        "columns": columns,
        "rows": rows,
        "cellCount": cell_count,
        "gridPath": saved_grid,
        "cellsPath": saved_cells,
        "gridWidth": width,
        "gridHeight": height,
        "cellsWidth": width,
        "cellsHeight": height,
    }


def parse_corners(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f"corners 不是合法 JSON：{exc}") from exc
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        raise ValueError("corners 需为 4 个 [x,y] 像素点，按 [左上,右上,右下,左下] 顺序")
    corners = []
    for index, point in enumerate(raw):
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise ValueError(f"corners[{index}] 需为 [x,y]")
        pair = []
        for value in point:
            if isinstance(value, bool):
                raise ValueError(f"corners[{index}] 的坐标需为有限数值")
            try:
                number = float(value)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"corners[{index}] 的坐标需为有限数值") from exc
            if not math.isfinite(number):
                raise ValueError(f"corners[{index}] 的坐标需为有限数值")
            pair.append(number)
        corners.append(pair)
    return corners


def cmd_rectify(
    src,
    output_path,
    corners_raw,
    enhance=True,
    width_arg=None,
    height_arg=None,
):
    image = load_rgb(src)
    source_width, source_height = image.size
    corners = parse_corners(corners_raw)
    tl, tr, br, bl = corners

    for index, (x, y) in enumerate(corners):
        if x < 0 or x > source_width or y < 0 or y > source_height:
            raise ValueError(
                f"corners[{index}]=[{x:g},{y:g}] 超出原图范围 "
                f"[0..{source_width}]×[0..{source_height}]"
            )

    area2 = 0.0
    for index in range(4):
        x1, y1 = corners[index]
        x2, y2 = corners[(index + 1) % 4]
        area2 += x1 * y2 - y1 * x2
    if area2 / 2.0 < 4.0:
        raise ValueError(
            "corners 围成的四边形面积过小、退化或顺序颠倒；需按 [左上,右上,右下,左下] 给凸四边形"
        )

    edges = []
    for index in range(4):
        x1, y1 = corners[index]
        x2, y2 = corners[(index + 1) % 4]
        edges.append((x2 - x1, y2 - y1))
    crosses = []
    for index in range(4):
        ex1, ey1 = edges[index]
        ex2, ey2 = edges[(index + 1) % 4]
        crosses.append(ex1 * ey2 - ey1 * ex2)
    if any(value <= 1e-7 for value in crosses):
        raise ValueError(
            "corners 需按 [左上,右上,右下,左下] 组成凸四边形（当前顺序或形状不符，可能自交/凹陷）"
        )

    top = math.hypot(tr[0] - tl[0], tr[1] - tl[1])
    bottom = math.hypot(br[0] - bl[0], br[1] - bl[1])
    left = math.hypot(bl[0] - tl[0], bl[1] - tl[1])
    right = math.hypot(br[0] - tr[0], br[1] - tr[1])
    estimated_width = max(top, bottom)
    estimated_height = max(left, right)
    if estimated_width < 1.0 or estimated_height < 1.0:
        raise ValueError("corners 计算出的目标宽高过小")

    auto_width = max(1, int(round(estimated_width)))
    auto_height = max(1, int(round(estimated_height)))
    if (width_arg is None) != (height_arg is None):
        raise ValueError("width 与 height 需同时提供或同时省略")
    if width_arg is None:
        longest = max(auto_width, auto_height)
        if longest > 2048:
            scale = 2048.0 / longest
            target_width = max(1, int(round(auto_width * scale)))
            target_height = max(1, int(round(auto_height * scale)))
        else:
            target_width, target_height = auto_width, auto_height
    else:
        target_width = int(width_arg)
        target_height = int(height_arg)
        if not (1 <= target_width <= 16384 and 1 <= target_height <= 16384):
            raise ValueError("显式 width/height 需在 1–16384 像素范围内")

    # 先按对边平均尺寸做透视校正，再用 LANCZOS 到目标尺寸。
    stage_width = max(1, int(round((top + bottom) / 2.0)))
    stage_height = max(1, int(round((left + right) / 2.0)))
    stage_scale = min(
        1.0, target_width / stage_width, target_height / stage_height
    )
    if stage_scale < 1.0:
        stage_width = max(1, int(round(stage_width * stage_scale)))
        stage_height = max(1, int(round(stage_height * stage_scale)))

    # Pillow QUAD 的 data 顺序是 左上、左下、右下、右上；调用方顺序是左上、右上、右下、左下。
    quad_data = (
        tl[0],
        tl[1],
        bl[0],
        bl[1],
        br[0],
        br[1],
        tr[0],
        tr[1],
    )
    rectified = image.transform(
        (stage_width, stage_height),
        Image.Transform.QUAD,
        data=quad_data,
        resample=Image.Resampling.BICUBIC,
    )
    rectified = rectified.resize(
        (target_width, target_height), Image.Resampling.LANCZOS
    )
    if enhance:
        gray = ImageOps.autocontrast(ImageOps.grayscale(rectified), cutoff=1)
        gray = ImageEnhance.Contrast(gray).enhance(1.15)
        gray = ImageEnhance.Sharpness(gray).enhance(1.35)
        rectified = gray.convert("RGB")

    saved = save_png(rectified, output_path)
    return {
        "ok": True,
        "source": os.path.abspath(src),
        "output": saved,
        "sourceWidth": source_width,
        "sourceHeight": source_height,
        "outputWidth": target_width,
        "outputHeight": target_height,
        "width": target_width,
        "height": target_height,
        "corners": corners,
        "cornersOrder": ["左上", "右上", "右下", "左下"],
        "enhance": bool(enhance),
        "longestSide": max(target_width, target_height),
        "estimatedWidth": round(estimated_width, 3),
        "estimatedHeight": round(estimated_height, 3),
    }


def parse_region(raw, width, height):
    if raw is None:
        return None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f"region 不是合法 JSON：{exc}") from exc
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        raise ValueError("region 需为 [x,y,w,h]（原图像素，整数）")
    values = []
    for value in raw:
        if isinstance(value, bool):
            raise ValueError("region 需为 [x,y,w,h]（原图像素，整数）")
        try:
            number = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("region 需为 [x,y,w,h]（原图像素，整数）") from exc
        if not math.isfinite(number) or number != int(number):
            raise ValueError("region 需为 [x,y,w,h]（原图像素，整数）")
        values.append(int(number))
    x, y, region_width, region_height = values
    if (
        x < 0
        or y < 0
        or region_width <= 0
        or region_height <= 0
        or x + region_width > width
        or y + region_height > height
    ):
        raise ValueError(
            f"region={values} 越界；需满足 x≥0、y≥0、w>0、h>0、x+w≤{width}、y+h≤{height}"
        )
    return values


def validate_lang(lang):
    value = str(lang or "").strip() or "chi_sim+eng"
    if not LANG_PATTERN.fullmatch(value):
        raise ValueError("lang 只能包含字母、数字及 _ + . / -（例如 chi_sim+eng）")
    return value


def find_tesseract():
    configured = os.environ.get("DSH_TUXUN_TESSERACT", "").strip().strip('"').strip("'")
    # 显式覆盖时只尝试该可执行文件；未设置时从 PATH 检测本机 tesseract。
    candidates = [configured] if configured else ["tesseract"]
    for candidate in candidates:
        executable = shutil.which(candidate)
        if not executable:
            continue
        try:
            probe = subprocess.run(
                [executable, "--version"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        output = (probe.stdout or "") + " " + (probe.stderr or "")
        if probe.returncode == 0 and "tesseract" in output.lower():
            return executable
    return None


def tesseract_attempt(executable, image_path, output_base, lang):
    try:
        process = subprocess.run(
            [executable, image_path, output_base, "-l", lang, "tsv"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
    except FileNotFoundError:
        return {"ok": False, "missing": True, "detail": "", "tsv": None}
    except Exception as exc:
        return {"ok": False, "missing": False, "detail": str(exc), "tsv": None}
    tsv_path = output_base + ".tsv"
    detail = "\n".join(
        part.strip() for part in (process.stderr, process.stdout) if part and part.strip()
    )
    return {
        "ok": process.returncode == 0 and os.path.isfile(tsv_path),
        "missing": False,
        "detail": detail,
        "tsv": tsv_path,
        "status": process.returncode,
    }


def join_words(tokens):
    text = ""
    for token in tokens:
        if not text:
            text = token
            continue
        previous = text[-1]
        following = token[0]
        if CJK_PATTERN.match(previous) and CJK_PATTERN.match(following):
            text += token
        elif following in NO_SPACE_BEFORE or previous in NO_SPACE_AFTER:
            text += token
        else:
            text += " " + token
    return text


def parse_tsv(tsv_path, offset_x=0, offset_y=0):
    words = []
    groups = []
    current_key = None
    with open(tsv_path, "r", encoding="utf-8-sig", errors="replace", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t", quoting=csv.QUOTE_NONE)
        for row in reader:
            try:
                level = int(float(row.get("level") or -1))
                if level != 5:
                    continue
                text = (row.get("text") or "").strip()
                confidence = float(row.get("conf") if row.get("conf") is not None else -1)
                if not text or confidence < 0:
                    continue
                left = int(round(float(row["left"]))) + offset_x
                top = int(round(float(row["top"]))) + offset_y
                bbox_width = int(round(float(row["width"])))
                bbox_height = int(round(float(row["height"])))
            except (KeyError, TypeError, ValueError):
                continue
            word = {
                "text": text,
                "conf": round(confidence, 2),
                "bbox": [left, top, bbox_width, bbox_height],
            }
            key = (
                str(row.get("page_num")),
                str(row.get("block_num")),
                str(row.get("par_num")),
                str(row.get("line_num")),
            )
            if key != current_key:
                groups.append([])
                current_key = key
            groups[-1].append(word)
            words.append(word)

    lines = []
    for group in groups:
        x1 = min(word["bbox"][0] for word in group)
        y1 = min(word["bbox"][1] for word in group)
        x2 = max(word["bbox"][0] + word["bbox"][2] for word in group)
        y2 = max(word["bbox"][1] + word["bbox"][3] for word in group)
        lines.append(
            {
                "text": join_words([word["text"] for word in group]),
                "conf": round(
                    sum(word["conf"] for word in group) / len(group), 2
                ),
                "bbox": [x1, y1, x2 - x1, y2 - y1],
            }
        )
    return lines, words


def cmd_ocr(src, lang="chi_sim+eng", region_raw=None):
    lang_requested = validate_lang(lang)
    image = load_rgb(src)
    source_width, source_height = image.size
    region = parse_region(region_raw, source_width, source_height)
    executable = find_tesseract()
    if not executable:
        return {
            "ok": False,
            "engineAvailable": False,
            "error": OCR_UNAVAILABLE,
        }

    offset_x, offset_y = (region[0], region[1]) if region else (0, 0)
    try:
        with tempfile.TemporaryDirectory(prefix="dsh-visual-ocr-") as temp_dir:
            input_path = os.path.join(temp_dir, "input.png")
            if region:
                x, y, region_width, region_height = region
                prepared = image.crop((x, y, x + region_width, y + region_height))
            else:
                prepared = image
            prepared.save(input_path, "PNG", compress_level=6)

            attempt = tesseract_attempt(
                executable,
                input_path,
                os.path.join(temp_dir, "ocr-requested"),
                lang_requested,
            )
            lang_used = lang_requested
            fallback = False
            if attempt.get("missing"):
                return {
                    "ok": False,
                    "engineAvailable": False,
                    "error": OCR_UNAVAILABLE,
                }
            if (
                not attempt["ok"]
                and lang_requested != "eng"
                and LANG_FAILURE_PATTERN.search(attempt.get("detail", ""))
            ):
                retry = tesseract_attempt(
                    executable,
                    input_path,
                    os.path.join(temp_dir, "ocr-fallback-eng"),
                    "eng",
                )
                if retry.get("missing"):
                    return {
                        "ok": False,
                        "engineAvailable": False,
                        "error": OCR_UNAVAILABLE,
                    }
                if retry["ok"]:
                    attempt = retry
                    lang_used = "eng"
                    fallback = True
                else:
                    detail = " ".join((retry.get("detail") or "").split())[:300]
                    raise ValueError(
                        f"tesseract 识别失败：请求语言 {lang_requested} 不可用，"
                        f"回退 eng 也失败{f'（{detail}）' if detail else ''}"
                    )
            if not attempt["ok"]:
                detail = " ".join((attempt.get("detail") or "").split())[:300]
                raise ValueError(f"tesseract 识别失败{f'：{detail}' if detail else ''}")

            lines, words = parse_tsv(attempt["tsv"], offset_x, offset_y)
            text = "\n".join(line["text"] for line in lines)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"OCR 执行失败：{exc}") from exc

    return {
        "ok": True,
        "engine": "tesseract",
        "enginePath": executable,
        "langRequested": lang_requested,
        "langUsed": lang_used,
        "fallback": fallback,
        "region": region,
        "sourceWidth": source_width,
        "sourceHeight": source_height,
        "bboxMode": "xywh",
        "coordinateSpace": "原图像素（左上原点，EXIF 方向已规范化；已加回 region 偏移）",
        "text": text,
        "lineCount": len(lines),
        "wordCount": len(words),
        "lines": lines,
        "words": words,
    }


def build_parser():
    parser = argparse.ArgumentParser(
        description="本地视觉辅助：grid 坐标网格 / rectify 透视拉正 / ocr 本地文字识别"
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    grid = subparsers.add_parser("grid", help="生成坐标网格图和单元格候选标注图")
    grid.add_argument("--input", required=True, dest="input_path")
    grid.add_argument("--grid-out", required=True, dest="grid_out")
    grid.add_argument("--cells-out", required=True, dest="cells_out")
    grid.add_argument("--cell-size", type=int, default=256, dest="cell_size")

    rectify = subparsers.add_parser("rectify", help="把四角透视区域拉正为矩形")
    rectify.add_argument("--input", required=True, dest="input_path")
    rectify.add_argument("--output", required=True, dest="output_path")
    rectify.add_argument(
        "--corners",
        required=True,
        help="JSON：[[x,y],[x,y],[x,y],[x,y]]，按 左上/右上/右下/左下",
    )
    rectify.add_argument("--enhance", choices=("0", "1"), default="1")
    rectify.add_argument("--width", type=int, default=None)
    rectify.add_argument("--height", type=int, default=None)

    ocr = subparsers.add_parser("ocr", help="调用本机 tesseract 输出 JSON；不可用时明确降级")
    ocr.add_argument("--input", required=True, dest="input_path")
    ocr.add_argument("--lang", default="chi_sim+eng")
    ocr.add_argument("--region", default=None, help="JSON：[x,y,w,h]")
    return parser


def main(argv=None):
    force_utf8()
    args = build_parser().parse_args(argv)
    try:
        if args.command == "grid":
            result = cmd_grid(
                args.input_path, args.grid_out, args.cells_out, args.cell_size
            )
        elif args.command == "rectify":
            result = cmd_rectify(
                args.input_path,
                args.output_path,
                args.corners,
                enhance=args.enhance != "0",
                width_arg=args.width,
                height_arg=args.height,
            )
        elif args.command == "ocr":
            result = cmd_ocr(args.input_path, args.lang, args.region)
        else:
            raise ValueError("command 只能是 grid / rectify / ocr")
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
