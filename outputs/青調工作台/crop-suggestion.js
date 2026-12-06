"use strict";

function analyzeCropPixels(pixels, width, height, frame, subject) {
  const stride = width + 1;
  const planes = Array.from({ length: 5 }, () => new Float64Array(stride * (height + 1)));
  const luma = (i) => .213 * pixels[i] + .715 * pixels[i + 1] + .072 * pixels[i + 2];
  const offset = (x, y) => 4 * (x + y * width);
  const radius = Math.ceil(Math.min(width, height) * .12);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = offset(x, y);
      const light = luma(i);
      const edge = Math.abs(light - luma(offset(Math.min(x + 1, width - 1), y))) +
        Math.abs(light - luma(offset(x, Math.min(y + 1, height - 1))));
      const spread = Math.max(...pixels.subarray(i, i + 3)) - Math.min(...pixels.subarray(i, i + 3));
      const detail = 0.04 + Math.min(1, edge / 100) + .20 * spread / 255;
      const subjectWeight = subject?.(x, y) ?? 0;
      const weight = detail + 1.3 * subjectWeight;
      const index = (y + 1) * stride + x + 1;
      // Continuity and depth: retain surrounding detail near the subject in several directions.
      const nearby = frame.guided && subject ? Math.max(
        subject(Math.max(0, x - radius), y), subject(Math.min(width - 1, x + radius), y),
        subject(x, Math.max(0, y - radius)), subject(x, Math.min(height - 1, y + radius)),
      ) : 0;
      const values = [weight, weight * (x + .5), weight * (y + .5), subjectWeight, detail * nearby * (1 - subjectWeight)];
      for (const [channel, plane] of planes.entries()) {
        plane[index] = values[channel] + plane[index - 1] + plane[index - stride] - plane[index - stride - 1];
      }
    }
  }

  function measure([left, top, right, bottom]) {
    const x0 = Math.round(left * width), x1 = Math.round(right * width);
    const y0 = Math.round(top * height), y1 = Math.round(bottom * height);
    if (x1 <= x0 || y1 <= y0) return null;
    const area = (x1 - x0) * (y1 - y0);
    if (!area) return null;
    const [weight, xWeight, yWeight, subject, context] = planes.map((plane) =>
      plane[y1 * stride + x1] - plane[y1 * stride + x0] - plane[y0 * stride + x1] + plane[y0 * stride + x0]);
    const x = (xWeight / weight - x0) / (x1 - x0);
    const y = (yWeight / weight - y0) / (y1 - y0);
    return { area, weight, subject, context, third: Math.min(Math.abs(y - 1/3), Math.abs(y - .5), Math.abs(y - 2/3)) +
      Math.min(Math.abs(x - 1/3), Math.abs(x - .5), Math.abs(x - 2/3)) };
  }

  const base = measure(frame.crop);
  if (!base || (frame.guided && base.subject < base.area * .006)) return null;
  const [left, top, right, bottom] = frame.crop;
  const maxWidth = Math.min(right - left, (bottom - top) * frame.ratio);
  const maxHeight = maxWidth / frame.ratio;
  let chosen = null;
  let best = .035;
  for (const scale of [1, .965, .925, .88]) {
    const w = maxWidth * scale, h = maxHeight * scale;
    for (const fx of [0, .25, .5, .75, 1]) {
      for (const fy of [0, .25, .5, .75, 1]) {
        const x = left + (right - left - w) * fx;
        const y = top + (bottom - top - h) * fy;
        const crop = [x, y, x + w, y + h];
        if (frame.protectedRegion?.some((value, i) => i < 2 ? crop[i] > value : crop[i] < value)) continue;
        const candidate = measure(crop);
        if (!candidate) continue;
        const area = candidate.area / base.area;
        const kept = candidate.weight / base.weight;
        if (area < .73 || kept < .84 || (base.subject > 6 && candidate.subject < base.subject * .985)) continue;
        const contextLoss = base.context > 1 ? 1 - candidate.context / base.context : 0;
        if (frame.guided && contextLoss > .12) continue;
        // Prefer cuts through quiet space, away from subject edges and strong detail.
        const border = frame.guided && measure([crop[0] + 1 / width, crop[1] + 1 / height, crop[2] - 1 / width, crop[3] - 1 / height]);
        const edgePenalty = frame.guided && border ? .03 * (candidate.weight - border.weight) / candidate.weight : 0;
        const score = kept - area + .09 * (base.third - candidate.third) - .21 * (1 - area) - .26 * contextLoss - edgePenalty;
        if (score > best) {
          best = score;
          chosen = frame.guided ? { crop, area, contextKept: base.context > 1 ? 1 - contextLoss : null } : crop;
        }
      }
    }
  }
  return chosen;
}

async function suggestCrop(source, rotation, crop, format, selection, options = {}) {
  const size = outputSize(source, rotation, FULL_CROP);
  const preview = options.preview ?? await photoGradePreview(source);
  const bitmap = await createImageBitmap(preview);
  const canvas = document.createElement("canvas");
  const scale = 100 / Math.max(size.width, size.height);
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  const { width, height } = canvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  try {
    context.translate(width / 2, height / 2);
    context.rotate(rotation * Math.PI / 2);
    const [w, h] = rotation % 2 ? [height, width] : [width, height];
    context.drawImage(bitmap, -w / 2, -h / 2, w, h);
  } finally {
    bitmap.close();
  }
  const pixels = context.getImageData(0, 0, width, height).data;
  const ratio = format === "free" ? (crop[2] - crop[0]) / (crop[3] - crop[1]) :
    format === "original" ? 1 : Number(format) * size.height / size.width;
  const sample = selectionSampler(selection);
  const subject = sample ? (x, y) => sample(rotatedPoint({
    x: (x + .5) / width, y: (y + .5) / height,
  }, (4 - rotation) % 4)) : null;
  const protectedRegion = selection?.region && rotatedCrop(selection.region, rotation);
  return analyzeCropPixels(pixels, width, height, { crop, ratio, protectedRegion, guided: options.guided }, subject);
}
