"use strict";

const MAX_COMPONENTS = 4;
const FULL_CROP = [0, 0, 1, 1];
const CURVE_DEFAULT = [0, 0.25, 0.5, 0.75, 1];
const EDIT_RANGES = {
  exposure: [-3, 3], contrast: [-100, 100], highlights: [-100, 100], shadows: [-100, 100],
  temperature: [-100, 100], tint: [-100, 100], saturation: [-100, 100], hue: [-180, 180],
};
const DEVELOP_PRESETS = {
  natural: { name: "柔和自然", values: { contrast: -10, shadows: 18, highlights: -14, saturation: 7 } },
  cool: { name: "清透冷調", values: { temperature: -18, contrast: 10, highlights: -13, saturation: 9 } },
  mono: { name: "黑白", values: { saturation: -100, contrast: 12, shadows: 8 } },
  snow: {
    name: "雪景清亮",
    values: { exposure: 0.35, contrast: -9, highlights: -37, shadows: 14, temperature: -5, saturation: -4 },
    curves: [[0, 0.26, 0.52, 0.77, 1]],
    hsl: {
      4: [0, -8, 10], // 青色
      5: [0, -14, 8], // 藍色
    },
  },
  japanese: {
    name: "日系柔霧",
    values: { exposure: 0.22, contrast: -24, highlights: -27, shadows: 24, temperature: -9, tint: -5, saturation: -16 },
    curves: [[0.025, 0.275, 0.52, 0.755, 0.975]],
    hsl: {
      1: [0, -12, 8], // 橙色
      3: [11, -21, 4], // 綠色
      4: [-5, -12, 9], // 青色
      5: [-7, -24, 12], // 藍色
    },
  },
  film: {
    name: "暖調底片",
    values: { exposure: 0.10, contrast: -3, highlights: -18, shadows: 4, temperature: 24, tint: 4, saturation: -12 },
    curves: [
      [0.06, 0.25, 0.49, 0.74, 0.965],
      [0, 0.24, 0.51, 0.77, 1],
      [0.008, 0.25, 0.50, 0.75, 0.99],
      [0.025, 0.27, 0.485, 0.715, 0.955],
    ],
    hsl: {
      1: [-3, -4, 5], // 橙色
      2: [-8, -16, 0], // 黃色
      3: [-15, -28, 0], // 綠色
      4: [-5, -16, 0], // 青色
      5: [-4, -24, -3], // 藍色
    },
  },
};

function freshDevelop(values = {}) {
  return {
    values: Object.fromEntries(Object.keys(EDIT_RANGES).map((key) => [key, values[key] ?? 0])),
    curves: Array.from({ length: 4 }, () => [...CURVE_DEFAULT]),
    hsl: Array.from({ length: 8 }, () => [0, 0, 0]),
  };
}

function freshComponent(mode = "add") {
  return {
    type: "rect", mode, region: null, feather: 16, color: null, tolerance: 27, colorFeather: 23,
    strokes: [], revision: 0,
  };
}

function rotatedPoint(point, rotation) {
  const { x, y } = point;
  switch (rotation) {
    case 1: return { x: 1 - y, y: x };
    case 2: return { x: 1 - x, y: 1 - y };
    case 3: return { x: y, y: 1 - x };
    default: return point;
  }
}

