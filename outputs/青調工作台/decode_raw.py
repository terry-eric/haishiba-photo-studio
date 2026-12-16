"""Convert a camera RAW stream to oriented, linear, half-float RGB."""

from io import BytesIO
from pathlib import Path
import struct
import sys

runtime = Path(__file__).resolve().parents[2] / "work" / "qingtone-raw"
sys.path.insert(0, str(runtime))

import numpy as np
import rawpy
from thumbnail_raw import camera_preview


HEADROOM = 2.0
MAX_PIXELS = 64_000_000


def protect_highlights(raw, rgb, options):
    # Blend can lose the green channel in very bright clipped regions.
    # Use the alternative render only where it independently confirms near-white.
    r, g, b = rgb.transpose(2, 0, 1)
    if not np.any((r > 25500) & (b > 16500) & (g < np.minimum(r, b) * .86)):
        return
    alt = raw.postprocess(**options, highlight_mode=rawpy.HighlightMode.Clip)
    if np.count_nonzero((r > 25500) & (b > 16500) & (g < np.minimum(r, b) * .86)
                        & (alt[:, :, 1] > 28000) & (g < alt[:, :, 1] * .82)) < 24:
        return
    # Fade continuously across bright regions. A per-pixel magenta threshold
    # would leave islands of white in a sunset and colour seams around foliage.
    for y in range(0, len(rgb), 128):
        old = rgb[y:y+128]
        clipped = alt[y:y+128].astype(np.float32)
        gate = np.clip((clipped.min(axis=2) - 15500) / 14200, 0, 1)
        gate = gate * gate * (3 - 2 * gate)
        old[:] = np.rint(old + (clipped - old) * gate[:, :, None]).astype(np.uint16)


def decode(raw_bytes: bytes, destination: Path, include_preview: bool = False, protect: bool = False) -> None:
    with rawpy.imread(BytesIO(raw_bytes)) as raw:
        if raw.sizes.width * raw.sizes.height > MAX_PIXELS:
            raise ValueError("照片超過目前支援的 6400 萬像素。")
        preview = b""
        if include_preview:
            try:
                preview = camera_preview(raw)
            except (rawpy.LibRawError, OSError, ValueError):
                pass  # Some RAW formats omit an embedded preview.
        options = dict(
            use_camera_wb=True,
            output_color=rawpy.ColorSpace.sRGB,
            output_bps=16,
            gamma=(1, 1),
            no_auto_bright=True,
            exp_shift=1.0 / HEADROOM,
        )
        rgb = raw.postprocess(**options, highlight_mode=rawpy.HighlightMode.Blend)
        if protect:
            protect_highlights(raw, rgb, options)

    height, width, channels = rgb.shape
    if channels != 3 or width * height > MAX_PIXELS:
        raise ValueError("解碼後的照片尺寸或色彩格式不受支援。")

    scale = HEADROOM / 65535.0
    thumbnail = rgb[::12, ::12].astype(np.float32) * scale
    luminance = thumbnail @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    gain = float(np.clip(0.82 / max(0.30, np.quantile(luminance, 0.93)), 0.65, 2.5))

    with destination.open("xb") as output:
        output.write(struct.pack("<4sIIf", b"QTR2" if preview else b"QTR1", width, height, gain))
        for y in range(0, height, 128):
            rows = rgb[y:y + 128].astype(np.float32) * scale
            output.write(rows.astype("<f2").tobytes())
        output.write(preview)


if __name__ == "__main__":
    try:
        decode(sys.stdin.buffer.read(), Path(sys.argv[1]), "--camera-preview" in sys.argv[2:], "--protect" in sys.argv[2:])
    except rawpy.LibRawError:
        print("LibRaw 無法開啟這個相機的 RAW 檔，或檔案內容不完整。", file=sys.stderr)
        sys.exit(2)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
