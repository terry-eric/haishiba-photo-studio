"use strict";

const RAW_EXTENSION = /\.(3fr|arw|cr2|cr3|crw|dng|erf|iiq|kdc|mef|mos|mrw|nef|nrw|orf|pef|raf|raw|rw2|rwl|sr2|srf|srw|x3f)$/i;
const sceneStyles = {
  snow: ["雪景", "snow"],
  water: ["水景", "cool"],
  portrait: ["人像", "japanese"],
  garden: ["森林或綠景", "japanese"],
  warm: ["夕陽或暖光", "film"],
  neutral: ["一般場景"],
  uncertain: ["場景不明確"],
  unavailable: ["辨識暫不可用"],
};

function isRawName(name) {
  return RAW_EXTENSION.test(name || "");
}

function decodePhotoSource(file,protect=true) {
  return isRawName(file.name) ? loadRawPhoto(file,protect) : createImageBitmap(file, { imageOrientation: "from-image" });
}

async function loadRawPhoto(file,protect=true) {
  if (location.protocol === "file:") throw new Error("請在 Codex 的本機預覽開啟工作台以讀取 RAW。");
  const response = await fetch("./raw/decode", {
    method: "POST", body: file, headers: { "X-Qingtone-Raw-Preview": "1", "X-Raw-Protect":protect?"1":"0" },
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "本機 RAW 解碼失敗。");
  }
  const data = await response.arrayBuffer();
  if (data.byteLength < 16) throw new Error("解碼器傳回的 RAW 像素資料不完整。");
  const header = new DataView(data);
  const width = header.getUint32(4, true);
  const height = header.getUint32(8, true);
  const gain = header.getFloat32(12, true);
  const version = header.getUint32(0, false);
  const pixelEnd = 16 + width * height * 6;
  const previewLength = data.byteLength - pixelEnd;
  const validPreview = version === 0x51545232 && previewLength > 0 && previewLength <= 800_000;
  if (!(validPreview || (version === 0x51545231 && previewLength === 0)) || !width || !height ||
    width * height > 64_000_000 ||
    !Number.isFinite(gain) || gain <= 0) {
    throw new Error("解碼器傳回的 RAW 像素資料格式不正確。");
  }
  return {
    raw: true, protect, pixels: new Uint16Array(data, 16, width * height * 3), width, height, gain,
    cameraPreview: validPreview ? new Blob([new Uint8Array(data, pixelEnd)], { type: "image/jpeg" }) : null,
  };
}

function unpackHalfWord(word) {
  const exponent = (word >> 10) & 31;
  const mantissa = word & 1023;
  const magnitude = exponent ? Math.pow(2, exponent - 15) * (1 + mantissa / 1024) :
    Math.pow(2, -24) * mantissa;
  return word & 0x8000 ? -magnitude : magnitude;
}

const halfTable = (() => {
  let table;
  return (word) => {
    if (!table) table = Float32Array.from({ length: 65536 }, (_, code) => unpackHalfWord(code));
    return table[word];
  };
})();

function rawDisplayScale(peak) {
  const shoulder = 0.72;
  if (peak <= shoulder) return 1;
  return (shoulder + (1 - shoulder) * (1 - Math.exp(-(peak - shoulder) / (1 - shoulder)))) / peak;
}

function srgbEncode(value) {
  value = Math.max(0, Math.min(1, value));
  return value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}

