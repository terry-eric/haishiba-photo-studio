"""Export fixed-ratio raster crops and review sheets on the local device."""

import argparse
import io
import json
import math
import os
import re
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

from PIL import Image, ImageCms, ImageDraw, ImageOps


def ratio_argument(text):
    match = re.fullmatch(r"([1-9][0-9]{0,3}):([1-9][0-9]{0,3})", text)
    if not match:
        raise argparse.ArgumentTypeError("裁切比例請使用 1:1、4:5 或 16:9。")
    width, height = map(int, match.groups())
    divisor = math.gcd(width, height)
    return width // divisor, height // divisor


def prepare_photo(path, ratio, *, preserve_alpha=False):
    with Image.open(path) as source:
        # Some cameras store a secondary image in an otherwise normal .JPG.
        # Match the browser by cropping the primary image in these files.
        if source.format == "MPO" and path.suffix.lower() in {".jpg", ".jpeg"}:
            source.seek(0)
        elif source.format not in {"JPEG", "PNG", "WEBP", "AVIF"} or getattr(source, "is_animated", False):
            raise ValueError("只支援單張 JPG、PNG、WebP 或 AVIF。")
        with ImageOps.exif_transpose(source) as photo:
            width, height = photo.size
            unit = min(width // ratio[0], height // ratio[1])
            if not unit:
                raise ValueError("照片太小，無法以指定比例裁切。")
            crop_width, crop_height = ratio[0] * unit, ratio[1] * unit
            left, top = (width - crop_width) // 2, (height - crop_height) // 2
            crop = photo.crop((left, top, left + crop_width, top + crop_height))

    # Work in sRGB so every export and its matching preview use the same colors.
    profile = crop.info.get("icc_profile")
    alpha = crop.convert("RGBA").getchannel("A") if "A" in crop.getbands() or "transparency" in crop.info else None
    if profile:
        color = crop if crop.mode in {"RGB", "CMYK", "LAB", "L"} else crop.convert("RGB")
        rgb = ImageCms.profileToProfile(color, io.BytesIO(profile), "sRGB", outputMode="RGB")
    else:
        rgb = crop.convert("RGB")
    if alpha is not None:
        if preserve_alpha:
            rgb.putalpha(alpha)
        else:
            rgb = Image.composite(rgb, Image.new("RGB", rgb.size, "white"), alpha)
    return rgb


def review_sheet(photos, output):
    columns, tile, gutter, label = 4, 260, 12, 18
    rows = (len(photos) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * (tile + gutter) + gutter, rows * (tile + label + gutter) + gutter), "#f3f1eb")
    draw = ImageDraw.Draw(sheet)
    for index, (number, image) in enumerate(photos):
        x = gutter + (index % columns) * (tile + gutter)
        y = gutter + (index // columns) * (tile + label + gutter)
        sheet.paste(image, (x + (tile - image.width) // 2, y + (tile - image.height) // 2))
        draw.text((x, y + tile + 2), f"{number:02d}", fill="#17261f")
    sheet.save(output, quality=90)


def export_batch(files, output, ratio, image_format="png"):
    if output.exists() or output.is_symlink():
        raise ValueError(f"輸出資料夾已存在：{output}")
    if not output.parent.is_dir():
        raise ValueError(f"找不到輸出資料夾的上層目錄：{output.parent}")
    sources = [Path(os.path.abspath(file)) for file in files]
    if len(set(sources)) != len(sources):
        raise ValueError("來源照片重複。")

    srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    preview_page_size = 48
    page, entries = [], []
    with tempfile.TemporaryDirectory(prefix=".haishiba-crop-", dir=output.parent) as staging:
        directory = Path(staging) / "result"
        directory.mkdir()
        with ZipFile(directory / "Photos.zip", "w", compression=ZIP_STORED) as archive:
            for number, path in enumerate(sources, 1):
                try:
                    png = image_format == "png"
                    photo = prepare_photo(path, ratio, preserve_alpha=png)
                    suffix = "png" if png else "jpg"
                    filename = f"{number:02d}-{path.stem}.{suffix}"
                    with archive.open(filename, "w") as entry:
                        if png:
                            photo.save(entry, format="PNG", compress_level=0, icc_profile=srgb)
                        else:
                            photo.save(entry, format="JPEG", quality=95, icc_profile=srgb)
                    entries.append({"source": str(path), "file": filename, "width": photo.width, "height": photo.height})
                    photo.thumbnail((260, 260), Image.Resampling.LANCZOS)
                    if photo.mode == "RGBA":
                        backdrop = Image.new("RGB", photo.size, "white")
                        backdrop.paste(photo, mask=photo.getchannel("A"))
                        photo = backdrop
                    page.append((number, photo))
                except (OSError, ValueError, ImageCms.PyCMSError, Image.DecompressionBombError) as error:
                    raise ValueError(f"{path.name}：{error}") from error

                if len(page) == preview_page_size or number == len(sources):
                    start_page = (number - 1) // preview_page_size
                    name = "Preview.jpg" if not start_page else f"Preview-{start_page + 1:02d}.jpg"
                    review_sheet(page, directory / name)
                    page.clear()
        if output.exists() or output.is_symlink():
            raise ValueError(f"輸出資料夾已存在：{output}")
        directory.rename(output)
    return {"output": str(output), "archive": str(output / "Photos.zip"), "preview": str(output / "Preview.jpg"), "photos": entries}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ratio", type=ratio_argument, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--format", choices=("png", "jpeg"), default="png")
    parser.add_argument("files", nargs="+", type=Path)
    arguments = parser.parse_args()
    try:
        result = export_batch(arguments.files, arguments.output_dir.absolute(), arguments.ratio, arguments.format)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
