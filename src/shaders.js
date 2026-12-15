// ---------------- Stars ----------------
export const starVert = /* glsl */`
uniform float uTime;
uniform float uIntro;
uniform float uPixelRatio;
uniform float uScale;
attribute vec3 aColor;
attribute float aSize;
attribute float aSeed;
attribute float aState;
attribute float aDelay;
varying vec3 vColor;
varying float vAlpha;
varying float vSpike;
varying float vState;
varying float vBright;

void main() {
  float t = clamp((uIntro - aDelay) / 0.45, 0.0, 1.0);
  float e = 1.0 - pow(1.0 - t, 4.0);
  vec3 dir = normalize(position + vec3(0.0001));
  vec3 start = dir * (4.0 + aSeed * 14.0);
  // spiral in from the core during the big bang
  float swirl = (1.0 - e) * 2.6;
  vec3 p = mix(start, position, e);
  float c = cos(swirl), s = sin(swirl);
  p.xz = mat2(c, -s, s, c) * p.xz;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float tw = 0.82 + 0.18 * sin(uTime * (1.2 + aSeed * 2.6) + aSeed * 91.0);
  float size = aSize;
  float alpha = 1.0;
  float st = aState;
  if (st > 0.5 && st < 1.5) { alpha = 0.13; size *= 0.75; }
  else if (st > 1.5 && st < 2.5) { size *= 1.45; tw = 1.0; }
  else if (st > 2.5 && st < 3.5) { size = max(size * 2.4, 16.0) * (1.0 + 0.12 * sin(uTime * 3.0)); tw = 1.0; }
  else if (st > 3.5 && st < 4.5) { size = max(size * 2.0, 12.0); tw = 1.0; }
  else if (st > 4.5) { size = max(size * 1.9, 11.0); tw = 1.0; }

  float px = size * tw * uScale * uPixelRatio / max(-mv.z, 1.0);
  // keep tiny stars from flickering: shrink alpha instead of size
  float minPx = 1.8 * uPixelRatio;
  if (px < minPx) { alpha *= px / minPx; px = minPx; }
  gl_PointSize = min(px, 340.0 * uPixelRatio);
  gl_Position = projectionMatrix * mv;

  vColor = aColor;
  vAlpha = alpha * smoothstep(0.0, 0.15, t + 0.02);
  vSpike = smoothstep(9.0, 34.0, size) + (st > 2.5 && st < 3.5 ? 0.6 : 0.0);
  vState = st;
  vBright = st > 1.5 ? 1.0 : 0.55 + 0.45 * smoothstep(3.0, 20.0, aSize);
}
`;

export const starFrag = /* glsl */`
varying vec3 vColor;
varying float vAlpha;
varying float vSpike;
varying float vState;
varying float vBright;
void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv) * 2.0;
  if (d > 1.0) discard;
  float core = exp(-d * d * 30.0);
  float glow = exp(-d * 6.0) * 0.32;
  float ring = 0.0;
  if (vState > 2.5 && vState < 3.5) ring = smoothstep(0.03, 0.0, abs(d - 0.62)) * 0.5;
  float spikes = (exp(-abs(uv.x) * 70.0) * exp(-abs(uv.y) * 6.0) + exp(-abs(uv.y) * 70.0) * exp(-abs(uv.x) * 6.0)) * vSpike * 0.85;
  float a = (core + glow + spikes + ring) * (1.0 - smoothstep(0.75, 1.0, d));
  vec3 col = mix(vColor, vec3(1.0), clamp(core * 0.9 + spikes * 0.3, 0.0, 1.0));
  gl_FragColor = vec4(col, a * vAlpha * vBright);
}
`;

// ---------------- Edges (all links) ----------------
export const edgeVert = /* glsl */`
uniform float uIntro;
uniform float uAlpha;
attribute vec3 aColor;
attribute float aW;
varying vec3 vColor;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = -mv.z;
  float near = smoothstep(3200.0, 300.0, dist);
  vColor = aColor;
  vA = uAlpha * aW * (0.35 + near * 0.9) * smoothstep(0.78, 1.0, uIntro);
}
`;
export const edgeFrag = /* glsl */`
varying vec3 vColor;
varying float vA;
void main() { gl_FragColor = vec4(vColor, vA); }
`;

