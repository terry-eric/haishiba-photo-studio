"use strict";

// Each layer uses 20 vec4 uniforms (four components + local controls).
const MAX_MASKS = (() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  const vectors = gl?.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) ?? 0;
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return vectors >= 352 ? 16 : 8;
})();
const COMPONENT_SLOTS = MAX_MASKS * MAX_COMPONENTS;
const SHAPE_CODE = { rect: 1, ellipse: 2, linear: 3, brush: 4, color: 5, light: 6, "ai-sky": 4, "ai-subject": 4, "ai-region": 4 };
const vertexSource = `#version 300 es
out vec2 uv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
  uv = vec2(corner.x, 1.0 - corner.y);
}`;

const fragmentSource = `#version 300 es
precision highp float;
precision highp sampler2DArray;
const int LIMIT = ${MAX_MASKS};
const int PARTS = ${MAX_COMPONENTS};
const int SLOTS = ${COMPONENT_SLOTS};
in vec2 uv;
out vec4 pixel;
uniform sampler2D photo;
uniform sampler2DArray brushes;
uniform int count, viewMode, overlayIndex, compareIndex;
uniform int rotation;
uniform bool rawSource;
uniform float aspect, split, rawGain;
uniform vec4 crop;
uniform vec4 shape[SLOTS], geometry[SLOTS], colorKey[SLOTS];
uniform vec4 lightShape[SLOTS];
uniform vec4 maskProps[LIMIT], tone[LIMIT], colorEdit[LIMIT], localEffects[LIMIT];
uniform vec4 globalTone, globalColor, curveMid[4], curveEnd;
uniform vec3 hueBands[8];

vec3 linearize(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

vec2 sourcePoint(vec2 displayPoint) {
  vec2 point = mix(crop.xy, crop.zw, displayPoint);
  if (rotation == 1) return vec2(point.y, 1.0 - point.x);
  if (rotation == 2) return 1.0 - point;
  if (rotation == 3) return vec2(1.0 - point.y, point.x);
  return point;
}

// Joint upsampling at the actual render point. Use the ungraded source,
// including RAW presentation, to resolve sub-texel edges in new AI masks.
vec3 rawPresentation(vec3 value);
vec3 guideAt(vec2 p) {
  vec3 inputColor = textureLod(photo,p,0.0).rgb;
  return rawSource ? encode(rawPresentation(inputColor * rawGain)) : inputColor;
}
float subjectEdge(int slot, vec2 p, vec3 base, float a) {
  if (a < .004 || a > .996) return a;
  vec2 stepUV = 1.0 / vec2(textureSize(brushes,0).xy);
  float fg = 10.0, bg = 10.0;
  for (int j=0; j<8; ++j) {
    int k = j < 4 ? j : j+1;
    vec2 dir = vec2(float(k%3-1),float(k/3-1));
    vec2 q = p + dir * stepUV * 1.55;
    float other = textureLod(brushes,vec3(q,float(slot)),0.0).r;
    if (other > .13 && other < .87) continue;
    vec3 diff = guideAt(q)-base;
    float d = dot(diff,diff);
    if (other < .13) bg=min(bg,d);
    else fg=min(fg,d);
  }
  if (max(fg,bg)>3.0) return a;
  float evidence=(bg-fg)/(fg+bg+.008);
  float confidence=smoothstep(.18,.80,abs(evidence))*(1.0-smoothstep(.02,.10,min(fg,bg)));
  // A partial pixel may be hair or a narrow highlight. Only grow a
  // foreground core when the original mask already supports it.
  float target = evidence < 0.0 ? 0.0 : 1.0;
  float strength = evidence < 0.0 ? .94 : .82*smoothstep(.12,.55,a);
  return mix(a,target,confidence*strength);
}
float coverage(int i, vec2 uv, vec3 base) {
  vec4 data = shape[i];
  vec4 g = geometry[i];
  float w = 0.0;
  if (data.x == 1.0 || data.x == 2.0) {
    vec2 center = (g.xy + g.zw) * 0.5;
    vec2 size = abs(g.zw - g.xy) * 0.5;
    if (min(size.x, size.y) < 0.001) return 0.0;
    vec2 fromCenter = abs(uv - center) / size;
    float d = data.x == 1.0 ? max(fromCenter.x, fromCenter.y) : length(fromCenter);
    float feather = max(0.002, data.z);
    w = 1.0 - smoothstep(1.0 - feather, 1.0 + feather * 0.2, d);
  } else if (data.x == 3.0) {
    vec2 metric = vec2(aspect, 1.0);
    vec2 axis = (g.zw - g.xy) * metric;
    if (length(axis) < 0.001) return 0.0;
    float along = clamp(dot((uv - g.xy) * metric, axis) / dot(axis, axis), 0.0, 1.0);
    w = 1.0 - mix(along, smoothstep(0.0, 1.0, along), data.z);
  } else if (data.x == 4.0) {
    w = texture(brushes, vec3(uv, float(i))).r;
    if (g.x < 0.0) w = subjectEdge(i,uv,base,w);
  } else if (data.x == 5.0 && colorKey[i].w >= 0.0) {
    w = 1.0;
  } else if (data.x == 6.0) {
    vec4 light = lightShape[i];
    vec2 axis = vec2(cos(light.z), sin(light.z));
    vec2 delta = (uv - g.xy) * vec2(aspect, 1.0) / light.x;
    float along = dot(delta, axis);
    along *= mix(1.0, along >= 0.0 ? 0.62 : 2.2, light.w);
    float across = dot(delta, vec2(-axis.y, axis.x)) / light.y;
    w = 1.0 - smoothstep(1.0 - data.z, 1.001, length(vec2(along, across)));
  }
  if (colorKey[i].w >= 0.0) {
    float d = distance(base, colorKey[i].rgb);
    w *= 1.0 - smoothstep(max(0.0, colorKey[i].w - data.w), colorKey[i].w + max(0.004, data.w), d);
  }
  return w;
}

float maskCoverage(int index, vec2 point, vec3 base) {
  vec4 props = maskProps[index];
  float amount = 0.0;
  bool hasShape = false;
  for (int part = 0; part < PARTS; part++) {
    if (float(part) >= props.y) break;
    int slot = index * PARTS + part;
    if (shape[slot].x == 0.0) continue;
    float weight = coverage(slot, point, base);
    float mode = shape[slot].y;
    if (mode == 0.0) amount = amount + weight * (1.0 - amount);
    if (mode == 1.0) amount *= 1.0 - weight;
    if (mode == 2.0) amount *= weight;
    hasShape = true;
  }
  if (!hasShape) return 0.0;
  return props.z > 0.0 ? 1.0 - amount : amount;
}

vec3 grade(vec3 c, vec4 t, vec4 adjustment) {
  c *= exp2(t.x);
  c *= exp2(vec3(0.42 * adjustment.x + 0.13 * adjustment.y, -0.24 * adjustment.y,
                  -0.52 * adjustment.x + 0.13 * adjustment.y));
  float light = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float bright = smoothstep(0.2, 1.0, light);
  float dark = 1.0 - smoothstep(0.01, 0.58, light);
  c *= exp2(t.z * bright * 0.9 + t.w * dark * 0.9);
  c = max(vec3(0.0), (c - 0.18) * exp2(t.y) + 0.18);
  const vec3 axis = vec3(0.5773503);
  c = c * cos(adjustment.w) + cross(axis, c) * sin(adjustment.w)
    + axis * dot(axis, c) * (1.0 - cos(adjustment.w));
  light = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(vec3(light), c, 1.0 + adjustment.z);
}

float curveValue(int channel, float value) {
  float position = clamp(value, 0.0, 1.0) * 4.0;
  int index = min(3, int(position));
  vec4 points = curveMid[channel];
  float nextPoint = index == 3 ? curveEnd[channel] : points[index + 1];
  return mix(points[index], nextPoint, position - float(index));
}

vec3 hslFromRGB(vec3 c) {
  float hi = max(max(c.r, c.g), c.b);
  float lo = min(min(c.r, c.g), c.b);
  float span = hi - lo;
  float light = (hi + lo) * 0.5;
  if (span < 0.0001) return vec3(0.0, 0.0, light);
  float hue = hi == c.r ? (c.g - c.b) / span
    : hi == c.g ? 2.0 + (c.b - c.r) / span : 4.0 + (c.r - c.g) / span;
  return vec3(fract(hue / 6.0), span / max(0.0001, 1.0 - abs(2.0 * light - 1.0)), light);
}

vec3 rgbFromHSL(vec3 color) {
  vec3 wave = abs(fract(color.x + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  vec3 channels = clamp(wave - 1.0, 0.0, 1.0) - 0.5;
  return color.z + (1.0 - abs(2.0 * color.z - 1.0)) * color.y * channels;
}

vec3 rawPresentation(vec3 value) {
  value = max(value, vec3(0.0));
  float peak = max(max(value.r, value.g), value.b);
  const float shoulder = 0.72;
  if (peak <= shoulder) return value;
  float mapped = shoulder + (1.0 - shoulder) * (1.0 - exp(-(peak - shoulder) / (1.0 - shoulder)));
  return value * (mapped / peak);
}

vec3 displayGrade(vec3 linearColor) {
  vec3 colored = encode(linearColor);
  colored = vec3(curveValue(0, colored.r), curveValue(0, colored.g), curveValue(0, colored.b));
  colored = vec3(curveValue(1, colored.r), curveValue(2, colored.g), curveValue(3, colored.b));
  vec3 parts = hslFromRGB(colored);
  const float centers[8] = float[8](0.0, 0.0833, 0.1667, 0.3333, 0.5000, 0.6389, 0.7500, 0.8750);
  vec3 change = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float d = abs(parts.x - centers[i]);
    float weight = (1.0 - smoothstep(0.01, 0.12, min(d, 1.0 - d))) * smoothstep(0.03, 0.22, parts.y);
    change += weight * hueBands[i];
  }
  parts.x = fract(parts.x + change.x * 0.17);
  parts.y = clamp(parts.y * (1.0 + change.y), 0.0, 1.0);
  parts.z = clamp(parts.z + change.z * 0.35, 0.0, 1.0);
  return linearize(rgbFromHSL(parts));
}

// Edge-aware chroma and luminance filtering in source pixels. The original
// reference remains untouched for the comparison divider and mask selection.
vec3 cleanRegion(vec3 src,vec2 pos,float strength){
  const vec3 yAxis=vec3(0.2126,0.7152,0.0722);
  vec2 stepUV=1.0/vec2(textureSize(photo,0));
  vec3 center=sqrt(max(src,vec3(0.0)));
  float y=dot(center,yAxis);
  vec3 sum=center;
  float total=1.0;
  float range=0.018+strength*0.025;
  for(int j=-2;j<=2;j++)for(int i=-2;i<=2;i++){
    if((i==0&&j==0)||i*i+j*j>5)continue;
    vec3 s=textureLod(photo,pos+vec2(float(i),float(j))*stepUV,0.0).rgb;
    vec3 v=sqrt(max(rawSource?s*rawGain:linearize(s),vec3(0.0)));
    vec3 diff=v-center;
    float dy=dot(diff,yAxis);
    float w=exp(-0.21*float(i*i+j*j)-dy*dy/(range*range)-dot(diff,diff)*37.0);
    sum+=v*w;total+=w;
  }
  vec3 diff=sum/total-center;
  float smoothArea=smoothstep(2.1,6.7,total);
  float rate=strength*(0.42+0.58*smoothArea);
  vec3 result=max(vec3(0.0),center+rate*(diff-vec3(dot(diff,yAxis))*(0.68-0.31*smoothArea)));
  return result*result;
}

void main() {
  vec2 point = sourcePoint(uv);
  vec4 inputPixel = texture(photo, point);
  vec3 sourceLinear = rawSource ? inputPixel.rgb * rawGain : linearize(inputPixel.rgb);
  vec3 reference = rawSource ? encode(rawPresentation(sourceLinear)) : inputPixel.rgb;
  bool before = viewMode == 2 && uv.x < split;
  if (viewMode == 0 || (before && compareIndex < 0)) {
    pixel = vec4(reference, inputPixel.a);
    return;
  }
  float nr=0.0;
  for(int i=0;i<LIMIT;i++){
    if(i>=count)break;
    if(maskProps[i].w<=0.0||maskProps[i].x<=0.0||(before&&i==compareIndex))continue;
    nr=max(nr,maskProps[i].x*maskProps[i].w*maskCoverage(i,point,reference));
  }
  if(nr>0.001)sourceLinear=cleanRegion(sourceLinear,point,nr);
  vec3 corrected = grade(sourceLinear, globalTone, globalColor);
  if (!rawSource) corrected = displayGrade(corrected);
  float overlay = 0.0;
  vec4 effects = vec4(0.0);
  for (int i = 0; i < LIMIT; i++) {
    if (i >= count) break;
    if (before && i == compareIndex) continue;
    float strength = maskProps[i].x;
    if (strength == 0.0 && i != overlayIndex) continue;
    float selected = maskCoverage(i, point, reference);
    if (viewMode == 3 && i == overlayIndex) { pixel = vec4(vec3(selected*strength),1.0); return; } if (i == overlayIndex) overlay = selected;
    float amount = selected * strength;
    effects += amount * localEffects[i];
    if (amount > 0.0) corrected = mix(corrected, grade(corrected, tone[i], colorEdit[i]), amount);
  }
  if (rawSource) corrected = displayGrade(rawPresentation(corrected));
  // Mix local colors in display space after RAW roll-off, then finish with soft light.
  vec3 result = encode(corrected);
  effects = min(effects, vec4(1.0));
  if (effects.x + effects.y > 0.0) {
    vec3 hsl = hslFromRGB(result);
    float h = hsl.x * 360.0;
    float chroma = smoothstep(0.05, 0.23, hsl.y);
    float leaves = effects.x * chroma * smoothstep(43.0, 62.0, h) * (1.0 - smoothstep(127.0, 160.0, h));
    float yellow = 1.0 - smoothstep(62.0, 96.0, h);
    float warm = effects.y * chroma * (1.0 - smoothstep(24.0, 42.0, abs(mod(h + 160.0, 360.0) - 180.0)));
    hsl.x = fract(hsl.x + (leaves * yellow * 21.0 - warm * smoothstep(28.0, 55.0, h) * step(h, 60.0) * 5.0) / 360.0);
    hsl.y = clamp(hsl.y * (1.0 + leaves * mix(0.32, -0.28, yellow) + warm * 0.46 * (1.0 - hsl.y)), 0.0, 1.0);
    result = rgbFromHSL(hsl);
  }
  if (effects.z > 0.0) result = mix(result, result * result, effects.z);
  if (effects.w > 0.0) {
    vec3 lift = mix(((16.0 * result - 12.0) * result + 4.0) * result, sqrt(result), step(vec3(0.25), result));
    result = mix(result, lift, effects.w);
  }
  pixel = vec4(mix(result, vec3(1.0, 0.30, 0.34), overlay * 0.52), inputPixel.a);
}`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const description = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(description);
  }
  return shader;
}

