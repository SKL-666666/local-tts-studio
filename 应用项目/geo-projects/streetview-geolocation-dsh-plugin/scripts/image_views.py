#!/usr/bin/env python3
"""本地图片检视：重叠裁切、放大、增强与多候选拼图。不联网，不上传。"""
import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps


def load_rgb(path):
    image = Image.open(path)
    image.load()
    image = ImageOps.exif_transpose(image)
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, "white")
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return image.convert("RGB")


def resized_crop(image, box, target, enhance=False):
    width, height = image.size
    x0, y0, x1, y1 = box
    left = max(0, min(width - 2, int(round(x0 * width))))
    top = max(0, min(height - 2, int(round(y0 * height))))
    right = max(left + 1, min(width, int(round(x1 * width))))
    bottom = max(top + 1, min(height, int(round(y1 * height))))
    crop = image.crop((left, top, right, bottom))
    scale = min(8.0, max(1.0, float(target) / max(crop.size)))
    if scale > 1.001:
        crop = crop.resize(
            (max(1, int(round(crop.width * scale))), max(1, int(round(crop.height * scale)))),
            Image.Resampling.LANCZOS,
        )
    if enhance:
        gray = ImageOps.autocontrast(ImageOps.grayscale(crop), cutoff=1)
        crop = ImageEnhance.Contrast(gray.convert("RGB")).enhance(1.18)
        crop = ImageEnhance.Sharpness(crop).enhance(1.25)
    return crop


def save_png(image, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.save(path, "PNG", compress_level=6)


def cmd_auto(src, out_dir, prefix, target):
    image = load_rgb(src)
    os.makedirs(out_dir, exist_ok=True)
    safe_prefix = "".join(c if c.isalnum() or c in "-_" else "-" for c in prefix)[:90] or "view"
    regions = [
        ("左上", "tl", (0.0, 0.0, 0.55, 0.55)),
        ("右上", "tr", (0.45, 0.0, 1.0, 0.55)),
        ("左下", "bl", (0.0, 0.45, 0.55, 1.0)),
        ("右下", "br", (0.45, 0.45, 1.0, 1.0)),
        ("中心", "center", (0.25, 0.25, 0.75, 0.75)),
    ]
    files = []
    for label, tag, box in regions:
        crop = resized_crop(image, box, target)
        out = os.path.join(out_dir, f"{safe_prefix}-{tag}.png")
        save_png(crop, out)
        files.append({"label": label, "path": out, "width": crop.width, "height": crop.height})
    return {
        "ok": True,
        "source": os.path.abspath(src),
        "sourceWidth": image.width,
        "sourceHeight": image.height,
        "target": target,
        "files": files,
    }


def cmd_crop(src, out_file, x0, y0, x1, y1, target, enhance):
    values = [float(v) for v in (x0, y0, x1, y1)]
    if not all(0.0 <= v <= 1.0 for v in values) or values[0] >= values[2] or values[1] >= values[3]:
        raise ValueError("裁切框需满足 0≤x0<x1≤1、0≤y0<y1≤1")
    image = load_rgb(src)
    crop = resized_crop(image, tuple(values), target, enhance == "1")
    save_png(crop, out_file)
    return {
        "ok": True,
        "source": os.path.abspath(src),
        "files": [{"label": "局部", "path": os.path.abspath(out_file), "width": crop.width, "height": crop.height}],
        "enhance": enhance == "1",
        "box": values,
    }


def font_for(size):
    for name in ("arialbd.ttf", "DejaVuSans-Bold.ttf", "msyhbd.ttc"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def cmd_montage(out_file, labels, paths, cell):
    if len(paths) < 2 or len(paths) != len(labels) or len(paths) > 4:
        raise ValueError("拼图需要 2–4 张图片与等量的 A/B/C/D 标签")
    cell = max(160, min(1200, int(cell)))
    header = 38
    columns = 2 if len(paths) > 1 else 1
    rows = int(math.ceil(len(paths) / columns))
    sheet = Image.new("RGB", (columns * cell, rows * (cell + header)), (245, 247, 250))
    draw = ImageDraw.Draw(sheet)
    font = font_for(24)
    for index, (label, path) in enumerate(zip(labels, paths)):
        image = load_rgb(path)
        image.thumbnail((cell - 8, cell - 8), Image.Resampling.LANCZOS)
        col, row = index % columns, index // columns
        x = col * cell + (cell - image.width) // 2
        y = row * (cell + header) + header + (cell - image.height) // 2
        sheet.paste(image, (x, y))
        draw.text((col * cell + 12, row * (cell + header) + 6), str(label)[:28], fill=(20, 30, 45), font=font)
    os.makedirs(os.path.dirname(os.path.abspath(out_file)), exist_ok=True)
    sheet.save(out_file, "PNG", compress_level=6)
    return {"ok": True, "file": os.path.abspath(out_file), "width": sheet.width, "height": sheet.height, "labels": labels}


def main(argv):
    mode = argv[1]
    if mode == "auto":
        result = cmd_auto(argv[2], argv[3], argv[4], int(argv[5]))
    elif mode == "crop":
        result = cmd_crop(argv[2], argv[3], argv[4], argv[5], argv[6], argv[7], int(argv[8]), argv[9])
    elif mode == "montage":
        result = cmd_montage(argv[2], json.loads(argv[3]), json.loads(argv[4]), int(argv[5]))
    else:
        raise ValueError("mode 只能是 auto / crop / montage")
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main(sys.argv)
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
