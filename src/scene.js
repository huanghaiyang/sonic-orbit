import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { MODES } from './palette.js';
import * as SH from './shaders.js';

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const PR_PARAM = (() => {
  try {
    const v = parseFloat(new URLSearchParams(location.search).get('pr'));
    return Number.isFinite(v) ? Math.min(2, Math.max(0.35, v)) : null;
  } catch {
    return null;
  }
})();

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng) {
  const u = Math.max(1e-6, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
}

function makeGlowTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.16, 'rgba(255,255,255,0.92)');
  g.addColorStop(0.36, 'rgba(255,255,255,0.34)');
  g.addColorStop(0.62, 'rgba(255,255,255,0.08)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeRibbonGeometry(radius, halfWidth, segments = 256) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const layers = 4;
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const a = u * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < layers; j++) {
      const v = j / (layers - 1);
      const r = radius + (v * 2 - 1) * halfWidth;
      positions.push(ca * r, 0, sa * r);
      uvs.push(u, v);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < layers - 1; j++) {
      const a = i * layers + j;
      const b = (i + 1) * layers + j;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, b, c, c, b, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function makeTickGeometry(radius, count) {
  const positions = [];
  const uvs = [];
  const majors = [];
  for (let i = 0; i < count; i++) {
    const u = i / count;
    const a = u * TAU;
    const major = i % 8 === 0 ? 1 : 0;
    const len = major ? 0.16 : 0.075;
    const rOuter = radius - 0.085;
    const rInner = rOuter - len;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    positions.push(ca * rOuter, 0, sa * rOuter, ca * rInner, 0, sa * rInner);
    uvs.push(u, u);
    majors.push(major, major);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aUv', new THREE.Float32BufferAttribute(uvs, 1));
  geo.setAttribute('aMajor', new THREE.Float32BufferAttribute(majors, 1));
  return geo;
}

function makeBarsGeometry(count) {
  const box = new THREE.BoxGeometry(0.042, 1, 0.042, 1, 1, 1);
  box.translate(0, 0.5, 0);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = box.index;
  geo.setAttribute('position', box.attributes.position);
  geo.setAttribute('uv', box.attributes.uv);
  geo.instanceCount = count;
  const angles = new Float32Array(count);
  const freqs = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    angles[i] = (i / count) * TAU;
    freqs[i] = i / (count - 1);
  }
  geo.setAttribute('aAngle', new THREE.InstancedBufferAttribute(angles, 1));
  geo.setAttribute('aFreq', new THREE.InstancedBufferAttribute(freqs, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 12);
  return geo;
}

const SCALAR_KEYS = [
  'camDist',
  'camHeight',
  'camFov',
  'camLookY',
  'camShiftX',
  'camShiftY',
  'camAngle',
  'camSway',
  'exposure',
  'bloomStrength',
  'bloomRadius',
  'bloomThreshold',
  'coreScale',
  'coreEnergy',
  'ringScale',
  'barRadius',
  'barHeight',
  'barOpacity',
  'barSpin',
  'galaxyScale',
  'galaxyOpacity',
  'galaxyTiltX',
  'galaxyTiltZ',
  'galaxySpin',
  'nebula',
  'dust',
  'aberration',
  'grain',
  'vignette',
];

function scalarFromConfig(cfg, miniMix = 0) {
  const cam = cfg.camera;
  const mc = cfg.miniCamera || cam;
  const mix = clamp(miniMix, 0, 1);
  const lerp = (a, b) => a + (b - a) * mix;
  return {
    camDist: lerp(cam.dist, mc.dist ?? cam.dist),
    camHeight: lerp(cam.height, mc.height ?? cam.height),
    camFov: lerp(cam.fov, mc.fov ?? cam.fov),
    camLookY: lerp(cam.lookY, mc.lookY ?? cam.lookY),
    camShiftX: (cam.lookX ?? 0) * (1 - mix),
    camShiftY: (mc.shiftY ?? 0) * mix,
    camAngle: cam.angle,
    camSway: lerp(cam.sway, mc.sway ?? cam.sway),
    exposure: cfg.exposure,
    bloomStrength: cfg.bloom.strength,
    bloomRadius: cfg.bloom.radius,
    bloomThreshold: cfg.bloom.threshold,
    coreScale: cfg.coreScale,
    coreEnergy: cfg.coreEnergy,
    ringScale: cfg.ringScale,
    barRadius: cfg.bars.radius,
    barHeight: cfg.bars.height,
    barOpacity: cfg.bars.opacity,
    barSpin: cfg.bars.spin,
    galaxyScale: cfg.galaxy.scale,
    galaxyOpacity: cfg.galaxy.opacity,
    galaxyTiltX: cfg.galaxy.tiltX,
    galaxyTiltZ: cfg.galaxy.tiltZ,
    galaxySpin: cfg.galaxy.spin,
    nebula: cfg.nebula,
    dust: cfg.dust,
    aberration: cfg.optics.aberration,
    grain: cfg.optics.grain,
    vignette: cfg.optics.vignette,
  };
}

const COLOR_KEYS = ['a', 'b', 'c', 'warm', 'deepA', 'deepB', 'low'];

export class AudioScene {
  constructor(canvas, engine, options = {}) {
    this.canvas = canvas;
    this.engine = engine;
    const startMode = MODES[options.initialMode] ? options.initialMode : 'orbit';
    this.modeKey = startMode;
    this.targetKey = startMode;
    this.targetCfg = MODES[startMode];

    this.time = 0;
    this.intro = 1;
    this.beatE = 0;
    this.camKick = 0;
    this.bloomScale = 1;
    this.autoOrbit = true;
    this.mini = false;
    this.miniMix = 0;
    this._appliedShift = -1;

    this.pointer = { x: 0, y: 0 };
    this.pointerTarget = { x: 0, y: 0 };
    this._size = { w: 0, h: 0 };
    this._tmpColor = new THREE.Color();

    this._initRenderer();
    this._initShared();
    this._initState(startMode);
    this._buildBackground();
    this._buildCore();
    this._buildRings();
    this._buildBars();
    this._buildPool();
    this._buildParticles();
    this._buildShockwaves();
    this._initPost();
    this._bindEvents();
    this.resize();
  }

  _initRenderer() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.pixelRatio = PR_PARAM ?? Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.renderer.setClearColor(0x02040c, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.autoClear = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 200);
    this.camera.position.set(0, 2.9, 10.6);
    this.camera.lookAt(0, -0.1, 0);
  }

  _initShared() {
    const uv = (value) => ({ value });
    this.uTime = uv(0);
    this.uBass = uv(0);
    this.uMid = uv(0);
    this.uTreble = uv(0);
    this.uLevel = uv(0);
    this.uPulse = uv(0);
    this.uBeat = uv(0);
    this.uPixelRatio = uv(this.pixelRatio);
    this.uBarRadius = uv(3.74);

    this.spectrumData = new Uint8Array(96);
    this.spectrumTex = new THREE.DataTexture(this.spectrumData, 96, 1, THREE.RedFormat, THREE.UnsignedByteType);
    this.spectrumTex.minFilter = THREE.LinearFilter;
    this.spectrumTex.magFilter = THREE.LinearFilter;
    this.spectrumTex.wrapS = THREE.RepeatWrapping;
    this.spectrumTex.wrapT = THREE.ClampToEdgeWrapping;
    this.spectrumTex.generateMipmaps = false;
    this.spectrumTex.colorSpace = THREE.NoColorSpace;
    this.spectrumTex.needsUpdate = true;
    this.uSpectrum = uv(this.spectrumTex);

    this.colors = {};
    this.targetColors = {};
    for (const k of COLOR_KEYS) {
      this.colors[k] = new THREE.Color(this.targetCfg.colors[k]);
      this.targetColors[k] = new THREE.Color(this.targetCfg.colors[k]);
    }
    this.uColA = uv(this.colors.a);
    this.uColB = uv(this.colors.b);
    this.uColC = uv(this.colors.c);
    this.uColWarm = uv(this.colors.warm);
    this.uDeepA = uv(this.colors.deepA);
    this.uDeepB = uv(this.colors.deepB);
    this.uLow = uv(this.colors.low);

    this.glowTex = makeGlowTexture();
    this.ripples = [2, 2, 2];
    this.rippleIndex = 0;
    this.shockIndex = 0;
  }

  _initState(key) {
    const cfg = MODES[key];
    this.state = scalarFromConfig(cfg);
    this.ringTiltCur = cfg.ringTilts.map((t) => [...t]);
    this.ringOpacityCur = [...cfg.ringOpacity];
    this.ringSpinCur = [...cfg.ringSpin];
    this.ringTiltTarget = cfg.ringTilts.map((t) => [...t]);
    this.ringOpacityTarget = [...cfg.ringOpacity];
    this.ringSpinTarget = [...cfg.ringSpin];
  }

  _buildBackground() {
    const mat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      side: THREE.BackSide,
      uniforms: {
        uTime: this.uTime,
        uBass: this.uBass,
        uMid: this.uMid,
        uHigh: this.uTreble,
        uPulse: this.uPulse,
        uIntensity: { value: this.state.nebula },
        uColA: this.uColA,
        uColB: this.uColB,
        uColC: this.uColC,
        uDeepA: this.uDeepA,
        uDeepB: this.uDeepB,
        uLow: this.uLow,
      },
      vertexShader: SH.nebulaVertex,
      fragmentShader: SH.nebulaFragment,
    });
    this.nebulaMat = mat;
    this.nebula = new THREE.Mesh(new THREE.SphereGeometry(70, 48, 32), mat);
    this.nebula.frustumCulled = false;
    this.nebula.renderOrder = -20;
    this.scene.add(this.nebula);
  }

  _buildCore() {
    const coreMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uTime,
        uBass: this.uBass,
        uMid: this.uMid,
        uTreble: this.uTreble,
        uLevel: this.uLevel,
        uPulse: this.uPulse,
        uBeat: this.uBeat,
        uEnergy: { value: 1 },
        uColA: this.uColA,
        uColB: this.uColB,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
      },
      vertexShader: SH.coreVertex,
      fragmentShader: SH.coreFragment,
    });
    this.coreMat = coreMat;
    this.core = new THREE.Mesh(new THREE.SphereGeometry(1.14, 128, 80), coreMat);
    this.core.renderOrder = 2;
    this.scene.add(this.core);

    const haloMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uBass: this.uBass,
        uLevel: this.uLevel,
        uPulse: this.uPulse,
        uIntensity: { value: 1 },
        uColA: this.uColA,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
      },
      vertexShader: SH.haloVertex,
      fragmentShader: SH.haloFragment,
    });
    this.haloMat = haloMat;
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(7.8, 7.8), haloMat);
    this.halo.renderOrder = 4;
    this.scene.add(this.halo);

    this.latticeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.26,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.lattice = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.46, 1), 12), this.latticeMat);
    this.lattice.renderOrder = 2;
    this.scene.add(this.lattice);

    this.latticeOuterMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.latticeOuter = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.86, 0), 10), this.latticeOuterMat);
    this.latticeOuter.renderOrder = 2;
    this.scene.add(this.latticeOuter);
  }

  _buildRings() {
    const defs = [
      { radius: 2.05, half: 0.046, ticks: 128, headSpeed: 0.78, phase: 0.35, sprite: 0.4 },
      { radius: 2.78, half: 0.04, ticks: 152, headSpeed: -0.54, phase: 2.1, sprite: 0.34 },
      { radius: 3.46, half: 0.034, ticks: 176, headSpeed: 0.36, phase: 4.0, sprite: 0.28 },
    ];
    this.rings = defs.map((d, i) => {
      const root = new THREE.Group();
      root.position.y = 0.02;
      const tiltGroup = new THREE.Group();
      const rotor = new THREE.Group();
      tiltGroup.add(rotor);
      root.add(tiltGroup);
      this.scene.add(root);

      const ribbonMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uSpectrum: this.uSpectrum,
          uTime: this.uTime,
          uLevel: this.uLevel,
          uPulse: this.uPulse,
          uColA: this.uColA,
          uColB: this.uColB,
          uColC: this.uColC,
          uColWarm: this.uColWarm,
          uOpacity: { value: this.ringOpacityCur[i] },
          uHead: { value: 0 },
        },
        vertexShader: SH.ribbonVertex,
        fragmentShader: SH.ribbonFragment,
      });
      const ribbon = new THREE.Mesh(makeRibbonGeometry(d.radius, d.half, 256), ribbonMat);
      ribbon.renderOrder = 2;
      rotor.add(ribbon);

      const tickMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uSpectrum: this.uSpectrum,
          uPulse: this.uPulse,
          uColA: this.uColA,
          uColC: this.uColC,
          uColWarm: this.uColWarm,
          uOpacity: { value: this.ringOpacityCur[i] },
        },
        vertexShader: SH.tickVertex,
        fragmentShader: SH.tickFragment,
      });
      const ticks = new THREE.LineSegments(makeTickGeometry(d.radius, d.ticks), tickMat);
      ticks.renderOrder = 2;
      rotor.add(ticks);

      const spriteMat = new THREE.SpriteMaterial({
        map: this.glowTex,
        color: 0xffffff,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 1,
      });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.setScalar(d.sprite);
      sprite.renderOrder = 3;
      rotor.add(sprite);

      return {
        radius: d.radius,
        headSpeed: d.headSpeed,
        phase: d.phase,
        spriteBase: d.sprite,
        root,
        tiltGroup,
        rotor,
        ribbonMat,
        tickMat,
        spriteMat,
        sprite,
      };
    });
  }

  _buildBars() {
    this.barsCount = 144;
    const base = {
      uSpectrum: this.uSpectrum,
      uTime: this.uTime,
      uLevel: this.uLevel,
      uPulse: this.uPulse,
      uColA: this.uColA,
      uColB: this.uColB,
      uColC: this.uColC,
      uColWarm: this.uColWarm,
    };
    this.barsMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        ...base,
        uRadius: { value: this.state.barRadius },
        uBaseY: { value: -2.05 },
        uHeight: { value: this.state.barHeight },
        uOpacity: { value: this.state.barOpacity },
        uMirror: { value: 1 },
      },
      vertexShader: SH.barsVertex,
      fragmentShader: SH.barsFragment,
    });
    this.barsMirrorMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        ...base,
        uRadius: { value: this.state.barRadius },
        uBaseY: { value: -2.05 },
        uHeight: { value: this.state.barHeight },
        uOpacity: { value: this.state.barOpacity },
        uMirror: { value: -1 },
      },
      vertexShader: SH.barsVertex,
      fragmentShader: SH.barsFragment,
    });
    const geo = makeBarsGeometry(this.barsCount);
    this.bars = new THREE.Mesh(geo, this.barsMat);
    this.bars.frustumCulled = false;
    this.bars.renderOrder = 3;
    this.scene.add(this.bars);

    this.barsMirror = new THREE.Mesh(geo, this.barsMirrorMat);
    this.barsMirror.frustumCulled = false;
    this.barsMirror.renderOrder = 1;
    this.scene.add(this.barsMirror);
  }

  _buildPool() {
    this.poolMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uSpectrum: this.uSpectrum,
        uTime: this.uTime,
        uBass: this.uBass,
        uMid: this.uMid,
        uTreble: this.uTreble,
        uLevel: this.uLevel,
        uPulse: this.uPulse,
        uBeat: this.uBeat,
        uColA: this.uColA,
        uColB: this.uColB,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
        uDeepA: this.uDeepA,
        uDeepB: this.uDeepB,
        uLow: this.uLow,
        uBarRadius: this.uBarRadius,
        uRipples: { value: this.ripples },
      },
      vertexShader: SH.poolVertex,
      fragmentShader: SH.poolFragment,
    });
    const pool = new THREE.Mesh(new THREE.CircleGeometry(7.8, 128), this.poolMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = -2.05;
    pool.renderOrder = 0;
    this.pool = pool;
    this.scene.add(pool);
  }

  _buildParticles() {
    const rng = mulberry32(20261221);

    // ---- 远景星尘 ----
    const starCount = 2400;
    const sPos = new Float32Array(starCount * 3);
    const sSize = new Float32Array(starCount);
    const sSeed = new Float32Array(starCount);
    const sMix = new Float32Array(starCount);
    for (let i = 0; i < starCount; i++) {
      const z = rng() * 2 - 1;
      const a = rng() * TAU;
      const rxy = Math.sqrt(Math.max(0, 1 - z * z));
      const rad = 9 + Math.pow(rng(), 0.72) * 28;
      sPos[i * 3] = Math.cos(a) * rxy * rad;
      sPos[i * 3 + 1] = z * rad * 0.85;
      sPos[i * 3 + 2] = Math.sin(a) * rxy * rad;
      sSize[i] = 0.85 + Math.pow(rng(), 2.1) * 3.1;
      sSeed[i] = rng();
      sMix[i] = rng();
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sSize, 1));
    starGeo.setAttribute('aSeed', new THREE.BufferAttribute(sSeed, 1));
    starGeo.setAttribute('aMix', new THREE.BufferAttribute(sMix, 1));
    this.starsMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uBass: this.uBass,
        uTreble: this.uTreble,
        uPulse: this.uPulse,
        uPixelRatio: this.uPixelRatio,
        uSizeScale: { value: 1.0 },
        uSwirl: { value: 0.012 },
        uSpread: { value: 0.2 },
        uOpacity: { value: 0.9 },
        uStarShape: { value: 1 },
        uColA: this.uColA,
        uColB: this.uColB,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
      },
      vertexShader: SH.particlesVertex,
      fragmentShader: SH.particlesFragment,
    });
    this.stars = new THREE.Points(starGeo, this.starsMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -6;
    this.scene.add(this.stars);

    // ---- 螺旋星系盘 ----
    const galCount = 2700;
    const gPos = new Float32Array(galCount * 3);
    const gSize = new Float32Array(galCount);
    const gSeed = new Float32Array(galCount);
    const gMix = new Float32Array(galCount);
    const arms = 4;
    for (let i = 0; i < galCount; i++) {
      const t = Math.pow(rng(), 0.62);
      const radius = 2.3 + t * 8.0;
      const arm = i % arms;
      const scatter = gauss(rng) * (0.22 + 0.3 * t);
      const angle = arm * (TAU / arms) + t * 4.3 + scatter + radius * 0.11;
      gPos[i * 3] = Math.cos(angle) * radius + gauss(rng) * 0.16;
      gPos[i * 3 + 1] = gauss(rng) * (0.1 + 0.5 * (1 - t * 0.7));
      gPos[i * 3 + 2] = Math.sin(angle) * radius + gauss(rng) * 0.16;
      gSize[i] = (0.72 + Math.pow(rng(), 2.0) * 2.5) * (1.08 - t * 0.44);
      gSeed[i] = rng();
      gMix[i] = clamp(0.08 + 0.8 * rng() + 0.12 * (1 - t), 0, 1);
    }
    const galGeo = new THREE.BufferGeometry();
    galGeo.setAttribute('position', new THREE.BufferAttribute(gPos, 3));
    galGeo.setAttribute('aSize', new THREE.BufferAttribute(gSize, 1));
    galGeo.setAttribute('aSeed', new THREE.BufferAttribute(gSeed, 1));
    galGeo.setAttribute('aMix', new THREE.BufferAttribute(gMix, 1));
    this.galaxyMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uBass: this.uBass,
        uTreble: this.uTreble,
        uPulse: this.uPulse,
        uPixelRatio: this.uPixelRatio,
        uSizeScale: { value: 1.05 },
        uSwirl: { value: this.state.galaxySpin },
        uSpread: { value: 1.0 },
        uOpacity: { value: this.state.galaxyOpacity },
        uStarShape: { value: 0 },
        uColA: this.uColA,
        uColB: this.uColB,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
      },
      vertexShader: SH.particlesVertex,
      fragmentShader: SH.particlesFragment,
    });
    this.galaxyPoints = new THREE.Points(galGeo, this.galaxyMat);
    this.galaxyPoints.frustumCulled = false;
    this.galaxyPoints.renderOrder = -4;
    this.galaxyGroup = new THREE.Group();
    this.galaxyGroup.position.y = 0.15;
    this.galaxyGroup.rotation.x = this.state.galaxyTiltX;
    this.galaxyGroup.rotation.z = this.state.galaxyTiltZ;
    this.galaxyGroup.scale.setScalar(this.state.galaxyScale);
    this.galaxyGroup.add(this.galaxyPoints);
    this.scene.add(this.galaxyGroup);

    // ---- 近景悬浮光斑 ----
    const dustCount = 160;
    const dPos = new Float32Array(dustCount * 3);
    const dSize = new Float32Array(dustCount);
    const dSeed = new Float32Array(dustCount);
    const dMix = new Float32Array(dustCount);
    for (let i = 0; i < dustCount; i++) {
      const a = rng() * TAU;
      const rad = 3.0 + Math.pow(rng(), 0.65) * 6.0;
      dPos[i * 3] = Math.cos(a) * rad;
      dPos[i * 3 + 1] = -1.2 + rng() * 5.0;
      dPos[i * 3 + 2] = Math.sin(a) * rad;
      dSize[i] = 5 + Math.pow(rng(), 1.6) * 12;
      dSeed[i] = rng();
      dMix[i] = rng();
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
    dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dSize, 1));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dSeed, 1));
    dustGeo.setAttribute('aMix', new THREE.BufferAttribute(dMix, 1));
    this.dustMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uTreble: this.uTreble,
        uBass: this.uBass,
        uPulse: this.uPulse,
        uPixelRatio: this.uPixelRatio,
        uSizeScale: { value: 1.0 },
        uOpacity: { value: this.state.dust },
        uColA: this.uColA,
        uColC: this.uColC,
        uColWarm: this.uColWarm,
      },
      vertexShader: SH.dustVertex,
      fragmentShader: SH.dustFragment,
    });
    this.dust = new THREE.Points(dustGeo, this.dustMat);
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 6;
    this.scene.add(this.dust);
  }

  _buildShockwaves() {
    this.shockGroup = new THREE.Group();
    this.shockGroup.position.y = -2.0;
    this.scene.add(this.shockGroup);
    const geo = new THREE.RingGeometry(0.975, 1.0, 180);
    this.shocks = [0, 1, 2].map(() => {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 1;
      mesh.visible = false;
      this.shockGroup.add(mesh);
      return { mesh, mat, age: 2, strength: 0 };
    });
  }

  _initPost() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), this.state.bloomStrength, this.state.bloomRadius, this.state.bloomThreshold);
    this.opticsPass = new ShaderPass(SH.opticsShader);
    this.opticsPass.uniforms.uTime = this.uTime;
    this.outputPass = new OutputPass();
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.opticsPass);
    this.composer.addPass(this.outputPass);
  }

  _bindEvents() {
    this._onPointerMove = (e) => {
      if (this.mini) return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      this.pointerTarget.x = clamp((e.clientX / w) * 2 - 1, -1, 1);
      this.pointerTarget.y = clamp((e.clientY / h) * 2 - 1, -1, 1);
    };
    this._onPointerLeave = () => {
      this.pointerTarget.x = 0;
      this.pointerTarget.y = 0;
    };
    this._onResize = () => this.resize();
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    document.addEventListener('pointerleave', this._onPointerLeave);
    window.addEventListener('blur', this._onPointerLeave);
    window.addEventListener('resize', this._onResize);
  }

  resize() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this._size.w = w;
    this._size.h = h;
    this.pixelRatio = PR_PARAM ?? Math.min(window.devicePixelRatio || 1, 1.5);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._appliedShift = -1;
    this._applyViewShift(this.state?.camShiftY || 0);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    this.uPixelRatio.value = this.pixelRatio;
    if (this.opticsPass) {
      this.opticsPass.uniforms.uAspect.value = w / h;
    }
  }

  setMode(key) {
    if (!MODES[key] || key === this.targetKey) return;
    const cfg = MODES[key];
    this.targetKey = key;
    this.targetCfg = cfg;
    for (const k of COLOR_KEYS) this.targetColors[k].set(cfg.colors[k]);
    this.ringTiltTarget = cfg.ringTilts.map((t) => [...t]);
    this.ringOpacityTarget = [...cfg.ringOpacity];
    this.ringSpinTarget = [...cfg.ringSpin];
  }

  setBloomScale(value) {
    this.bloomScale = clamp(Number(value) || 1, 0.35, 1.9);
  }

  setAutoOrbit(enabled) {
    this.autoOrbit = !!enabled;
  }

  setMini(enabled) {
    this.mini = !!enabled;
    if (this.mini) {
      this.pointerTarget.x = 0;
      this.pointerTarget.y = 0;
    }
  }

  // 小屏模式下通过镜头位移把画面主体抬升到 Dock 上方的可视区域
  _applyViewShift(shiftY) {
    const val = Math.max(0, Number(shiftY) || 0);
    if (Math.abs(val - this._appliedShift) < 0.0003) return;
    this._appliedShift = val;
    const w = this._size.w || Math.max(1, window.innerWidth);
    const h = this._size.h || Math.max(1, window.innerHeight);
    if (val > 0.0004) {
      this.camera.setViewOffset(w, h, 0, val * h, w, h);
    } else {
      this.camera.clearViewOffset();
    }
  }

  triggerBeat(strength = 1) {
    const st = clamp(strength, 0, 1.2);
    this.beatE = Math.max(this.beatE, st);
    this.camKick = Math.max(this.camKick, st);

    this.ripples[this.rippleIndex] = 0;
    this.rippleIndex = (this.rippleIndex + 1) % this.ripples.length;

    const shock = this.shocks[this.shockIndex];
    shock.age = 0;
    shock.strength = st;
    this.shockIndex = (this.shockIndex + 1) % this.shocks.length;
  }

  update(dt) {
    const eng = this.engine;
    const t = (this.time += dt);
    const cfg = this.targetCfg;
    const s = this.state;
    const mBlend = 1 - Math.exp(-dt * 2.3);

    // 连续插值到目标场景参数
    const colorMorph = 1 - Math.exp(-dt * 1.8);
    const miniTarget = this.mini ? 1 : 0;
    this.miniMix += (miniTarget - this.miniMix) * (1 - Math.exp(-dt * 3.2));
    if (Math.abs(miniTarget - this.miniMix) < 0.0005) this.miniMix = miniTarget;
    const target = scalarFromConfig(cfg, this.miniMix);
    for (const k of SCALAR_KEYS) s[k] += (target[k] - s[k]) * mBlend;
    for (const k of COLOR_KEYS) this.colors[k].lerp(this.targetColors[k], colorMorph);
    for (let i = 0; i < 3; i++) {
      this.ringTiltCur[i][0] += (this.ringTiltTarget[i][0] - this.ringTiltCur[i][0]) * mBlend;
      this.ringTiltCur[i][1] += (this.ringTiltTarget[i][1] - this.ringTiltCur[i][1]) * mBlend;
      this.ringOpacityCur[i] += (this.ringOpacityTarget[i] - this.ringOpacityCur[i]) * mBlend;
      this.ringSpinCur[i] += (this.ringSpinTarget[i] - this.ringSpinCur[i]) * mBlend;
    }

    if (this.intro > 0) this.intro = Math.max(0, this.intro - dt / 1.9);
    const introEase = this.intro * this.intro * this.intro;
    this.beatE *= Math.exp(-dt * 4.1);
    if (this.beatE < 0.0005) this.beatE = 0;
    this.camKick *= Math.exp(-dt * 8.5);
    if (this.camKick < 0.0005) this.camKick = 0;

    const pBlend = 1 - Math.exp(-dt * 3.4);
    this.pointer.x += (this.pointerTarget.x - this.pointer.x) * pBlend;
    this.pointer.y += (this.pointerTarget.y - this.pointer.y) * pBlend;

    // 96 段频谱 → 数据纹理
    const bands = eng.bands;
    for (let i = 0; i < 96; i++) {
      this.spectrumData[i] = Math.round(clamp(bands[i], 0, 1) * 255);
    }
    this.spectrumTex.needsUpdate = true;

    // 共享音频 uniform
    this.uTime.value = t;
    this.uBass.value = eng.bass;
    this.uMid.value = eng.mid;
    this.uTreble.value = eng.treble;
    this.uLevel.value = eng.level;
    this.uPulse.value = eng.pulse;
    this.uBeat.value = this.beatE;

    // ---------- 摄像机 ----------
    const sway = this.autoOrbit ? Math.sin(t * 0.068) * s.camSway : 0;
    const angle = s.camAngle + sway + this.pointer.x * 0.34;
    const dist = s.camDist + this.pointer.y * 0.36 + introEase * 3.6 - this.camKick * 0.16 - eng.pulse * 0.05;
    const height = s.camHeight - this.pointer.y * 0.5 + Math.sin(t * 0.11) * 0.12 + introEase * 0.55 + eng.bass * 0.05;
    this.camera.position.set(Math.sin(angle) * dist, height, Math.cos(angle) * dist);
    this.camera.lookAt(s.camShiftX + this.pointer.x * 0.16, s.camLookY + this.pointer.x * 0.015, 0);
    this.camera.rotateZ(-this.pointer.x * 0.028 + Math.sin(t * 0.09) * 0.008 - eng.balance * 0.02);
    const fov = s.camFov - this.camKick * 0.6 - eng.pulse * 0.22 + introEase * 2.6;
    if (Math.abs(this.camera.fov - fov) > 0.004) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this._applyViewShift(s.camShiftY);

    // ---------- 星云天穹 ----------
    this.nebula.position.copy(this.camera.position);
    this.nebulaMat.uniforms.uIntensity.value = s.nebula;

    // ---------- 引力核心 ----------
    const coreY = 0.05 + Math.sin(t * 0.75) * 0.055 + eng.bass * 0.045;
    const coreScale = s.coreScale * (1 + eng.level * 0.04 + eng.pulse * 0.035);
    this.core.position.y = coreY;
    this.core.scale.setScalar(coreScale);
    this.core.rotation.y = t * 0.1 + Math.sin(t * 0.17) * 0.08;
    this.core.rotation.x = Math.sin(t * 0.13) * 0.1;
    this.coreMat.uniforms.uEnergy.value = s.coreEnergy;

    this.halo.position.copy(this.core.position);
    this.halo.quaternion.copy(this.camera.quaternion);
    this.halo.scale.setScalar(coreScale * (1 + eng.bass * 0.16 + this.beatE * 0.18));
    this.haloMat.uniforms.uIntensity.value = 1.0;

    this.lattice.position.copy(this.core.position);
    this.lattice.rotation.set(Math.sin(t * 0.12) * 0.16, -t * 0.065, Math.sin(t * 0.09) * 0.12);
    this.lattice.scale.setScalar(coreScale * (1 + eng.mid * 0.07 + eng.pulse * 0.04));
    this.latticeMat.color.copy(this.colors.a).lerp(this.colors.c, 0.2).multiplyScalar(0.8 + this.beatE * 0.55);
    this.latticeMat.opacity = clamp(0.09 + eng.mid * 0.05 + this.beatE * 0.11, 0, 0.45);

    this.latticeOuter.position.copy(this.core.position);
    this.latticeOuter.rotation.set(t * 0.03, t * 0.045, -t * 0.025);
    this.latticeOuter.scale.setScalar(coreScale * (1 + eng.treble * 0.09 + this.beatE * 0.05));
    this.latticeOuterMat.color.copy(this.colors.b).lerp(this.colors.a, 0.45).multiplyScalar(0.7 + this.beatE * 0.4);
    this.latticeOuterMat.opacity = clamp(0.055 + eng.treble * 0.045 + this.beatE * 0.09, 0, 0.35);

    // ---------- 三层星环 ----------
    for (let i = 0; i < 3; i++) {
      const r = this.rings[i];
      r.tiltGroup.rotation.x += (this.ringTiltCur[i][0] - r.tiltGroup.rotation.x) * mBlend;
      r.tiltGroup.rotation.z += (this.ringTiltCur[i][1] - r.tiltGroup.rotation.z) * mBlend;
      const spin = this.ringSpinCur[i] * (0.5 + eng.mid * 1.7 + eng.pulse * 0.85);
      r.rotor.rotation.y += dt * spin * 1.9;
      r.tiltGroup.scale.setScalar(s.ringScale);

      const op = this.ringOpacityCur[i];
      const headPhase = r.phase + t * r.headSpeed * (0.72 + eng.mid * 0.55) + Math.sin(t * 0.37 + i * 1.7) * 0.14;
      const head = (((headPhase % TAU) + TAU) % TAU) / TAU;
      r.ribbonMat.uniforms.uHead.value = head;
      r.ribbonMat.uniforms.uOpacity.value = op;
      r.tickMat.uniforms.uOpacity.value = op;

      const ha = head * TAU;
      r.sprite.position.set(Math.cos(ha) * r.radius, 0.035, Math.sin(ha) * r.radius);
      r.sprite.scale.setScalar(r.spriteBase * (1 + eng.pulse * 0.3 + eng.bass * 0.08));
      r.spriteMat.color.copy(this.colors.warm).lerp(this.colors.a, 0.55).multiplyScalar(0.8 + eng.pulse * 0.65);
      r.spriteMat.opacity = clamp(0.52 + 0.2 * Math.sin(t * 2.6 + i) + op * 0.14, 0, 1);
    }

    // ---------- 径向频谱柱 ----------
    this.uBarRadius.value = s.barRadius;
    for (const mat of [this.barsMat, this.barsMirrorMat]) {
      mat.uniforms.uRadius.value = s.barRadius;
      mat.uniforms.uHeight.value = s.barHeight;
      mat.uniforms.uOpacity.value = s.barOpacity;
    }
    const barsRot = 0.55 + t * s.barSpin * (1.0 + eng.mid * 0.9);
    this.bars.rotation.y = barsRot;
    this.barsMirror.rotation.y = barsRot;

    // ---------- 观测池与涟漪 ----------
    for (let i = 0; i < 3; i++) {
      if (this.ripples[i] < 1.5) this.ripples[i] = Math.min(2, this.ripples[i] + dt * 0.8);
    }
    this.poolMat.uniforms.uRipples.value = this.ripples;

    // ---------- 节拍冲击波 ----------
    for (const sh of this.shocks) {
      sh.age += dt * 1.06;
      if (sh.age < 1.0) {
        const e = 1 - Math.pow(1 - sh.age, 3);
        sh.mesh.visible = true;
        sh.mesh.scale.setScalar(0.9 + e * 3.7);
        sh.mat.opacity = Math.pow(1 - sh.age, 2.6) * 0.52 * sh.strength;
        this._tmpColor.copy(this.colors.a).lerp(this.colors.c, 0.38).multiplyScalar(0.9 + 0.35 * sh.strength);
        sh.mat.color.copy(this._tmpColor);
      } else {
        sh.mesh.visible = false;
        sh.mat.opacity = 0;
      }
    }

    // ---------- 粒子 ----------
    this.starsMat.uniforms.uOpacity.value = 0.82 + eng.treble * 0.18;
    this.galaxyGroup.rotation.x += (s.galaxyTiltX - this.galaxyGroup.rotation.x) * mBlend;
    this.galaxyGroup.rotation.z += (s.galaxyTiltZ - this.galaxyGroup.rotation.z) * mBlend;
    this.galaxyGroup.rotation.y = t * 0.035;
    this.galaxyGroup.scale.setScalar(s.galaxyScale);
    this.galaxyGroup.position.y = 0.18 - s.galaxyScale * 0.12;
    this.galaxyMat.uniforms.uSwirl.value = s.galaxySpin;
    this.galaxyMat.uniforms.uOpacity.value = s.galaxyOpacity * (0.76 + 0.24 * eng.mid);
    this.galaxyMat.uniforms.uSizeScale.value = 1.02 + eng.level * 0.1;
    this.dustMat.uniforms.uOpacity.value = s.dust * (0.72 + 0.28 * eng.treble);
    this.dustMat.uniforms.uSizeScale.value = 1.0 + eng.treble * 0.08;

    // ---------- 后处理 ----------
    this.bloomPass.strength = s.bloomStrength * this.bloomScale + eng.level * 0.12 + this.beatE * 0.26;
    this.bloomPass.radius = s.bloomRadius + eng.bass * 0.03;
    this.bloomPass.threshold = s.bloomThreshold;
    this.renderer.toneMappingExposure = s.exposure + this.beatE * 0.05 + eng.level * 0.03;
    this.opticsPass.uniforms.uAberration.value = s.aberration + this.beatE * 0.0028 + eng.treble * 0.0008;
    this.opticsPass.uniforms.uPulse.value = this.beatE;
    this.opticsPass.uniforms.uGrain.value = s.grain;
    this.opticsPass.uniforms.uVignette.value = s.vignette;

    this.composer.render();
  }

  dispose() {
    window.removeEventListener('pointermove', this._onPointerMove);
    document.removeEventListener('pointerleave', this._onPointerLeave);
    window.removeEventListener('blur', this._onPointerLeave);
    window.removeEventListener('resize', this._onResize);
    this.renderer.dispose();
  }
}