function createProgram(gl) {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const description = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(description);
  }
  return program;
}

class PhotoRenderer {
  constructor(canvas, alpha = true) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", { alpha, antialias: false, preserveDrawingBuffer: true });
    const gl = this.gl;
    if (!gl) throw new Error("這個瀏覽器沒有啟用 WebGL 2。");
    this.textureLimit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.viewportLimit = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    this.program = createProgram(gl);
    gl.useProgram(this.program);
    this.uniforms = {};
    const names = ["photo", "brushes", "count", "viewMode", "overlayIndex", "compareIndex", "aspect", "split", "rawSource", "rawGain",
      "crop", "rotation", "shape[0]", "geometry[0]", "colorKey[0]", "lightShape[0]", "maskProps[0]",
      "tone[0]", "colorEdit[0]", "localEffects[0]", "globalTone", "globalColor", "curveMid[0]", "curveEnd", "hueBands[0]"];
    for (const name of names) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.photo = gl.createTexture();
    this.brushes = gl.createTexture();
    this.brushCanvas = document.createElement("canvas");
    this.brushContext = this.brushCanvas.getContext("2d", { willReadFrequently: true });
    this.brushLayers = new Array(COMPONENT_SLOTS);
    gl.uniform1i(this.uniforms.photo, 0);
    gl.uniform1i(this.uniforms.brushes, 1);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
    this.bindFiltered(gl.TEXTURE_2D, this.photo);
    gl.activeTexture(gl.TEXTURE1);
    this.bindFiltered(gl.TEXTURE_2D_ARRAY, this.brushes);
  }

  bindFiltered(target, texture) {
    const gl = this.gl;
    gl.bindTexture(target, texture);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  setSource(source) {
    const gl = this.gl;
    if (Math.max(source.width, source.height) > this.textureLimit) {
      throw new Error(`這台裝置的單邊照片尺寸上限為 ${this.textureLimit} 像素。`);
    }
    this.aspect = source.width / source.height;
    gl.activeTexture(gl.TEXTURE0);
    if (source.raw) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, source.width, source.height, 0, gl.RGB, gl.HALF_FLOAT, source.pixels);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
    if (gl.getError() !== gl.NO_ERROR) throw new Error("瀏覽器無法載入這張照片的完整像素資料。");
    this.raw = Boolean(source.raw);
    this.rawGain = source.gain ?? 1;
    const scale = Math.min(1, 960 / Math.max(source.width, source.height));
    this.brushCanvas.width = Math.max(1, Math.round(source.width * scale));
    this.brushCanvas.height = Math.max(1, Math.round(source.height * scale));
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, this.brushCanvas.width, this.brushCanvas.height,
      COMPONENT_SLOTS, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    this.brushLayers.fill(undefined);
  }

  uploadRaster(mask, index) {
    if (this.brushLayers[index]?.mask === mask && this.brushLayers[index].revision === mask.revision) return;
    this.brushLayers[index] = { mask, revision: mask.revision };
    const { width, height } = this.brushCanvas;
    const alpha = mask.ai ? this.aiRasterAlpha(mask.ai, width, height) : this.brushAlpha(mask, width, height);
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, width, height, 1, gl.RED, gl.UNSIGNED_BYTE, alpha);
  }

  aiRasterAlpha(raster, width, height) {
    const source = Uint8Array.fromBase64 ? Uint8Array.fromBase64(raster.data) :
      Uint8Array.from(atob(raster.data), (character) => character.charCodeAt(0));
    if (raster.width === width && raster.height === height) return source;
    const alpha = new Uint8Array(width * height);
    const xPosition = Array.from({ length: width }, (_, x) =>
      Math.min(raster.width - 1, Math.max(0, (x + 0.5) * raster.width / width - 0.5)));
    for (let y = 0; y < height; y++) {
      const yy = Math.min(raster.height - 1, Math.max(0, (y + 0.5) * raster.height / height - 0.5));
      const top = Math.floor(yy) * raster.width;
      const bottom = Math.min(raster.height - 1, Math.floor(yy) + 1) * raster.width;
      const dy = yy % 1;
      for (let x = 0; x < width; x++) {
        const xx = xPosition[x];
        const left = Math.floor(xx);
        const right = Math.min(raster.width - 1, left + 1);
        const dx = xx - left;
        const a = source[top + left] * (1 - dx) + source[top + right] * dx;
        const b = source[bottom + left] * (1 - dx) + source[bottom + right] * dx;
        alpha[y * width + x] = Math.round(a * (1 - dy) + b * dy);
      }
    }
    return alpha;
  }

  brushAlpha(mask, width, height) {
    const ctx = this.brushContext;
    ctx.clearRect(0, 0, width, height);
    for (const stroke of mask.strokes) this.paintStroke(stroke, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
    return alpha;
  }

  paintStroke(stroke, width, height) {
    const ctx = this.brushContext;
    const diameter = stroke.size * Math.min(width, height);
    const [start, ...rest] = stroke.points;
    ctx.save();
    ctx.strokeStyle = "#fff";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
    const widths = [1, 0.8, 0.6, 0.4];
    for (const [i, factor] of widths.entries()) {
      ctx.lineWidth = Math.max(1, diameter * factor);
      ctx.globalAlpha = i === widths.length - 1 ? 1 : 0.24;
      ctx.beginPath();
      ctx.moveTo(start.x * width, start.y * height);
      if (rest.length === 0) ctx.lineTo(start.x * width + 0.01, start.y * height);
      for (const p of rest) ctx.lineTo(p.x * width, p.y * height);
      ctx.stroke();
    }
    ctx.restore();
  }

  draw(masks, options = {}) {
    const gl = this.gl;
    const { mode = 1, split = 0.5, overlayId = null, compareId = null, rotation = 0, crop = FULL_CROP,
      global = freshDevelop() } = options;
    const shape = new Float32Array(COMPONENT_SLOTS * 4);
    const geometry = new Float32Array(COMPONENT_SLOTS * 4);
    const color = new Float32Array(COMPONENT_SLOTS * 4);
    const lights = new Float32Array(COMPONENT_SLOTS * 4);
    const maskProps = new Float32Array(MAX_MASKS * 4);
    const tone = new Float32Array(MAX_MASKS * 4);
    const edit = new Float32Array(MAX_MASKS * 4);
    const effects = new Float32Array(MAX_MASKS * 4);
    for (const [index, mask] of masks.entries()) {
      const offset = index * 4;
      const components = [mask, ...mask.extra];
      maskProps.set([mask.enabled ? mask.opacity / 100 : 0, components.length, Number(mask.invert), (mask.adjustments.denoise||0)/100], offset);
      for (const [part, component] of components.entries()) {
        const slot = index * MAX_COMPONENTS + part;
        const partOffset = slot * 4;
        const haveBrush = component.type === "brush" && component.strokes.length > 0;
        const haveRaster = haveBrush || Boolean(component.ai);
        const active = component.region || haveRaster || (component.type === "color" && component.color);
        const mode = component.mode === "subtract" ? 1 : component.mode === "intersect" ? 2 : 0;
        shape.set([active ? SHAPE_CODE[component.type] : 0, mode, component.feather / 100,
          0.035 + component.colorFeather / 500], partOffset);
        if (component.region) geometry.set(component.region, partOffset);
        // Raster components do not use shape geometry. Old projects stay unchanged.
        if (component.ai?.subjectEdge) geometry[partOffset] = -1;
        if (component.type === "light") {
          lights.set([component.lightSize / 200, component.lightSpread / 100,
            component.lightAngle * Math.PI / 180, component.lightDirection / 100], partOffset);
        }
        color.set(component.color ? [...component.color.rgb, 0.025 + component.tolerance / 185] : [0, 0, 0, -1], partOffset);
        if (haveRaster) this.uploadRaster(component, slot);
      }
      tone.set(this.toneVector(mask.adjustments), offset);
      edit.set(this.colorVector(mask.adjustments), offset);
      const { foliage = 0, sunset = 0, softLight = 0 } = mask.adjustments;
      effects.set([foliage / 100, sunset / 100, Math.max(0, -softLight / 100), Math.max(0, softLight / 100)], offset);
    }
    // Browsers can downscale the drawing buffer for large canvases.
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1i(this.uniforms.count, masks.length);
    gl.uniform1i(this.uniforms.viewMode, mode);
    gl.uniform1i(this.uniforms.rawSource, Number(this.raw));
    gl.uniform1f(this.uniforms.rawGain, this.rawGain);
    gl.uniform1i(this.uniforms.overlayIndex, masks.findIndex((mask) => mask.id === overlayId));
    gl.uniform1i(this.uniforms.compareIndex, masks.findIndex((mask) => mask.id === compareId));
    gl.uniform1f(this.uniforms.aspect, this.aspect);
    gl.uniform1f(this.uniforms.split, split);
    gl.uniform1i(this.uniforms.rotation, rotation);
    gl.uniform4fv(this.uniforms.crop, crop);
    gl.uniform4fv(this.uniforms["shape[0]"], shape);
    gl.uniform4fv(this.uniforms["geometry[0]"], geometry);
    gl.uniform4fv(this.uniforms["colorKey[0]"], color);
    gl.uniform4fv(this.uniforms["lightShape[0]"], lights);
    gl.uniform4fv(this.uniforms["maskProps[0]"], maskProps);
    gl.uniform4fv(this.uniforms["tone[0]"], tone);
    gl.uniform4fv(this.uniforms["colorEdit[0]"], edit);
    gl.uniform4fv(this.uniforms["localEffects[0]"], effects);
    gl.uniform4fv(this.uniforms.globalTone, this.toneVector(global.values));
    gl.uniform4fv(this.uniforms.globalColor, this.colorVector(global.values));
    gl.uniform4fv(this.uniforms["curveMid[0]"], global.curves.flatMap((curve) => curve.slice(0, 4)));
    gl.uniform4fv(this.uniforms.curveEnd, global.curves.map((curve) => curve[4]));
    gl.uniform3fv(this.uniforms["hueBands[0]"], global.hsl.flat().map((value) => value / 100));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  toneVector(values) {
    return [values.exposure, values.contrast / 100, values.highlights / 100, values.shadows / 100];
  }

  colorVector(values) {
    return [values.temperature / 100, values.tint / 100, values.saturation / 100, values.hue / 180 * Math.PI];
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.brushes);
    gl.deleteTexture(this.photo);
    gl.deleteProgram(this.program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function pngChunk(name, bytes) {
  const typeAndData = new Uint8Array(bytes.length + 4);
  typeAndData.set(new TextEncoder().encode(name));
  typeAndData.set(bytes, 4);
  const length = new DataView(new ArrayBuffer(4));
  const checksum = new DataView(new ArrayBuffer(4));
  length.setUint32(0, bytes.length);
  checksum.setUint32(0, crc32(typeAndData));
  return [length.buffer, typeAndData, checksum.buffer];
}

function storePngPixels(pixels, width, height) {
  const header = new DataView(new ArrayBuffer(13));
  header.setUint32(0, width);
  header.setUint32(4, height);
  header.setUint8(8, 8);
  header.setUint8(9, 6); // RGBA

  const rowBytes = width * 4;
  const rows = new Uint8Array((rowBytes + 1) * height);
  for (let row = 0; row < height; row++) {
    const start = (height - row - 1) * rowBytes;
    rows.set(pixels.subarray(start, start + rowBytes), row * (rowBytes + 1) + 1);
  }
  // PNG uses a zlib envelope even when the DEFLATE blocks are stored as-is.
  const blockSize = 65535;
  const stream = new Uint8Array(rows.length + 5 * Math.ceil(rows.length / blockSize) + 6);
  const view = new DataView(stream.buffer);
  stream.set([0x78, 0x01]);
  let offset = 2;
  let a = 1, b = 0;
  for (let start = 0; start < rows.length; start += blockSize) {
    const end = Math.min(rows.length, start + blockSize);
    const size = end - start;
    stream[offset] = end === rows.length ? 1 : 0;
    view.setUint16(offset + 1, size, true);
    view.setUint16(offset + 3, size ^ 0xffff, true);
    stream.set(rows.subarray(start, end), offset + 5);
    offset += size + 5;
    for (let i = start; i < end; i++) {
      a += rows[i];
      if (a >= 65521) a -= 65521;
      b += a;
      if (b >= 65521) b -= 65521;
    }
  }
  view.setUint32(offset, (b << 16) | a);
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    ...pngChunk("IHDR", new Uint8Array(header.buffer)), ...pngChunk("sRGB", new Uint8Array([0])),
    ...pngChunk("IDAT", stream), ...pngChunk("IEND", new Uint8Array())], { type: "image/png" });
}

async function renderPhotoBlob(source, options = {}) {
  const { masks = [], rotation = 0, crop = FULL_CROP, global = freshDevelop(), format = "png" } = options;
  const size = outputSize(source, rotation, crop);
  const canvas = document.createElement("canvas");
  const renderer = new PhotoRenderer(canvas, format === "png");
  try {
    if (size.width > renderer.viewportLimit[0] || size.height > renderer.viewportLimit[1]) {
      throw new Error("照片尺寸超過這台裝置的匯出上限。");
    }
    canvas.width = size.width;
    canvas.height = size.height;
    if (renderer.gl.drawingBufferWidth !== size.width || renderer.gl.drawingBufferHeight !== size.height) {
      throw new Error("這台裝置無法以完整尺寸匯出照片。");
    }
    renderer.setSource(source);
    renderer.draw(masks, { rotation, crop, global });
    if (format === "png") {
      const { gl } = renderer;
      const pixels = new Uint8Array(size.width * size.height * 4);
      gl.readPixels(0, 0, size.width, size.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("瀏覽器無法讀取完整尺寸的匯出畫面。");
      return { blob: storePngPixels(pixels, size.width, size.height), size };
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));
    if (!blob?.size || blob.type !== "image/jpeg") throw new Error("瀏覽器沒有完成 JPG 編碼。");
    return { blob, size };
  } finally {
    renderer.dispose();
  }
}
