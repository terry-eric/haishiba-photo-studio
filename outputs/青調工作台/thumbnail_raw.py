"""Extract and orient a small camera thumbnail for the local photo library."""

from io import BytesIO
from pathlib import Path
import sys

from PIL import Image, ImageOps

runtime = Path(__file__).resolve().parents[2] / "work" / "qingtone-raw"
sys.path.insert(0, str(runtime))

import rawpy


def camera_preview(raw):
    flip = raw.sizes.flip
    thumbnail = raw.extract_thumb()
    if thumbnail.format == rawpy.ThumbFormat.JPEG:
        photo = Image.open(BytesIO(thumbnail.data))
    else:
        photo = Image.fromarray(thumbnail.data)

    if photo.getexif().get(274, 1) != 1:
        photo = ImageOps.exif_transpose(photo)
    elif flip == 3 or photo.width > photo.height:
        orientation = {3: Image.Transpose.ROTATE_180, 5: Image.Transpose.ROTATE_90, 6: Image.Transpose.ROTATE_270}
        if flip in orientation:
            photo = photo.transpose(orientation[flip])

    photo.thumbnail((320, 320), Image.Resampling.LANCZOS)
    output = BytesIO()
    photo.convert("RGB").save(output, format="JPEG", quality=82)
    return output.getvalue()


if __name__ == "__main__":
    with Path(sys.argv[1]).open("rb") as source, rawpy.imread(source) as raw:
        sys.stdout.buffer.write(camera_preview(raw))