function bounds(a, b) {
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

function rotatedCrop(rect, amount) {
  return bounds(rotatedPoint({ x: rect[0], y: rect[1] }, amount),
    rotatedPoint({ x: rect[2], y: rect[3] }, amount));
}

function outputSize(source, rotation, crop) {
  const width = rotation % 2 ? source.height : source.width;
  const height = rotation % 2 ? source.width : source.height;
  return {
    width: Math.max(1, Math.round(width * (crop[2] - crop[0]))),
    height: Math.max(1, Math.round(height * (crop[3] - crop[1]))),
  };
}

function numberIn(value, limits, fallback) {
  return Number.isFinite(value) ? Math.max(limits[0], Math.min(limits[1], value)) : fallback;
}

function readDevelop(input) {
  const result = freshDevelop();
  for (const [key, limits] of Object.entries(EDIT_RANGES)) {
    result.values[key] = numberIn(input?.values?.[key], limits, 0);
  }
  for (let channel = 0; channel < 4; channel++) {
    result.curves[channel] = CURVE_DEFAULT.map((value, index) =>
      numberIn(input?.curves?.[channel]?.[index], [0, 1], value));
  }
  for (let band = 0; band < 8; band++) {
    result.hsl[band] = [0, 1, 2].map((index) => numberIn(input?.hsl?.[band]?.[index], [-100, 100], 0));
  }
  return result;
}

function readPoint(input) {
  return { x: numberIn(input?.x, [0, 1], 0), y: numberIn(input?.y, [0, 1], 0) };
}

function readComponent(input) {
  const result = freshComponent(["add", "subtract", "intersect"].includes(input?.mode) ? input.mode : "add");
  if (["rect", "ellipse", "linear", "light", "brush", "color", "ai-sky", "ai-subject", "ai-region"].includes(input?.type)) result.type = input.type;
  if (result.type === "light") {
    Object.assign(result, {
      lightSize: numberIn(input?.lightSize, [5, 150], 44),
      lightSpread: numberIn(input?.lightSpread, [15, 100], 68),
      lightAngle: numberIn(input?.lightAngle, [-180, 180], 35),
      lightDirection: numberIn(input?.lightDirection, [0, 100], 52),
    });
  }
  if (result.type.startsWith("ai-")) {
    const raster = readAiRaster(input.ai);
    if (raster) {
      result.ai = raster;
      if (input.rangeRecipe && typeof rangeEngine !== "undefined") {
        const recipe=rangeEngine.recipe(input.rangeRecipe);
        if (recipe) result.rangeRecipe=recipe;
      }
    }
    else result.type = "rect";
  }
  for (const key of ["feather", "tolerance", "colorFeather"]) {
    result[key] = numberIn(input?.[key], [0, 100], result[key]);
  }
  if (Array.isArray(input?.region) && input.region.length === 4 && input.region.every(Number.isFinite)) {
    result.region = input.region.map((value) => numberIn(value, [0, 1], 0));
  }
  if (Array.isArray(input?.color?.rgb) && input.color.rgb.length === 3) {
    result.color = { point: readPoint(input.color.point), rgb: input.color.rgb.map((value) => numberIn(value, [0, 1], 0)) };
  }
  if (Array.isArray(input?.strokes)) {
    result.strokes = input.strokes.slice(0, 3000).filter((stroke) => Array.isArray(stroke?.points) && stroke.points.length)
      .map((stroke) => ({
        size: numberIn(stroke.size, [0.02, 0.36], 0.12),
        erase: stroke.erase === true,
        points: stroke.points.slice(0, 5000).map(readPoint),
      }));
  }
  return result;
}

function readAiRaster(input) {
  if (!input) return null;
  const { width, height, data } = input;
  const validSize = Number.isInteger(width) && Number.isInteger(height) &&
    width > 0 && height > 0 && width <= 1024 && height <= 1024;
  if (!validSize || typeof data !== "string" || data.length !== 4 * Math.ceil(width * height / 3) ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  const scene = ["person", "animal", "vehicle", "water", "architecture", "trees", "mountain"].includes(input.scene) ? input.scene : null;
  return { width, height, data, scene, ...(input.subjectEdge === true ? {subjectEdge:true} : {}) };
}

function readLocalAdjustments(values) {
  return { ...readDevelop({ values }).values,
    denoise: numberIn(values?.denoise, [0, 100], 0),
    foliage: numberIn(values?.foliage, [0, 100], 0),
    sunset: numberIn(values?.sunset, [0, 100], 0),
    softLight: numberIn(values?.softLight, [-100, 100], 0) };
}

function readMask(input, id) {
  return {
    ...readComponent(input), id, lcFinish: input?.lcFinish || {},
    name: typeof input?.name === "string" && input.name.trim() ? input.name.trim().slice(0, 50) : `遮色片 ${id}`,
    enabled: input?.enabled !== false,
    opacity: numberIn(input?.opacity, [0, 100], 100),
    invert: input?.invert === true,
    aiGrade: input?.aiGrade === true,
    adjustments: readLocalAdjustments(input?.adjustments),
    extra: Array.isArray(input?.extra) ? input.extra.slice(0, MAX_COMPONENTS - 1).map(readComponent) : [],
  };
}

function readGradeRegions(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, MAX_MASKS).flatMap((region) => {
    const { role, name, reason, raster, adjustments } = region ?? {};
    const ai = readAiRaster(raster);
    if (!ai || !["subject", "region", "sky"].includes(role) || typeof name !== "string" || typeof reason !== "string") return [];
    return [{ role, name: name.slice(0, 30), reason: reason.slice(0, 120), raster: ai,
      adjustments: readLocalAdjustments(adjustments) }];
  });
}

function gradeMask(region, id) {
  return readMask({
    name: `AI｜${region.name}`,
    type: region.role === "region" ? "ai-region" : `ai-${region.role}`,
    ai: region.raster,
    adjustments: region.adjustments,
    aiGrade: true,
  }, id);
}

function readCrop(input) {
  if (!Array.isArray(input) || input.length !== 4 || !input.every(Number.isFinite)) return [...FULL_CROP];
  const cleaned = input.map((number) => numberIn(number, [0, 1], 0));
  return cleaned[2] - cleaned[0] >= 0.005 && cleaned[3] - cleaned[1] >= 0.005 ? cleaned : [...FULL_CROP];
}

function saveDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function readDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