// ---------------- Highlighted edges (selected star) ----------------
export const hlVert = /* glsl */`
attribute vec3 aColor;
attribute float aT;
varying vec3 vColor;
varying float vT;
void main() {
  vColor = aColor;
  vT = aT;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
export const hlFrag = /* glsl */`
uniform float uTime;
uniform float uReveal;
varying vec3 vColor;
varying float vT;
void main() {
  if (vT > uReveal) discard;
  float pulse = pow(fract(vT * 1.6 - uTime * 0.55), 10.0);
  float a = 0.28 + pulse * 0.9;
  gl_FragColor = vec4(mix(vColor, vec3(1.0), pulse * 0.6), a);
}
`;

// ---------------- Journey path tube ----------------
export const pathVert = /* glsl */`
varying vec2 vUv;
varying float vFres;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  vFres = 1.0 - abs(dot(n, normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
}
`;
export const pathFrag = /* glsl */`
uniform float uTime;
uniform float uProgress;
uniform vec3 uCols[48];
uniform float uCount;
varying vec2 vUv;
varying float vFres;
void main() {
  if (vUv.x > uProgress) discard;
  float f = vUv.x * (uCount - 1.0);
  int i0 = int(floor(f));
  int i1 = min(i0 + 1, int(uCount) - 1);
  vec3 col = mix(uCols[i0], uCols[i1], smoothstep(0.0, 1.0, fract(f)));
  float flow = pow(fract(vUv.x * uCount * 1.5 - uTime * 0.9), 6.0);
  float head = smoothstep(0.03, 0.0, uProgress - vUv.x) * step(uProgress, 0.999);
  float a = (0.35 + flow * 0.8 + head * 2.0) * (0.45 + vFres * 0.8);
  gl_FragColor = vec4(mix(col, vec3(1.0), flow * 0.5 + head), a);
}
`;

// ---------------- Nebula billboards ----------------
const noise = /* glsl */`
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 6; i++) { v += a * vnoise(p); p = r * p * 2.03; a *= 0.5; }
  return v;
}
`;
export const nebulaVert = /* glsl */`
uniform float uScale;
attribute vec3 aCenter;
attribute float aRot;
varying vec2 vUv;
varying float vFade;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
  float c = cos(aRot), s = sin(aRot);
  vec2 q = mat2(c, -s, s, c) * position.xy * uScale;
  mv.xy += q;
  float dist = -mv.z;
  // fade out when the camera flies into the cloud
  vFade = smoothstep(uScale * 0.15, uScale * 0.9, dist);
  gl_Position = projectionMatrix * mv;
}
`;
export const nebulaFrag = /* glsl */ noise + `
uniform vec3 uColor;
uniform float uTime;
uniform float uSeed;
uniform float uOpacity;
uniform float uDim;
varying vec2 vUv;
varying float vFade;
void main() {
  vec2 p = vUv - 0.5;
  float r = length(p) * 2.0;
  vec2 q = p * 3.0 + uSeed * 17.0;
  float n = fbm(q + vec2(fbm(q + uTime * 0.012), fbm(q - uTime * 0.01 + 3.1)) * 1.6);
  float shape = smoothstep(1.0, 0.0, r);
  shape = shape * shape * shape;
  float d = smoothstep(0.2, 1.0, n) * shape;
  float wisps = pow(n, 4.0) * shape;
  vec3 col = mix(uColor * 0.6, uColor + vec3(0.25), wisps);
  float a = (d * 0.9 + wisps * 0.7) * uOpacity * vFade * uDim;
  gl_FragColor = vec4(col, a);
}
`;

// ---------------- Background dome ----------------
export const skyVert = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;
export const skyFrag = /* glsl */ noise + `
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 w = abs(d); w = w * w * w; w /= (w.x + w.y + w.z);
  float n = fbm(d.yz * 2.2 + 4.0) * w.x + fbm(d.xz * 2.2 + 9.0) * w.y + fbm(d.xy * 2.2 + 1.0) * w.z;
  float m = fbm(d.yz * 4.4 - 7.0) * w.x + fbm(d.xz * 4.4 - 3.0) * w.y + fbm(d.xy * 4.4 - 5.0) * w.z;
  float band = exp(-d.y * d.y * 7.0);  // milky band around the galactic plane
  vec3 base = vec3(0.004, 0.006, 0.018);
  vec3 c1 = vec3(0.05, 0.02, 0.10) * smoothstep(0.3, 1.0, n);
  vec3 c2 = vec3(0.01, 0.03, 0.08) * smoothstep(0.35, 1.0, m);
  vec3 col = base + (c1 + c2) * (0.45 + band * 0.9);
  gl_FragColor = vec4(col, 1.0);
}
`;

// ---------------- Background stars / dust ----------------
export const bgStarVert = /* glsl */`
uniform float uTime;
uniform float uPixelRatio;
attribute float aSize;
attribute float aSeed;
attribute vec3 aColor;
varying vec3 vColor;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float tw = 0.6 + 0.4 * sin(uTime * (0.6 + aSeed * 2.0) + aSeed * 50.0);
  gl_PointSize = aSize * uPixelRatio;
  vColor = aColor;
  vA = tw;
}
`;
export const bgStarFrag = /* glsl */`
varying vec3 vColor;
varying float vA;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float a = exp(-d * d * 6.0) * (1.0 - d);
  gl_FragColor = vec4(vColor, a * vA);
}
`;
export const dustVert = /* glsl */`
uniform float uPixelRatio;
uniform float uIntro;
attribute float aSize;
attribute vec3 aColor;
varying vec3 vColor;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * 420.0 * uPixelRatio / -mv.z, 0.5, 6.0 * uPixelRatio);
  vColor = aColor;
  vA = 0.22 * smoothstep(0.6, 1.0, uIntro) * smoothstep(20.0, 160.0, -mv.z);
}
`;

// ---------------- Final composite (vignette, chroma, grain) ----------------
export const finalShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uAberration: { value: 0.0018 }, uVignette: { value: 1.0 } },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse;
uniform float uTime;
uniform float uAberration;
uniform float uVignette;
varying vec2 vUv;
float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c);
  vec2 off = c * uAberration * (0.5 + r2 * 4.0);
  vec3 col;
  col.r = texture2D(tDiffuse, vUv + off).r;
  col.g = texture2D(tDiffuse, vUv).g;
  col.b = texture2D(tDiffuse, vUv - off).b;
  float vig = smoothstep(0.95, 0.18, r2 * 1.9 * uVignette);
  col *= mix(0.55, 1.0, vig);
  // subtle cinematic grade: lift shadows to blue, warm highlights
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col += vec3(-0.004, 0.0, 0.012) * (1.0 - l);
  col = mix(col, col * vec3(1.03, 1.0, 0.97), smoothstep(0.4, 1.0, l));
  col += (rand(vUv * 731.0 + fract(uTime)) - 0.5) * 0.014;
  gl_FragColor = vec4(col, 1.0);
}
`
};
