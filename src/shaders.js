// 所有 GLSL 着色器：星云背景、引力核心、星环刻度、频谱柱、观测池、粒子与光学后处理。

const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4( x.xy, y.xy );
  vec4 b1 = vec4( x.zw, y.zw );
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
float fbm3(vec3 p){
  float f = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    f += a * snoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return f;
}
`;

/* =========================================================================
 * 1. 星云天穹
 * ========================================================================= */
export const nebulaVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const nebulaFragment = /* glsl */ `
${NOISE}
uniform float uTime, uBass, uMid, uHigh, uPulse, uIntensity;
uniform vec3 uColA, uColB, uColC, uDeepA, uDeepB, uLow;
varying vec3 vDir;

void main() {
  vec3 d = normalize(vDir);
  float t = uTime * 0.032;
  vec3 q = d * 2.15 + vec3(t * 0.55, -t * 0.35, t * 0.22);
  float warp = fbm3(q * 1.35 + vec3(0.0, t * 0.8, 0.0));
  float w1 = fbm3(q + warp * 0.55);
  float w2 = fbm3(q * 1.9 + vec3(4.2, 1.3, -2.1) - vec3(0.0, t * 0.65, 0.0));
  float up = smoothstep(-0.45, 0.65, d.y);

  vec3 col = mix(uLow, uDeepB, 0.55 + 0.45 * up);
  col = mix(col, uDeepA * 0.3, smoothstep(0.35, 1.0, up) * (0.18 + 0.2 * w1));

  // 极光帘幕：沿地平线附近展开的柔和辉光（保持深空的黑位）
  float ribbon = pow(smoothstep(0.1, 0.92, w1 * 0.5 + 0.5), 2.5);
  float clouds = smoothstep(0.4, 0.98, w2 * 0.5 + 0.5);
  float horizonBand = exp(-abs(d.y - 0.04) * 4.2);
  col += uColB * ribbon * (0.018 + 0.062 * horizonBand) * (0.58 + 0.52 * up);
  col += uColA * clouds * (0.006 + 0.03 * horizonBand);
  col += uColC * pow(max(w1 * w2, 0.0), 2.0) * (0.024 + 0.042 * clouds);
  col += mix(uColB, uColC, 0.45) * horizonBand * (0.01 + 0.022 * uBass + 0.02 * uPulse);
  col += mix(uColA, uColC, 0.5) * uPulse * 0.008 * horizonBand;

  // 远处的细碎星云颗粒
  float speck = pow(max(0.0, sin(d.x * 140.0 + t * 8.0) * sin(d.z * 120.0 - t * 6.0) * sin(d.y * 90.0 + 1.3)), 6.0);
  col += mix(uColA, vec3(1.0), 0.5) * speck * (0.012 + 0.024 * uHigh);

  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

/* =========================================================================
 * 2. 引力核心（顶点位移 + 玻璃能量体）
 * ========================================================================= */
export const coreVertex = /* glsl */ `
${NOISE}
uniform float uTime, uBass, uMid, uTreble, uLevel, uPulse;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vObj;
varying float vFlow;

void main() {
  vec3 n = normalize(position);
  float t = uTime;
  float flow = snoise(n * 1.45 + vec3(0.0, t * 0.22, t * 0.1));
  float detail = snoise(n * 3.1 + vec3(t * 0.17, -t * 0.12, 2.3));
  float fine = snoise(n * 6.2 + vec3(-t * 0.3, t * 0.2, 0.7));
  float drive = 0.012 + uBass * 0.026 + uLevel * 0.01 + uPulse * 0.018;
  float disp = (flow * 0.84 + detail * 0.16) * drive + fine * (0.0035 + uTreble * 0.008) + uPulse * 0.008;
  vec3 pos = position + n * disp;
  vec4 world = modelMatrix * vec4(pos, 1.0);
  vWorldPos = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * n);
  vObj = n;
  vFlow = flow;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const coreFragment = /* glsl */ `
${NOISE}
uniform float uTime, uBass, uMid, uTreble, uLevel, uPulse, uBeat, uEnergy;
uniform vec3 uColA, uColB, uColC, uColWarm;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vObj;
varying float vFlow;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  vec3 p = normalize(vObj);
  float t = uTime;

  float lon = atan(p.z, p.x);
  float lat = asin(clamp(p.y, -1.0, 1.0));

  // 轻微有机扰动，让纬向波纹自然起伏
  float w1 = snoise(vec3(lon * 1.15, lat * 1.6, t * 0.18));
  float w2 = snoise(vec3(lon * 2.0 + 4.0, lat * 1.3 - t * 0.12, 2.0));

  // 沿球面环绕的纬向声波线：清晰、细窄、像玻璃内部的极光环
  float phaseA = lat * 12.2 + sin(lon * 3.0 + t * 0.25) * 0.42 + w1 * 0.55;
  float lineA = pow(0.5 + 0.5 * sin(phaseA), 34.0);
  float glowA = pow(0.5 + 0.5 * sin(phaseA), 3.0);

  // 斜向缠绕的螺旋细线
  float phaseB = (lat * 2.6 + lon * 2.0) * 4.0 + w2 * 0.6 - t * 0.22;
  float lineB = pow(0.5 + 0.5 * sin(phaseB), 46.0);
  float glowB = pow(0.5 + 0.5 * sin(phaseB), 4.5);

  // 干净的大色块渐变：青蓝 → 紫 → 品红，不用高频噪声混色
  vec3 hueA = mix(uColA, uColB, 0.26 + 0.22 * sin(lon * 0.8 + 0.5));
  hueA = mix(hueA, uColC, smoothstep(0.25, 0.95, 0.5 + 0.5 * cos(lat * 2.2 + 0.3 + sin(lon * 1.5 + t * 0.1) * 0.35)) * 0.5);
  vec3 hueB = mix(uColC, uColA, 0.5 + 0.5 * sin(lat * 1.4 + 1.2));
  hueB = mix(hueB, uColWarm, smoothstep(0.0, 0.8, glowB) * 0.18);

  float drive = 0.45 + 0.35 * uBass + 0.12 * uMid + 0.14 * uLevel + 0.3 * uPulse;

  vec3 base = mix(vec3(0.002, 0.004, 0.014), uColB * 0.038, 0.34 + 0.3 * p.y);
  vec3 col = base;
  col += uColB * 0.03 * (0.5 + 0.5 * p.y) * (0.6 + 0.4 * uBass);

  // 柔和的极光底晕
  col += hueA * glowA * 0.04 * drive;
  col += hueB * glowB * 0.026 * drive;

  // 清晰的流光线条
  col += mix(hueA, vec3(0.86, 0.97, 1.0), 0.07) * lineA * (0.25 + 0.3 * uMid + 0.36 * uTreble + 0.3 * uPulse) * drive;
  col += mix(hueB, uColWarm, 0.14) * lineB * (0.18 + 0.28 * uMid + 0.22 * uLevel + 0.3 * uPulse) * drive;

  // 表面细小星屑
  float sp = pow(max(0.0, sin(lon * 30.0 + lat * 40.0 + t * 0.8) * sin(lon * 17.0 - lat * 33.0 - t * 0.5)), 10.0);
  col += uColA * sp * (0.05 + 0.28 * uTreble) * smoothstep(0.15, 0.9, ndv);

  // 菲涅尔虹彩边缘：清澈的玻璃轮廓
  float fres = pow(1.0 - ndv, 3.4);
  vec3 rimCol = mix(uColA, uColC, smoothstep(0.0, 0.85, p.x * 0.72 + p.z * 0.55 + 0.18 * sin(t * 0.3)));
  rimCol = mix(rimCol, uColWarm, 0.06 + 0.1 * uTreble);
  col += rimCol * fres * (0.82 + uBass * 0.3 + uBeat * 0.4);
  col += mix(uColA, vec3(1.0), 0.55) * pow(1.0 - ndv, 7.0) * 0.14;

  // 高光：玻璃球体顶部的柔亮反光
  vec3 L = normalize(vec3(0.42, 0.72, 0.55));
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 80.0);
  col += mix(uColA, vec3(1.0), 0.65) * spec * (0.32 + uTreble * 0.38);
  col += uColB * pow(max(dot(N, H), 0.0), 8.0) * 0.03;

  // 中心略暗，保持玻璃质感
  col *= mix(0.5, 1.0, smoothstep(0.0, 0.92, ndv));
  gl_FragColor = vec4(col * uEnergy, 1.0);
}
`;

/* =========================================================================
 * 3. 核心光晕与射线
 * ========================================================================= */
export const haloVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const haloFragment = /* glsl */ `
uniform vec3 uColA, uColC, uColWarm;
uniform float uTime, uBass, uLevel, uPulse, uIntensity;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float coreGlow = exp(-r * r * 11.0) * 0.55 + exp(-r * 5.2) * 0.13;
  float rays = pow(0.5 + 0.5 * sin(ang * 12.0 + uTime * 0.16 + sin(ang * 4.0 + uTime * 0.08) * 1.3), 14.0);
  rays += 0.5 * pow(0.5 + 0.5 * sin(ang * 5.0 - uTime * 0.11 + 1.2), 18.0);
  float rayMask = smoothstep(0.1, 0.32, r) * exp(-r * 4.8);
  vec3 col = mix(uColA, uColC, smoothstep(0.15, 0.8, r));
  col = mix(col, uColWarm, exp(-r * r * 18.0));
  float energy = 0.3 + 0.4 * uBass + 0.22 * uLevel + 0.34 * uPulse;
  float light = coreGlow * (0.52 + 0.3 * uBass) + rays * rayMask * (0.12 + 0.2 * uPulse);
  light *= smoothstep(1.0, 0.55, r);

  // 中心挖空，光晕只环绕在核心轮廓之外，避免把玻璃核心洗白
  light *= smoothstep(0.25, 0.37, r);
  gl_FragColor = vec4(col * light * energy * uIntensity * 0.5, 1.0);
}
`;

/* =========================================================================
 * 4. 星环带与刻度
 * ========================================================================= */
export const ribbonVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const ribbonFragment = /* glsl */ `
uniform sampler2D uSpectrum;
uniform vec3 uColA, uColB, uColC, uColWarm;
uniform float uTime, uLevel, uPulse, uOpacity, uHead;
varying vec2 vUv;
void main() {
  float a = vUv.x;
  float s = texture2D(uSpectrum, vec2(a, 0.5)).r;
  float s2 = texture2D(uSpectrum, vec2(fract(a + 0.012), 0.5)).r;
  s = max(s, s2 * 0.72);
  float band = pow(sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265), 3.0);
  float d = abs(fract(a - uHead + 0.5) - 0.5);
  float head = exp(-d * d * 620.0) * (0.6 + uPulse * 0.78) + exp(-d * 24.0) * 0.08;

  vec3 base = mix(uColA, uColB, 0.42 + 0.42 * sin(a * 6.2831853 + 0.8));
  base = mix(base, uColC, smoothstep(0.58, 0.98, s) * 0.5);
  vec3 col = base * (0.2 + pow(s, 1.5) * 0.8 + head * 0.95);
  col += mix(uColWarm, vec3(1.0), 0.25) * head * 0.28;
  col *= 0.78 + 0.2 * uLevel + 0.3 * uPulse;
  float alpha = clamp((0.05 + s * 0.5 + head * 0.72) * uOpacity, 0.0, 1.0) * (0.04 + 0.96 * band);
  gl_FragColor = vec4(col, alpha);
}
`;

export const tickVertex = /* glsl */ `
attribute float aUv;
attribute float aMajor;
varying float vUv;
varying float vMajor;
void main() {
  vUv = aUv;
  vMajor = aMajor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const tickFragment = /* glsl */ `
uniform sampler2D uSpectrum;
uniform vec3 uColA, uColC, uColWarm;
uniform float uOpacity, uPulse;
varying float vUv;
varying float vMajor;
void main() {
  float s = texture2D(uSpectrum, vec2(vUv, 0.5)).r;
  vec3 col = mix(uColA, uColC, smoothstep(0.45, 1.0, s));
  col = mix(col, uColWarm, vMajor * 0.34);
  col *= 0.8 + uPulse * 0.5;
  float alpha = (0.09 + vMajor * 0.14 + s * 0.46) * uOpacity * (0.38 + 0.62 * vMajor);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/* =========================================================================
 * 5. 径向频谱柱（含地面倒影版本）
 * ========================================================================= */
export const barsVertex = /* glsl */ `
uniform sampler2D uSpectrum;
uniform float uTime, uRadius, uBaseY, uHeight, uLevel, uPulse, uMirror;
attribute float aAngle;
attribute float aFreq;
varying float vT;
varying float vFreq;
varying float vS;

void main() {
  float s = texture2D(uSpectrum, vec2(clamp(aFreq, 0.002, 0.998), 0.5)).r;
  float sN = texture2D(uSpectrum, vec2(clamp(aFreq + 0.011, 0.002, 0.998), 0.5)).r;
  s = mix(s, max(s, sN * 0.85), 0.45);
  float idle = 0.035 + 0.012 * sin(uTime * 1.25 + aFreq * 38.0);
  float h = idle + pow(s, 1.22) * uHeight * (0.82 + 0.18 * uLevel) + uPulse * 0.055;

  vec3 p = position;
  float taper = 1.0 - 0.58 * uv.y;
  p.x *= taper;
  p.z *= taper;

  float c = cos(aAngle);
  float sn = sin(aAngle);
  float rad = uRadius + s * 0.12;
  float yLocal = p.y * h;
  float yPos = (uMirror > 0.0) ? (uBaseY + yLocal + 0.02) : (uBaseY - yLocal - 0.02);
  vec3 outPos = vec3(c * rad, 0.0, sn * rad) + vec3(c * p.x - sn * p.z, yPos, sn * p.x + c * p.z);

  vT = uv.y;
  vFreq = aFreq;
  vS = s;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(outPos, 1.0);
}
`;

export const barsFragment = /* glsl */ `
uniform vec3 uColA, uColB, uColC, uColWarm;
uniform float uTime, uOpacity, uPulse, uMirror;
varying float vT;
varying float vFreq;
varying float vS;
void main() {
  vec3 base = mix(uColB, uColA, smoothstep(0.0, 0.42, vFreq));
  base = mix(base, uColC, smoothstep(0.48, 0.9, vFreq) * 0.72);
  base = mix(base, uColWarm, smoothstep(0.84, 1.0, vFreq) * 0.5);

  float body = 0.065 + pow(vT, 2.2) * (0.3 + vS * 0.72);
  vec3 col = base * body;
  col += mix(base, vec3(1.0), 0.36) * pow(vT, 10.0) * (0.28 + vS * 0.9 + uPulse * 0.34);
  col *= 0.9 + 0.1 * sin(vT * 30.0 - uTime * 3.0 + vFreq * 26.0);
  col *= 0.78 + 0.34 * uPulse;

  float alpha = (0.12 + 0.6 * pow(vT, 1.35)) * uOpacity * (0.34 + 0.66 * vS);
  if (uMirror < 0.0) {
    col *= 0.4;
    alpha *= (1.0 - 0.68 * vT) * 0.26;
  }
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/* =========================================================================
 * 6. 圆形观测池（极坐标网格、倒影辉光与节拍涟漪）
 * ========================================================================= */
export const poolVertex = /* glsl */ `
varying vec2 vP;
void main() {
  vP = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const poolFragment = /* glsl */ `
uniform sampler2D uSpectrum;
uniform vec3 uColA, uColB, uColC, uColWarm, uDeepA, uDeepB, uLow;
uniform float uTime, uBass, uMid, uTreble, uLevel, uPulse, uBeat, uBarRadius;
uniform float uRipples[3];
varying vec2 vP;

void main() {
  float r = length(vP);
  float a = atan(vP.y, vP.x);
  float fade = 1.0 - smoothstep(3.2, 7.8, r);
  float nearFade = 1.0 - smoothstep(5.6, 7.8, r);

  vec3 col = mix(uLow * 0.55, uDeepA * 0.15, exp(-r * 0.32));
  col = mix(col, uDeepB * 0.26, 0.45);

  // 同心圆网格
  float grid = 0.0;
  for (int i = 1; i <= 12; i++) {
    float rad = float(i) * 0.58;
    float d = abs(r - rad);
    float w = fwidth(r) * 1.35 + 0.007;
    float major = (i == 4 || i == 8 || i == 12) ? 1.0 : 0.5;
    grid += (1.0 - smoothstep(0.0, w, d)) * major;
  }
  // 放射状辐条
  float sa = abs(fract(a / 6.2831853 * 24.0 + 0.5) - 0.5);
  float spokes = (1.0 - smoothstep(0.0, 0.016, sa)) * smoothstep(1.05, 2.0, r);

  // 外圈刻度环
  float tf = abs(fract(a / 6.2831853 * 96.0 + 0.5) - 0.5);
  float tickLine = 1.0 - smoothstep(0.025, 0.085, tf);
  float tickMask = smoothstep(6.42, 6.48, r) * (1.0 - smoothstep(6.68, 6.78, r));
  float rimLine = 1.0 - smoothstep(0.0, 0.035, abs(r - 7.18));

  vec3 gridCol = mix(uColA, uColB, 0.42 + 0.2 * sin(a * 3.0 + 0.6));
  col += gridCol * grid * (0.03 + 0.048 * uBass + 0.038 * uLevel) * fade;
  col += gridCol * spokes * 0.017 * fade;
  col += gridCol * tickLine * tickMask * 0.08 * nearFade;
  col += gridCol * rimLine * 0.1 * nearFade;

  // 频谱柱在池面的投影光晕
  float s = texture2D(uSpectrum, vec2(fract(-a / 6.2831853), 0.5)).r;
  float halo = exp(-pow((r - uBarRadius) * 1.15, 2.0));
  col += mix(uColA, uColC, smoothstep(0.3, 0.95, s)) * halo * (0.01 + pow(s, 1.6) * 0.165) * (0.72 + 0.28 * uLevel) * nearFade;

  // 核心在池面的倒影
  col += mix(uColB, uColA, 0.5) * exp(-r * r * 0.26) * (0.028 + 0.085 * uBass + 0.06 * uPulse);
  col += uColWarm * exp(-r * r * 1.3) * (0.01 + 0.045 * uPulse);

  // 节拍涟漪（三次循环槽位）
  for (int i = 0; i < 3; i++) {
    float age = uRipples[i];
    if (age < 1.5) {
      float rr = 0.9 + age * 5.4;
      float w = 0.045 + age * 0.075;
      float bandWave = 1.0 - smoothstep(0.0, w, abs(r - rr));
      float strength = max(0.0, 1.0 - age / 1.35);
      strength = strength * strength;
      col += mix(uColA, uColC, 0.45) * bandWave * strength * 0.24 * nearFade;
    }
  }

  // 池面缓慢流动的细纹
  float grain = 0.012 * (0.5 + 0.5 * sin(r * 22.0 - uTime * 0.7 + sin(a * 6.0 + uTime * 0.2) * 1.4));
  col += gridCol * grain * 0.3 * fade;

  float edge = 1.0 - smoothstep(7.05, 7.75, r);
  gl_FragColor = vec4(col, edge);
}
`;

/* =========================================================================
 * 7. 星尘 / 螺旋星系粒子
 * ========================================================================= */
export const particlesVertex = /* glsl */ `
uniform float uTime, uBass, uTreble, uPulse, uPixelRatio, uSizeScale, uSwirl, uSpread;
attribute float aSize;
attribute float aSeed;
attribute float aMix;
varying float vMix;
varying float vTwinkle;
varying float vSeed;

void main() {
  vec3 p = position;
  float r = length(p.xz);
  float rot = uTime * uSwirl * (0.05 + 0.3 / (1.0 + r * 0.3));
  float c = cos(rot);
  float s = sin(rot);
  p.xz = vec2(c * p.x - s * p.z, s * p.x + c * p.z);
  p.y += sin(uTime * 0.35 + aSeed * 14.0) * 0.07;
  p *= 1.0 + (uBass * 0.07 + uPulse * 0.045) * uSpread * smoothstep(0.0, 7.0, r);
  p.y += uBass * uSpread * 0.09 * sin(aSeed * 22.0 + uTime * 0.2);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  float tw = 0.58 + 0.42 * sin(uTime * (1.1 + aSeed * 2.8) + aSeed * 36.0);
  vTwinkle = clamp(tw + uTreble * 0.75 * (0.5 + 0.5 * sin(uTime * 5.2 + aSeed * 44.0)), 0.0, 1.6);
  vMix = aMix;
  vSeed = aSeed;
  gl_PointSize = aSize * uSizeScale * uPixelRatio * (15.0 / max(1.0, -mv.z)) * (0.85 + 0.22 * uBass + 0.22 * uTreble);
}
`;

export const particlesFragment = /* glsl */ `
uniform vec3 uColA, uColB, uColC, uColWarm;
uniform float uOpacity, uStarShape;
varying float vMix;
varying float vTwinkle;
varying float vSeed;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float core = smoothstep(0.5, 0.02, d);
  core = pow(core, 2.1);
  float crossShape = 0.0;
  if (uStarShape > 0.5) {
    float hx = max(0.0, 1.0 - abs(c.x) * 13.0) * max(0.0, 1.0 - abs(c.y) * 4.2);
    float hy = max(0.0, 1.0 - abs(c.y) * 13.0) * max(0.0, 1.0 - abs(c.x) * 4.2);
    crossShape = (hx + hy) * smoothstep(0.5, 0.05, d);
  }
  vec3 col = mix(uColA, uColB, smoothstep(0.0, 0.62, vMix));
  col = mix(col, uColC, smoothstep(0.55, 1.0, vMix) * 0.86);
  col = mix(col, uColWarm, smoothstep(0.85, 1.0, vMix) * 0.72);
  col = mix(col, vec3(0.95, 0.98, 1.0), 0.3 + 0.28 * vMix);
  float alpha = core * (0.5 + 0.5 * vTwinkle) + crossShape * 0.42 * (0.5 + 0.5 * vTwinkle);
  gl_FragColor = vec4(col * (0.88 + 0.72 * vTwinkle), clamp(alpha * uOpacity, 0.0, 1.0));
}
`;

/* =========================================================================
 * 8. 近景悬浮光斑
 * ========================================================================= */
export const dustVertex = /* glsl */ `
uniform float uTime, uPixelRatio, uTreble, uBass, uPulse, uSizeScale;
attribute float aSize;
attribute float aSeed;
attribute float aMix;
varying float vMix;
varying float vTwinkle;
void main() {
  vec3 p = position;
  float t = uTime * (0.055 + aSeed * 0.045);
  p.x += sin(t + aSeed * 20.0) * 0.55;
  p.z += cos(t * 0.8 + aSeed * 13.0) * 0.5;
  p.y += sin(t * 0.55 + aSeed * 31.0) * 0.32;
  p *= 1.0 + uBass * 0.06 + uPulse * 0.035;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  vMix = aMix;
  vTwinkle = 0.55 + 0.45 * sin(uTime * (0.5 + aSeed * 0.5) + aSeed * 33.0);
  gl_PointSize = clamp(aSize * uSizeScale * uPixelRatio * (7.0 / max(1.5, -mv.z)) * (0.9 + 0.22 * uTreble), 1.5, 44.0 * uPixelRatio);
}
`;

export const dustFragment = /* glsl */ `
uniform vec3 uColA, uColC, uColWarm;
uniform float uOpacity;
varying float vMix;
varying float vTwinkle;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float disc = smoothstep(0.5, 0.0, d);
  float soft = pow(disc, 2.4);
  vec3 col = mix(uColA, uColC, vMix);
  col = mix(col, uColWarm, smoothstep(0.78, 1.0, vMix) * 0.65);
  float alpha = soft * (0.08 + 0.18 * vTwinkle) * uOpacity;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/* =========================================================================
 * 9. 光学后处理：色散、暗角、胶片颗粒与节拍闪光
 * ========================================================================= */
export const opticsShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAberration: { value: 0.0015 },
    uPulse: { value: 0 },
    uGrain: { value: 0.02 },
    uVignette: { value: 0.82 },
    uAspect: { value: 1.6 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uAberration, uPulse, uGrain, uVignette, uAspect;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c) * 1.6;
      vec2 dir = c * (0.00045 + uAberration * (1.0 + uPulse * 1.8)) * (0.35 + r2 * 1.15);
      vec3 col;
      col.r = texture2D(tDiffuse, uv + dir).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - dir).b;

      // 暗角
      float vig = smoothstep(0.92, 0.28, length(c * vec2(1.08, 1.0)));
      col *= mix(1.0 - uVignette, 1.0, vig);

      // 轻微色彩层次
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, 1.08);
      col += vec3(-0.012, 0.0, 0.02) * smoothstep(0.35, 0.85, luma);
      col += vec3(0.004, 0.007, 0.015) * (1.0 - smoothstep(0.0, 0.3, luma));

      // 节拍时的一瞬柔光
      col += vec3(1.0, 0.88, 0.8) * uPulse * 0.02 * (0.3 + exp(-r2 * 3.0));

      // 胶片颗粒（极轻，避免暗部出现色带）
      float n = hash(gl_FragCoord.xy + fract(uTime) * 97.31) - 0.5;
      col += n * uGrain * (0.55 + 0.45 * (1.0 - smoothstep(0.0, 0.6, luma)));

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};