function estimateRawTone(source) {
  if (!source?.raw) throw new Error("智慧選風格請選擇 RAW 照片。");
  const { width, height, pixels, gain } = source;
  const columns = Math.min(width, 160);
  const rows = Math.min(height, 160);
  const lightness = new Float32Array(columns * rows);
  const peaks = new Float32Array(lightness.length);
  let index = 0;
  for (let y = 0; y < rows; y++) {
    const row = Math.floor((y + 0.5) * height / rows) * width;
    for (let x = 0; x < columns; x++) {
      const offset = (row + Math.floor((x + 0.5) * width / columns)) * 3;
      const r = halfTable(pixels[offset]) * gain;
      const g = halfTable(pixels[offset + 1]) * gain;
      const b = halfTable(pixels[offset + 2]) * gain;
      lightness[index] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      peaks[index] = Math.max(r, g, b);
      index++;
    }
  }
  lightness.sort();
  peaks.sort();
  const at = (values, percentile) => values[Math.round((values.length - 1) * percentile)];
  const dark = at(lightness, 0.25);
  const middle = at(lightness, 0.50);
  const bright = at(lightness, 0.85);
  if (bright < 0.002) return { exposure: 0, highlights: 0, shadows: 0, contrast: 0 };
  const peak = at(peaks, 0.98);
  // Use midtones for exposure and a high RGB percentile to leave room for colored highlights.
  const middleTarget = 0.23 + 0.20 * numberIn((middle - 0.18) / 0.35, [0, 1], 0);
  const liftLimit = 0.65 + 0.95 * numberIn((bright - 0.045) / 0.075, [0, 1], 0);
  const middleEV = Math.log2(middleTarget / Math.max(0.035, middle));
  const highlightEV = Math.log2(0.88 / Math.max(0.05, peak)) + 0.35;
  const exposure = Math.round(20 * numberIn(Math.min(middleEV, highlightEV), [-1.25, liftLimit], 0)) / 20;
  const exposureScale = 2 ** exposure;
  const adjustedPeak = Math.max(0.72, peak * exposureScale);
  const spread = (bright - dark) * exposureScale;
  return {
    exposure,
    highlights: -Math.round(75 * numberIn(Math.log2(adjustedPeak / 0.72), [0, 0.64], 0)),
    shadows: Math.round(28 * numberIn((0.12 - dark * exposureScale) / 0.09, [0, 1], 0)),
    contrast: Math.round(12 * numberIn(1 - spread / 0.26, [0, 1], 0) -
      6 * numberIn((spread - 0.45) / 0.32, [0, 1], 0)),
  };
}

function rawDisplayPixel(source, x, y) {
  const offset = (y * source.width + x) * 3;
  const r = halfTable(source.pixels[offset]) * source.gain;
  const g = halfTable(source.pixels[offset + 1]) * source.gain;
  const b = halfTable(source.pixels[offset + 2]) * source.gain;
  const scale = rawDisplayScale(Math.max(r, g, b));
  return [srgbEncode(r * scale), srgbEncode(g * scale), srgbEncode(b * scale)];
}

function createRawAiProxy(source) {
  if (!source.aiProxy) source.aiProxy = (async () => {
    const reduction = Math.min(1, 1024 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * reduction));
    canvas.height = Math.max(1, Math.round(source.height * reduction));
    const context = canvas.getContext("2d");
    const data = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) {
      const sy = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / canvas.height));
      for (let x = 0; x < canvas.width; x++) {
        const sx = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / canvas.width));
        const [r, g, b] = rawDisplayPixel(source, sx, sy);
        const index = (y * canvas.width + x) * 4;
        data.data[index] = r * 255;
        data.data[index + 1] = g * 255;
        data.data[index + 2] = b * 255;
        data.data[index + 3] = 255;
      }
    }
    context.putImageData(data, 0, 0);
    const proxy = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!proxy) throw new Error("無法產生供 AI 選取使用的預覽。");
    return proxy;
  })().catch((error) => { source.aiProxy = null; throw error; });
  return source.aiProxy;
}

function styleForScene(scene, tone, preferredStyle) {
  const [sceneName, key] = Object.hasOwn(sceneStyles, scene) ? sceneStyles[scene] : sceneStyles.unavailable;
  const style = DEVELOP_PRESETS[preferredStyle ?? key];
  const develop = style ? readDevelop(style) : freshDevelop(tone ?? {});
  if (style && tone) {
    const exposure = tone.exposure + develop.values.exposure * 0.25;
    develop.values.exposure = Math.round(20 * numberIn(exposure, EDIT_RANGES.exposure, 0)) / 20;
    develop.values.highlights = Math.min(tone.highlights, develop.values.highlights);
    develop.values.shadows = Math.max(tone.shadows, develop.values.shadows);
    develop.values.contrast = numberIn(tone.contrast + develop.values.contrast, [-35, 25], 0);
  }
  return { develop, sceneName, styleName: style?.name ?? (tone ? "自動校正" : "保留全圖色調"), preserveGlobal: !style && !tone };
}
