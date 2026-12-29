import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import {
  CinemaWebglEnvironment,
  CinemaWebglHeroType,
  CinemaWebglSceneSpec,
} from '../types/studio';
import { buildStoryWorld, type StoryWorldAnimHandle } from './cinemaWorldBuilders';
import { isRoadEnvironment } from './cinemaWorldSpec';

// Pre-allocated math helpers (zero per-frame GC churn)
const _dummy = new THREE.Object3D();
const _colorTmp = new THREE.Color();
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _reflMatrix = new THREE.Matrix4();
const _currViewProj = new THREE.Matrix4();
const _currInvViewProj = new THREE.Matrix4();
const _prevViewProj = new THREE.Matrix4();
const _biasMatrix = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0
);

const ROAD_HALF_WIDTH = 5.4;
const SHOULDER_WIDTH = 2.0;
const ROAD_LENGTH = 230;
const LAMP_COUNT = 8;

interface PBRMapSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  maskMap?: THREE.CanvasTexture;
}

// =========================================================================
// PASS 4: Fixed-Timestep Verlet Particle & Distance-Constraint Solver
// Drives hanging mudflaps, fluttering roof straps, swaying power cables & lantern
// =========================================================================
class VerletChain {
  public pos: THREE.Vector3[];
  public prev: THREE.Vector3[];
  public segLen: number;
  public pinStart: boolean;
  public pinEnd: boolean;
  public damping: number;
  private startAnchor = new THREE.Vector3();
  private endAnchor = new THREE.Vector3();

  constructor(
    count: number,
    segLen: number,
    start: THREE.Vector3,
    dir: THREE.Vector3,
    pinStart = true,
    pinEnd = false,
    damping = 0.96
  ) {
    this.segLen = segLen;
    this.pinStart = pinStart;
    this.pinEnd = pinEnd;
    this.damping = damping;
    this.pos = [];
    this.prev = [];
    this.startAnchor.copy(start);
    for (let i = 0; i < count; i++) {
      const p = start.clone().addScaledVector(dir, i * segLen);
      this.pos.push(p);
      this.prev.push(p.clone());
    }
    this.endAnchor.copy(this.pos[count - 1]);
  }

  public setAnchors(start: THREE.Vector3, end?: THREE.Vector3) {
    this.startAnchor.copy(start);
    if (end) this.endAnchor.copy(end);
  }

  public resetStraight(start: THREE.Vector3, endOrDir: THREE.Vector3, isEndPoint = false) {
    this.startAnchor.copy(start);
    const n = this.pos.length;
    if (isEndPoint) {
      this.endAnchor.copy(endOrDir);
      for (let i = 0; i < n; i++) {
        const t = n > 1 ? i / (n - 1) : 0;
        this.pos[i].lerpVectors(start, endOrDir, t);
        this.pos[i].y -= Math.sin(t * Math.PI) * 0.55;
        this.prev[i].copy(this.pos[i]);
      }
    } else {
      for (let i = 0; i < n; i++) {
        this.pos[i].copy(start).addScaledVector(endOrDir, i * this.segLen);
        this.prev[i].copy(this.pos[i]);
      }
      this.endAnchor.copy(this.pos[n - 1]);
    }
  }

  public step(dt: number, accelX: number, accelY: number, accelZ: number, iterations = 4) {
    const clampedDt = Math.min(0.033, Math.max(0.004, dt));
    const dt2 = clampedDt * clampedDt;
    const n = this.pos.length;

    for (let i = 0; i < n; i++) {
      if ((i === 0 && this.pinStart) || (i === n - 1 && this.pinEnd)) continue;
      const p = this.pos[i];
      const pr = this.prev[i];
      const vx = (p.x - pr.x) * this.damping;
      const vy = (p.y - pr.y) * this.damping;
      const vz = (p.z - pr.z) * this.damping;
      pr.copy(p);
      p.x += vx + accelX * dt2;
      p.y += vy + accelY * dt2;
      p.z += vz + accelZ * dt2;
    }

    for (let it = 0; it < iterations; it++) {
      if (this.pinStart) {
        this.pos[0].copy(this.startAnchor);
        this.prev[0].copy(this.startAnchor);
      }
      if (this.pinEnd) {
        this.pos[n - 1].copy(this.endAnchor);
        this.prev[n - 1].copy(this.endAnchor);
      }
      for (let i = 0; i < n - 1; i++) {
        const a = this.pos[i];
        const b = this.pos[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.0001;
        const diff = (dist - this.segLen) / dist;

        const aFixed = i === 0 && this.pinStart;
        const bFixed = i + 1 === n - 1 && this.pinEnd;
        if (!aFixed && !bFixed) {
          a.x += dx * diff * 0.5;
          a.y += dy * diff * 0.5;
          a.z += dz * diff * 0.5;
          b.x -= dx * diff * 0.5;
          b.y -= dy * diff * 0.5;
          b.z -= dz * diff * 0.5;
        } else if (aFixed && !bFixed) {
          b.x -= dx * diff;
          b.y -= dy * diff;
          b.z -= dz * diff;
        } else if (!aFixed && bFixed) {
          a.x += dx * diff;
          a.y += dy * diff;
          a.z += dz * diff;
        }
      }
    }
  }
}

interface VerletRibbonHandle {
  chain: VerletChain;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  widthAxis: 'x' | 'y';
  halfWidth: number;
  localAnchor: THREE.Vector3;
  kind: 'mudflap' | 'strap' | 'lantern-cord';
  phase: number;
}

interface VerletCableHandle {
  chain: VerletChain;
  line: THREE.Line;
  geo: THREE.BufferGeometry;
  lampAIdx: number;
  lampBIdx: number;
  side: number;
}

interface LampAnchor {
  position: THREE.Vector3;
  bulbPos: THREE.Vector3;
  side: number;
  baseZ: number;
  poleMesh: THREE.Group;
  cone: THREE.Mesh;
  light: THREE.PointLight;
  mat: THREE.ShaderMaterial;
}

interface ActiveCinemaScene {
  key: string;
  spec: CinemaWebglSceneSpec;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  mirrorCamera: THREE.PerspectiveCamera;
  roadMesh: THREE.Mesh;
  roadMat: THREE.ShaderMaterial;
  heroGroup: THREE.Group;
  chassisGroup: THREE.Group;
  wheelMeshes: THREE.Object3D[];
  lampAnchors: LampAnchor[];
  headlightCones: THREE.Mesh[];
  headlightMats: THREE.ShaderMaterial[];
  headlightSpotL: THREE.SpotLight;
  headlightSpotR: THREE.SpotLight;
  headlightWorldL: THREE.Vector3;
  headlightWorldR: THREE.Vector3;
  headlightDirWorld: THREE.Vector3;
  verletRibbons: VerletRibbonHandle[];
  verletCables: VerletCableHandle[];
  lanternMesh?: THREE.Object3D;
  lastElapsedSec: number;
  hasPrevCamera: boolean;
  rainPoints: THREE.LineSegments;
  rainMat: THREE.ShaderMaterial;
  mistGroup: THREE.Group;
  mistMats: THREE.ShaderMaterial[];
  forestGroup: THREE.Group;
  propGroup: THREE.Group;
  wipers: THREE.Object3D[];
  disposables: Array<{ dispose: () => void }>;
}

interface ActiveStoryWorldScene {
  key: string;
  spec: CinemaWebglSceneSpec;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  mirrorCamera: THREE.PerspectiveCamera;
  world: StoryWorldAnimHandle;
  hasPrevCamera: boolean;
  lastElapsedSec: number;
  disposables: Array<{ dispose: () => void }>;
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function buildSobelNormalCanvas(heightCanvas: HTMLCanvasElement, strength = 2.6): HTMLCanvasElement {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const hCtx = heightCanvas.getContext('2d')!;
  const src = hCtx.getImageData(0, 0, w, h).data;

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const oCtx = out.getContext('2d')!;
  const dstImg = oCtx.createImageData(w, h);
  const dst = dstImg.data;

  const sample = (x: number, y: number): number => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const l = sample(x - 1, y);
      const bl = sample(x - 1, y + 1);
      const t = sample(x, y - 1);
      const b = sample(x, y + 1);
      const tr = sample(x + 1, y - 1);
      const r = sample(x + 1, y);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dZ = 1.0;
      const invLen = 1 / Math.sqrt(dX * dX + dY * dY + dZ * dZ);

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round((dX * invLen * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((dY * invLen * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((dZ * invLen * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }
  oCtx.putImageData(dstImg, 0, 0);
  return out;
}

function configureTex(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX: number,
  repeatY: number,
  anisotropy: number
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.max(1, Math.min(8, anisotropy));
  tex.needsUpdate = true;
  return tex;
}

// =========================================================================
// PASS 2: Procedural PBR Texture Generators (Zero external assets / 404s)
// =========================================================================
function createAsphaltPBR(anisotropy: number): PBRMapSet {
  const size = 512;
  const rng = mulberry32(4219);

  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  const puddleC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = puddleC.width = size;
  colorC.height = roughC.height = heightC.height = puddleC.height = size;

  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;
  const pCtx = puddleC.getContext('2d')!;

  // Base dark wet asphalt
  cCtx.fillStyle = '#1b1e24';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#707070';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);
  pCtx.fillStyle = '#121212';
  pCtx.fillRect(0, 0, size, size);

  // Aggregate mineral speckle
  for (let i = 0; i < 9500; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const sz = 1 + rng() * 2.2;
    const v = 18 + Math.floor(rng() * 38);
    cCtx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    cCtx.fillRect(x, y, sz, sz);
    const rv = 85 + Math.floor(rng() * 90);
    rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    rCtx.fillRect(x, y, sz, sz);
    const hv = 100 + Math.floor(rng() * 70);
    hCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hCtx.fillRect(x, y, sz, sz);
  }

  // Worn tire tracks running longitudinally
  for (const trackX of [size * 0.25, size * 0.37, size * 0.63, size * 0.75]) {
    const grad = cCtx.createLinearGradient(trackX - 28, 0, trackX + 28, 0);
    grad.addColorStop(0, 'rgba(8,10,13,0)');
    grad.addColorStop(0.5, 'rgba(8,10,13,0.45)');
    grad.addColorStop(1, 'rgba(8,10,13,0)');
    cCtx.fillStyle = grad;
    cCtx.fillRect(trackX - 28, 0, 56, size);

    const rGrad = rCtx.createLinearGradient(trackX - 26, 0, trackX + 26, 0);
    rGrad.addColorStop(0, 'rgba(38,38,38,0)');
    rGrad.addColorStop(0.5, 'rgba(38,38,38,0.65)');
    rGrad.addColorStop(1, 'rgba(38,38,38,0)');
    rCtx.fillStyle = rGrad;
    rCtx.fillRect(trackX - 26, 0, 52, size);
  }

  // Branching fracture cracks in asphalt
  for (let c = 0; c < 18; c++) {
    let cx = rng() * size;
    let cy = rng() * size;
    cCtx.strokeStyle = 'rgba(6,7,9,0.88)';
    cCtx.lineWidth = 1 + rng() * 1.8;
    hCtx.strokeStyle = 'rgba(18,18,18,0.95)';
    hCtx.lineWidth = 1.4 + rng() * 1.8;
    rCtx.strokeStyle = 'rgba(220,220,220,0.6)';
    rCtx.lineWidth = 1.2;

    cCtx.beginPath();
    hCtx.beginPath();
    rCtx.beginPath();
    cCtx.moveTo(cx, cy);
    hCtx.moveTo(cx, cy);
    rCtx.moveTo(cx, cy);
    const segs = 6 + Math.floor(rng() * 8);
    for (let s = 0; s < segs; s++) {
      cx += (rng() - 0.5) * 44;
      cy += (rng() - 0.35) * 54;
      cCtx.lineTo(cx, cy);
      hCtx.lineTo(cx, cy);
      rCtx.lineTo(cx, cy);
    }
    cCtx.stroke();
    hCtx.stroke();
    rCtx.stroke();
  }

  // Organic puddle mask + glossy puddle roughness
  for (let p = 0; p < 16; p++) {
    const px = rng() * size;
    const py = rng() * size;
    const rx = 38 + rng() * 84;
    const ry = 48 + rng() * 110;
    const grad = pCtx.createRadialGradient(px, py, rx * 0.12, px, py, Math.max(rx, ry));
    grad.addColorStop(0, 'rgba(255,255,255,0.96)');
    grad.addColorStop(0.62, 'rgba(235,235,235,0.72)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    pCtx.fillStyle = grad;
    pCtx.beginPath();
    pCtx.ellipse(px, py, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
    pCtx.fill();

    // Mirror-smooth dark roughness inside puddles
    const rg = rCtx.createRadialGradient(px, py, rx * 0.1, px, py, Math.max(rx, ry));
    rg.addColorStop(0, 'rgba(10,10,10,0.95)');
    rg.addColorStop(0.7, 'rgba(22,22,22,0.5)');
    rg.addColorStop(1, 'rgba(10,10,10,0)');
    rCtx.fillStyle = rg;
    rCtx.beginPath();
    rCtx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    rCtx.fill();
  }

  // Road shoulder double lines + center dashed markings
  cCtx.fillStyle = 'rgba(218, 220, 212, 0.72)';
  cCtx.fillRect(size * 0.045, 0, 9, size);
  cCtx.fillRect(size * 0.938, 0, 9, size);
  cCtx.fillStyle = 'rgba(234, 185, 76, 0.8)';
  for (let dy = 0; dy < size; dy += 128) {
    cCtx.fillRect(size * 0.491, dy + 16, 10, 68);
  }

  const normalC = buildSobelNormalCanvas(heightC, 2.8);
  return {
    map: configureTex(colorC, true, 1, 10, anisotropy),
    roughnessMap: configureTex(roughC, false, 1, 10, anisotropy),
    normalMap: configureTex(normalC, false, 1, 10, anisotropy),
    maskMap: configureTex(puddleC, false, 1, 6, anisotropy),
  };
}

function createMuddyVehiclePBR(
  bodyHex: string,
  stripeHex: string,
  anisotropy: number
): PBRMapSet {
  const size = 512;
  const rng = mulberry32(9913);

  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;

  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;

  // Base painted wet metal (glossy upper panel)
  cCtx.fillStyle = bodyHex;
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#383838'; // Wet clear-coat sheen
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  // Decorative vintage stripe band
  cCtx.fillStyle = stripeHex;
  cCtx.fillRect(0, size * 0.44, size, size * 0.085);
  cCtx.fillStyle = 'rgba(245, 240, 224, 0.78)';
  cCtx.fillRect(0, size * 0.535, size, size * 0.025);

  // Vertical sheet-metal seams & rivets
  cCtx.strokeStyle = 'rgba(0,0,0,0.34)';
  cCtx.lineWidth = 2;
  hCtx.strokeStyle = 'rgba(42,42,42,0.85)';
  hCtx.lineWidth = 2;
  for (let x = 0; x < size; x += 64) {
    cCtx.beginPath();
    cCtx.moveTo(x, 0);
    cCtx.lineTo(x, size);
    cCtx.stroke();
    hCtx.beginPath();
    hCtx.moveTo(x, 0);
    hCtx.lineTo(x, size);
    hCtx.stroke();

    for (let y = 16; y < size; y += 32) {
      hCtx.fillStyle = '#d4d4d4';
      hCtx.beginPath();
      hCtx.arc(x + 6, y, 2, 0, Math.PI * 2);
      hCtx.fill();
    }
  }

  // Mud splatter gradient from the lower chassis upward (UV v=0 bottom)
  const mudGrad = cCtx.createLinearGradient(0, size * 0.56, 0, size);
  mudGrad.addColorStop(0, 'rgba(74, 52, 34, 0)');
  mudGrad.addColorStop(0.55, 'rgba(66, 46, 30, 0.62)');
  mudGrad.addColorStop(1, 'rgba(46, 32, 20, 0.94)');
  cCtx.fillStyle = mudGrad;
  cCtx.fillRect(0, size * 0.56, size, size * 0.44);

  const mudRoughGrad = rCtx.createLinearGradient(0, size * 0.52, 0, size);
  mudRoughGrad.addColorStop(0, 'rgba(180,180,180,0)');
  mudRoughGrad.addColorStop(1, 'rgba(235,235,235,0.92)');
  rCtx.fillStyle = mudRoughGrad;
  rCtx.fillRect(0, size * 0.52, size, size * 0.48);

  // Splatter droplets & grime streaks
  for (let i = 0; i < 650; i++) {
    const x = rng() * size;
    const y = size * (0.42 + Math.pow(rng(), 0.72) * 0.58);
    const rad = 1.5 + rng() * 11 * ((y - size * 0.4) / (size * 0.6));
    const dark = 36 + Math.floor(rng() * 44);
    cCtx.fillStyle = `rgba(${dark + 26}, ${dark + 12}, ${dark - 6}, ${0.28 + rng() * 0.55})`;
    cCtx.beginPath();
    cCtx.ellipse(x, y, rad, rad * (0.55 + rng() * 0.5), rng() * Math.PI, 0, Math.PI * 2);
    cCtx.fill();

    rCtx.fillStyle = 'rgba(230,230,230,0.72)';
    rCtx.beginPath();
    rCtx.arc(x, y, rad * 0.9, 0, Math.PI * 2);
    rCtx.fill();

    hCtx.fillStyle = `rgba(${150 + Math.floor(rng() * 65)},150,150,0.6)`;
    hCtx.beginPath();
    hCtx.arc(x, y, rad * 0.7, 0, Math.PI * 2);
    hCtx.fill();
  }

  // Subtle wet rain streak drips
  for (let s = 0; s < 55; s++) {
    const sx = rng() * size;
    const sy = rng() * size * 0.6;
    const sh = 40 + rng() * 140;
    cCtx.fillStyle = 'rgba(15, 18, 22, 0.16)';
    cCtx.fillRect(sx, sy, 1.5 + rng() * 2, sh);
    rCtx.fillStyle = 'rgba(20, 20, 20, 0.35)';
    rCtx.fillRect(sx, sy, 2, sh);
  }

  const normalC = buildSobelNormalCanvas(heightC, 2.2);
  return {
    map: configureTex(colorC, true, 1, 1, anisotropy),
    roughnessMap: configureTex(roughC, false, 1, 1, anisotropy),
    normalMap: configureTex(normalC, false, 1, 1, anisotropy),
  };
}

function createRustedMetalPBR(anisotropy: number): PBRMapSet {
  const size = 256;
  const rng = mulberry32(7331);

  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;

  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;

  cCtx.fillStyle = '#3b3f46';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#929292';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#828282';
  hCtx.fillRect(0, 0, size, size);

  // Brushed metallic grain
  for (let i = 0; i < 400; i++) {
    const y = rng() * size;
    cCtx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.08)';
    cCtx.fillRect(0, y, size, 1);
  }

  // Oxidized rust patches
  for (let i = 0; i < 240; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 4 + rng() * 24;
    const tone = i % 3 === 0 ? '138, 62, 26' : i % 3 === 1 ? '98, 44, 22' : '168, 78, 30';
    const g = cCtx.createRadialGradient(x, y, 1, x, y, r);
    g.addColorStop(0, `rgba(${tone}, 0.85)`);
    g.addColorStop(1, `rgba(${tone}, 0)`);
    cCtx.fillStyle = g;
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();

    rCtx.fillStyle = 'rgba(225,225,225,0.62)';
    rCtx.beginPath();
    rCtx.arc(x, y, r * 0.75, 0, Math.PI * 2);
    rCtx.fill();

    const hv = 65 + Math.floor(rng() * 110);
    hCtx.fillStyle = `rgba(${hv},${hv},${hv},0.55)`;
    hCtx.beginPath();
    hCtx.arc(x, y, r * 0.65, 0, Math.PI * 2);
    hCtx.fill();
  }

  const normalC = buildSobelNormalCanvas(heightC, 2.4);
  return {
    map: configureTex(colorC, true, 2, 1, anisotropy),
    roughnessMap: configureTex(roughC, false, 2, 1, anisotropy),
    normalMap: configureTex(normalC, false, 2, 1, anisotropy),
  };
}

function createBarkPBR(anisotropy: number): PBRMapSet {
  const size = 256;
  const rng = mulberry32(3141);

  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;

  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;

  cCtx.fillStyle = '#33271e';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d4d4d4';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#757575';
  hCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 180; i++) {
    const x = rng() * size;
    const w = 2 + rng() * 6;
    const dark = 28 + Math.floor(rng() * 34);
    cCtx.fillStyle = `rgb(${dark + 14},${dark + 5},${dark - 4})`;
    cCtx.fillRect(x, 0, w, size);
    const hv = 50 + Math.floor(rng() * 140);
    hCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hCtx.fillRect(x, 0, w, size);
  }

  const normalC = buildSobelNormalCanvas(heightC, 3.0);
  return {
    map: configureTex(colorC, true, 1, 2, anisotropy),
    roughnessMap: configureTex(roughC, false, 1, 2, anisotropy),
    normalMap: configureTex(normalC, false, 1, 2, anisotropy),
  };
}

function createWetGroundPBR(anisotropy: number): PBRMapSet {
  const size = 256;
  const rng = mulberry32(5512);
  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;
  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;

  cCtx.fillStyle = '#1b2017';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#a8a8a8';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const g = 18 + Math.floor(rng() * 34);
    cCtx.fillStyle = i % 3 === 0 ? `rgb(${g},${g + 12},${g - 2})` : `rgb(${g + 10},${g + 4},${g - 4})`;
    cCtx.fillRect(x, y, 2 + rng() * 3, 2 + rng() * 3);
    const rv = 110 + Math.floor(rng() * 120);
    rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    rCtx.fillRect(x, y, 3, 3);
    const hv = 70 + Math.floor(rng() * 120);
    hCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hCtx.fillRect(x, y, 3, 3);
  }
  const normalC = buildSobelNormalCanvas(heightC, 2.4);
  return {
    map: configureTex(colorC, true, 16, 26, anisotropy),
    roughnessMap: configureTex(roughC, false, 16, 26, anisotropy),
    normalMap: configureTex(normalC, false, 16, 26, anisotropy),
  };
}

function createDestinationSignTexture(label: string, glowHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = glowHex;
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, 248, 56);
  ctx.fillStyle = glowHex;
  ctx.font = 'bold 28px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label.toUpperCase().slice(0, 12), 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// =========================================================================
// PASS 1: Composite Grass Tuft Geometry (3 crossed curved blades)
// =========================================================================
function buildGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  for (let b = 0; b < 3; b++) {
    const angle = (b * Math.PI) / 3;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const hw = 0.065;
    const h = 0.42 + (b % 2) * 0.14;
    const lean = 0.08 * (b === 1 ? -1 : 1);

    // Quad blade approximated with 2 triangles + tapered top
    const x0 = -hw * cos;
    const z0 = -hw * sin;
    const x1 = hw * cos;
    const z1 = hw * sin;
    const xt = lean * -sin;
    const zt = lean * cos;

    positions.push(x0, 0, z0, x1, 0, z1, xt, h, zt);
    normals.push(-sin, 0.3, cos, -sin, 0.3, cos, -sin, 0.7, cos);
    colors.push(0.22, 0.32, 0.18, 0.22, 0.32, 0.18, 0.78, 0.96, 0.62);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geo;
}

// =========================================================================
// PASS 5: Volumetric Light Cone Shader (Depth-Buffer Raymarched Mist Beams)
// =========================================================================
function createVolumetricBeamMaterial(colorHex: string, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0 },
      uOpacity: { value: opacity },
      uDepthTex: { value: null as THREE.DepthTexture | null },
      uHasDepth: { value: 0.0 },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uNear: { value: 0.2 },
      uFar: { value: 260.0 },
      uMistDensity: { value: 0.6 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vViewDepth;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPos = viewMatrix * worldPos;
        vViewDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform sampler2D uDepthTex;
      uniform float uHasDepth;
      uniform vec2 uResolution;
      uniform float uNear;
      uniform float uFar;
      uniform float uMistDensity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vViewDepth;

      float hash3(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float noise3(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
              mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
              mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z
        );
      }

      float linearizeDepth(float d) {
        float z = d * 2.0 - 1.0;
        return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
      }

      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        // Grazing edge fade so cones never show hard silhouette edges
        float ndotv = abs(dot(normalize(vWorldNormal), viewDir));
        float edgeFade = pow(smoothstep(0.0, 0.85, ndotv), 1.35);

        // Longitudinal attenuation (bright near bulb, smooth scatter outward)
        float distFade = pow(clamp(vUv.y, 0.0, 1.0), 1.75) * smoothstep(1.0, 0.90, vUv.y);

        // Depth-buffer soft intersection fade against road/bus/trees
        float softDepth = 1.0;
        if (uHasDepth > 0.5) {
          vec2 screenUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
          float sceneRaw = texture2D(uDepthTex, screenUv).r;
          float sceneZ = linearizeDepth(sceneRaw);
          softDepth = clamp((sceneZ - vViewDepth) / 1.85, 0.0, 1.0);
        }

        // Raymarched volumetric mist density along camera ray (6 fast steps)
        vec3 marchDir = normalize(vWorldPos - cameraPosition);
        float mistAcc = 0.0;
        for (int i = 0; i < 6; i++) {
          float s = (float(i) + 0.5) / 6.0;
          vec3 samplePos = vWorldPos - marchDir * (s * 2.2);
          float n = noise3(samplePos * 0.24 + vec3(uTime * 0.35, -uTime * 0.65, uTime * 0.22));
          mistAcc += n;
        }
        mistAcc = mix(0.65, 1.35, (mistAcc / 6.0) * (0.6 + uMistDensity * 0.7));

        float alpha = edgeFade * distFade * softDepth * mistAcc * uOpacity;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

// =========================================================================
// PASS 3: Wet Road Shader (Mirrored Camera RT + Puddle Mask + Fresnel + Ripples)
// =========================================================================
function createWetRoadShaderMaterial(
  asphalt: PBRMapSet,
  spec: CinemaWebglSceneSpec
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAlbedoMap: { value: asphalt.map },
      uRoughnessMap: { value: asphalt.roughnessMap },
      uNormalMap: { value: asphalt.normalMap },
      uPuddleMask: { value: asphalt.maskMap || asphalt.roughnessMap },
      uReflectionTex: { value: null as THREE.Texture | null },
      uTextureMatrix: { value: new THREE.Matrix4() },
      uHasReflection: { value: 0.0 },
      uTime: { value: 0 },
      uPuddleCoverage: { value: spec.weather.puddleCoverage },
      uRainIntensity: { value: spec.weather.rainIntensity },
      uFogColor: { value: new THREE.Color(spec.lighting.fogHex) },
      uFogDensity: { value: 0.014 + spec.weather.mistDensity * 0.013 },
      uLampColor: { value: new THREE.Color(spec.lighting.lampColorHex) },
      uHeadlightColor: { value: new THREE.Color(spec.lighting.headlightColorHex) },
      uTailColor: { value: new THREE.Color(spec.lighting.tailLightHex) },
      uSkyHorizon: { value: new THREE.Color(spec.lighting.skyHorizonHex) },
      uHeroZ: { value: 0.0 },
      uRepeatY: { value: 12.0 },
      uLampPositions: {
        value: Array.from({ length: LAMP_COUNT }, () => new THREE.Vector3(0, 8, -100)),
      },
    },
    vertexShader: /* glsl */ `
      uniform mat4 uTextureMatrix;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec4 vReflCoord;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vReflCoord = uTextureMatrix * worldPos;
        vec4 mvPos = viewMatrix * worldPos;
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAlbedoMap;
      uniform sampler2D uRoughnessMap;
      uniform sampler2D uNormalMap;
      uniform sampler2D uPuddleMask;
      uniform sampler2D uReflectionTex;
      uniform float uHasReflection;
      uniform float uTime;
      uniform float uPuddleCoverage;
      uniform float uRainIntensity;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uLampColor;
      uniform vec3 uHeadlightColor;
      uniform vec3 uTailColor;
      uniform vec3 uSkyHorizon;
      uniform float uHeroZ;
      uniform float uRepeatY;
      uniform vec3 uLampPositions[${LAMP_COUNT}];

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec4 vReflCoord;
      varying float vFogDepth;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Animated raindrop ripple rings inside puddles
      vec2 rainRippleOffset(vec2 uv, float t) {
        vec2 grid = uv * 9.5;
        vec2 id = floor(grid);
        vec2 gv = fract(grid) - 0.5;
        float rnd = hash21(id);
        float phase = fract(t * (0.85 + rnd * 0.55) + rnd * 7.13);
        float dist = length(gv);
        float ring = sin((dist - phase * 0.55) * 42.0) * exp(-dist * 7.0) * (1.0 - phase);
        return normalize(gv + 0.0001) * ring * 0.0055 * uRainIntensity;
      }

      void main() {
        vec2 roadUv = vec2(vUv.x, vUv.y * uRepeatY);
        vec2 puddleUv = vec2(vUv.x * 1.15, vUv.y * 5.5);

        vec3 albedo = texture2D(uAlbedoMap, roadUv).rgb;
        float rough = texture2D(uRoughnessMap, roadUv).r;
        vec3 nTex = texture2D(uNormalMap, roadUv).rgb * 2.0 - 1.0;
        float rawPuddle = texture2D(uPuddleMask, puddleUv).r;

        float puddleThresh = mix(0.68, 0.24, uPuddleCoverage);
        float puddleMask = smoothstep(puddleThresh - 0.14, puddleThresh + 0.16, rawPuddle);

        // Darken wet asphalt slightly and flatten ripples inside puddles
        albedo *= mix(0.76, 0.42, puddleMask);

        vec3 normal = normalize(vec3(nTex.x * 0.28, 1.0, nTex.y * 0.28));
        vec2 ripple = rainRippleOffset(vWorldPos.xz * 0.65, uTime) * puddleMask;
        normal = normalize(mix(normal, vec3(ripple.x * 18.0, 1.0, ripple.y * 18.0), puddleMask));

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndotv = max(dot(normal, viewDir), 0.0);
        // Schlick Fresnel — strongly boosts wet road reflection at low grazing angles
        float fresnel = 0.045 + 0.955 * pow(1.0 - ndotv, 4.2);

        // Base ambient + real dynamic light pools from lamps & headlights & tail lights
        vec3 lit = albedo * (uSkyHorizon * 0.42 + vec3(0.03, 0.045, 0.065));
        float effectiveRough = mix(clamp(rough * 0.72, 0.22, 0.78), 0.035, puddleMask);

        for (int i = 0; i < ${LAMP_COUNT}; i++) {
          vec3 lp = uLampPositions[i];
          vec3 toL = lp - vWorldPos;
          float d2 = dot(toL, toL) + 1.0;
          vec3 lDir = normalize(toL);
          float diff = max(dot(normal, lDir), 0.0);
          float atten = 28.0 / d2;
          vec3 h = normalize(lDir + viewDir);
          float specPow = mix(18.0, 220.0, 1.0 - effectiveRough);
          float spec = pow(max(dot(normal, h), 0.0), specPow) * mix(0.28, 1.65, puddleMask);
          lit += (albedo * diff + spec * 0.7) * uLampColor * atten;
        }

        // Moving hero headlights casting warm beam across wet asphalt ahead
        vec3 hlOrigin = vec3(0.0, 1.0, uHeroZ - 4.5);
        vec3 toRoad = vWorldPos - hlOrigin;
        if (toRoad.z < 0.0 && toRoad.z > -48.0) {
          float fwd = -toRoad.z;
          float lateral = abs(toRoad.x);
          float coneMask = smoothstep(2.6 + fwd * 0.26, 0.4 + fwd * 0.08, lateral) *
                           smoothstep(48.0, 4.0, fwd);
          float hlAtten = coneMask * (2.6 / (1.0 + fwd * 0.09));
          vec3 hlDir = normalize(vec3(0.0, 0.25, 1.0));
          vec3 hh = normalize(hlDir + viewDir);
          float hlSpec = pow(max(dot(normal, hh), 0.0), mix(16.0, 160.0, 1.0 - effectiveRough));
          lit += (albedo * 1.1 + hlSpec * 0.45) * uHeadlightColor * hlAtten;
        }

        // Red tail-light glow trailing directly behind hero vehicle
        vec3 tlOrigin = vec3(0.0, 1.1, uHeroZ + 4.9);
        float tlDist2 = dot(vWorldPos - tlOrigin, vWorldPos - tlOrigin) + 1.5;
        float tlAtten = 12.0 / tlDist2;
        lit += (albedo * 0.5 + 0.14 * puddleMask) * uTailColor * tlAtten;

        // Planar mirrored-camera reflection: sharp in puddles, blurry multi-tap on wet asphalt
        vec3 reflColor = uSkyHorizon * 0.22;
        if (uHasReflection > 0.5 && vReflCoord.w > 0.001) {
          vec2 projUv = vReflCoord.xy / vReflCoord.w;
          vec2 distOffset = vec2(nTex.x, nTex.y) * mix(0.018, 0.0025, puddleMask) + ripple;
          vec2 uvSharp = clamp(projUv + distOffset, 0.002, 0.998);

          vec3 sharpSample = texture2D(uReflectionTex, uvSharp).rgb;

          // 5-tap blurry wet-asphalt reflection
          float blurRad = 0.014 * (0.6 + rough * 0.8);
          vec3 blurSample = sharpSample * 0.30;
          blurSample += texture2D(uReflectionTex, clamp(uvSharp + vec2( blurRad,  0.0), 0.002, 0.998)).rgb * 0.175;
          blurSample += texture2D(uReflectionTex, clamp(uvSharp + vec2(-blurRad,  0.0), 0.002, 0.998)).rgb * 0.175;
          blurSample += texture2D(uReflectionTex, clamp(uvSharp + vec2(0.0,  blurRad * 1.4), 0.002, 0.998)).rgb * 0.175;
          blurSample += texture2D(uReflectionTex, clamp(uvSharp + vec2(0.0, -blurRad * 1.4), 0.002, 0.998)).rgb * 0.175;

          reflColor = mix(blurSample, sharpSample, puddleMask);
        } else {
          // Software WebGL fallback: smooth analytical wet sky + lamp reflection streak
          float laneGlow = exp(-pow(abs(vWorldPos.x - 4.4), 2.0) * 0.28) + exp(-pow(abs(vWorldPos.x + 4.4), 2.0) * 0.28);
          reflColor = uSkyHorizon * 0.48 + uLampColor * laneGlow * 0.24 * (0.35 + puddleMask * 0.65);
        }

        float reflWeight = clamp(fresnel * mix(0.42, 0.96, puddleMask) + puddleMask * 0.28, 0.0, 0.95);
        vec3 col = mix(lit, reflColor * mix(0.88, 1.15, puddleMask) + lit * 0.32, reflWeight);

        // Exponential mist/fog blend matching scene.fog
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// =========================================================================
// PASS 6: Final ACES Filmic Color Grading ShaderPass
// =========================================================================
const ACESGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uCoolShadow: { value: new THREE.Color('#18324c') },
    uWarmHighlight: { value: new THREE.Color('#ffcf96') },
    uExposure: { value: 1.18 },
    uVignette: { value: 0.42 },
    uGrain: { value: 0.032 },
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
    uniform float uTime;
    uniform vec3 uCoolShadow;
    uniform vec3 uWarmHighlight;
    uniform float uExposure;
    uniform float uVignette;
    uniform float uGrain;
    varying vec2 vUv;

    vec3 acesFilm(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    float rand(vec2 co) {
      return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
    }

    vec3 linearToSrgb(vec3 c) {
      return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
    }

    void main() {
      vec3 hdr = max(texture2D(tDiffuse, vUv).rgb * uExposure, vec3(0.0));
      vec3 mapped = acesFilm(hdr);

      // Cool shadows & warm highlights split-toning
      float lum = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
      float shadowMask = smoothstep(0.55, 0.0, lum);
      float highlightMask = smoothstep(0.45, 1.0, lum);
      mapped = mix(mapped, mapped * mix(vec3(1.0), uCoolShadow * 2.1, 0.28), shadowMask * 0.65);
      mapped = mix(mapped, mapped + (uWarmHighlight - vec3(0.5)) * 0.14, highlightMask * 0.6);

      // Gentle contrast curve
      mapped = clamp((mapped - 0.5) * 1.06 + 0.5, 0.0, 1.0);

      // Soft radial vignette
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - smoothstep(0.32, 0.92, length(centered * vec2(1.18, 1.08))) * uVignette;
      mapped *= vig;

      // Light animated film grain
      float grain = (rand(vUv * vec2(960.0, 540.0) + fract(uTime * 19.3)) - 0.5) * uGrain;
      mapped = clamp(mapped + grain, 0.0, 1.0);

      gl_FragColor = vec4(linearToSrgb(mapped), 1.0);
    }
  `,
};

// =========================================================================
// PASS 3 (Extras): Tire Tread & Cargo Cloth Procedural PBR Maps
// =========================================================================
function createTireTreadPBR(anisotropy: number): PBRMapSet {
  const size = 256;
  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;
  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;
  cCtx.fillStyle = '#14161a';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#b4b4b4';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#c8c8c8';
  hCtx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 20) {
    cCtx.fillStyle = '#07080a';
    cCtx.fillRect(0, y, size, 6);
    hCtx.fillStyle = '#202020';
    hCtx.fillRect(0, y, size, 6);
    rCtx.fillStyle = '#d8d8d8';
    rCtx.fillRect(0, y, size, 6);
    for (let x = 0; x < size; x += 32) {
      hCtx.fillRect(x, y + 6, 4, 14);
      cCtx.fillRect(x, y + 6, 4, 14);
    }
  }
  const normalC = buildSobelNormalCanvas(heightC, 3.0);
  return {
    map: configureTex(colorC, true, 3, 1, anisotropy),
    roughnessMap: configureTex(roughC, false, 3, 1, anisotropy),
    normalMap: configureTex(normalC, false, 3, 1, anisotropy),
  };
}

function createCargoClothPBR(anisotropy: number): PBRMapSet {
  const size = 256;
  const rng = mulberry32(8217);
  const colorC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  const heightC = document.createElement('canvas');
  colorC.width = roughC.width = heightC.width = size;
  colorC.height = roughC.height = heightC.height = size;
  const cCtx = colorC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const hCtx = heightC.getContext('2d')!;
  cCtx.fillStyle = '#3d4c3e';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d6d6d6';
  rCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);
  for (let i = 0; i < size; i += 4) {
    cCtx.fillStyle = i % 8 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.04)';
    cCtx.fillRect(i, 0, 2, size);
    cCtx.fillRect(0, i, size, 2);
    hCtx.fillStyle = i % 8 === 0 ? '#686868' : '#969696';
    hCtx.fillRect(i, 0, 2, size);
    hCtx.fillRect(0, i, size, 2);
  }
  for (let d = 0; d < 120; d++) {
    cCtx.fillStyle = 'rgba(24,20,16,0.22)';
    cCtx.beginPath();
    cCtx.arc(rng() * size, rng() * size, 3 + rng() * 14, 0, Math.PI * 2);
    cCtx.fill();
  }
  const normalC = buildSobelNormalCanvas(heightC, 1.8);
  return {
    map: configureTex(colorC, true, 1, 1, anisotropy),
    roughnessMap: configureTex(roughC, false, 1, 1, anisotropy),
    normalMap: configureTex(normalC, false, 1, 1, anisotropy),
  };
}

// =========================================================================
// PASS 8: Depth-Reprojected Cinema Motion Blur ShaderPass
// =========================================================================
const MotionBlurShader = {
  uniforms: {
    tDiffuse: { value: null },
    uDepthTex: { value: null as THREE.DepthTexture | null },
    uHasDepth: { value: 0.0 },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uBlurStrength: { value: 0.62 },
    uRadialSpeed: { value: 0.008 },
    uTime: { value: 0 },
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
    uniform sampler2D uDepthTex;
    uniform float uHasDepth;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform float uBlurStrength;
    uniform float uRadialSpeed;
    uniform float uTime;
    varying vec2 vUv;

    float ign(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      vec3 baseCol = texture2D(tDiffuse, vUv).rgb;
      if (uBlurStrength <= 0.001) {
        gl_FragColor = vec4(baseCol, 1.0);
        return;
      }

      vec2 vel = vec2(0.0);
      if (uHasDepth > 0.5) {
        float depth = texture2D(uDepthTex, vUv).r;
        vec4 clipPos = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec4 worldPos = uInvViewProj * clipPos;
        worldPos /= max(worldPos.w, 0.0001);
        vec4 prevClip = uPrevViewProj * worldPos;
        vec2 prevUv = (prevClip.xy / max(prevClip.w, 0.0001)) * 0.5 + 0.5;
        vel = (vUv - prevUv) * (0.45 * uBlurStrength);
      }

      // Blend subtle peripheral travel-speed smear while preserving crisp center hero vehicle
      vec2 toEdge = vUv - vec2(0.5, 0.46);
      float edgeDist = length(toEdge);
      float peripheral = smoothstep(0.16, 0.62, edgeDist);
      vel += normalize(toEdge + 0.0001) * (uRadialSpeed * peripheral * uBlurStrength);

      // Safe velocity clamp prevents artifacts on hard camera cuts
      float vLen = length(vel);
      if (vLen > 0.026) {
        vel = (vel / vLen) * 0.026;
      }

      if (vLen < 0.0006) {
        gl_FragColor = vec4(baseCol, 1.0);
        return;
      }

      float dither = ign(gl_FragCoord.xy + fract(uTime * 11.7) * 64.0) - 0.5;
      vec3 acc = vec3(0.0);
      const int TAPS = 8;
      for (int i = 0; i < TAPS; i++) {
        float t = ((float(i) + 0.5 + dither * 0.6) / float(TAPS)) - 0.5;
        vec2 sUv = clamp(vUv + vel * t, 0.002, 0.998);
        acc += texture2D(tDiffuse, sUv).rgb;
      }
      gl_FragColor = vec4(acc / float(TAPS), 1.0);
    }
  `,
};

// =========================================================================
// Singleton 9-Pass Three.js WebGL Cinema Renderer
// =========================================================================
class CinemaWebglRenderer {
  private renderer: THREE.WebGLRenderer | null = null;
  private glCanvas: HTMLCanvasElement | null = null;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envMapRT: THREE.WebGLRenderTarget | null = null;
  private isSoftwareGl = false;
  private maxAnisotropy = 4;

  // Multi-pass render targets & post-processing composer
  private reflectionRT: THREE.WebGLRenderTarget | null = null;
  private depthRT: THREE.WebGLRenderTarget | null = null;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private motionBlurPass: ShaderPass | null = null;
  private gradePass: ShaderPass | null = null;
  private activeWidth = 0;
  private activeHeight = 0;

  private activeScene: ActiveCinemaScene | null = null;
  private activeStoryScene: ActiveStoryWorldScene | null = null;
  private sharedTextures: {
    asphalt?: PBRMapSet;
    rust?: PBRMapSet;
    bark?: PBRMapSet;
    ground?: PBRMapSet;
    tire?: PBRMapSet;
    cloth?: PBRMapSet;
  } = {};

  private ensureRenderer(width: number, height: number): boolean {
    if (typeof window === 'undefined') return false;

    if (!this.renderer) {
      this.isSoftwareGl = detectSoftwareWebGL();
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      this.glCanvas = canvas;

      try {
        this.renderer = new THREE.WebGLRenderer({
          canvas,
          antialias: !this.isSoftwareGl,
          alpha: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
      } catch {
        return false;
      }

      this.renderer.setPixelRatio(1);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      // When composer runs ACES in Pass 6, keep renderer NoToneMapping so we never double-tone-map
      this.renderer.toneMapping = this.isSoftwareGl ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1.15;
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.maxAnisotropy = this.renderer.capabilities.getMaxAnisotropy();

      // Bake PMREM RoomEnvironment for realistic wet metal/glass/paint PBR reflections
      this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      const roomEnv = new RoomEnvironment();
      this.envMapRT = this.pmremGenerator.fromScene(roomEnv, 0.04);
      roomEnv.dispose();
    }

    if (this.activeWidth !== width || this.activeHeight !== height) {
      this.activeWidth = width;
      this.activeHeight = height;
      this.renderer.setSize(width, height, false);
      this.rebuildPassTargets(width, height);
    }

    return true;
  }

  private rebuildPassTargets(width: number, height: number) {
    this.reflectionRT?.dispose();
    this.depthRT?.dispose();
    this.composer?.dispose();
    this.reflectionRT = null;
    this.depthRT = null;
    this.composer = null;
    this.bloomPass = null;
    this.motionBlurPass = null;
    this.gradePass = null;

    if (!this.renderer || this.isSoftwareGl) return;

    // Pass 5: Half-res mirrored reflection render target (fast & crisp for wet road/puddles)
    const reflW = Math.max(320, Math.round(width * 0.6));
    const reflH = Math.max(180, Math.round(height * 0.6));
    this.reflectionRT = new THREE.WebGLRenderTarget(reflW, reflH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: true,
    });

    // Pass 7 & 8: Scene Depth Buffer target for soft raymarched volumetric cones + depth motion blur
    const depthTexture = new THREE.DepthTexture(width, height);
    depthTexture.type = THREE.UnsignedIntType;
    this.depthRT = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      depthTexture,
    });

    // Pass 6, 8 & 9: HDR EffectComposer -> RenderPass -> Selective UnrealBloomPass -> MotionBlur -> ACES Grading
    const compRT = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    this.composer = new EffectComposer(this.renderer, compRT);
    this.composer.setSize(width, height);

    if (this.activeScene) {
      this.composer.addPass(new RenderPass(this.activeScene.scene, this.activeScene.camera));
    }
    // Calibrated threshold (1.05) & gentle strength so only true bulbs/flames/windows bloom without white blowout
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.36, 0.32, 1.05);
    this.composer.addPass(this.bloomPass);

    // Pass 8: Depth-reprojected cinema motion blur
    this.motionBlurPass = new ShaderPass(MotionBlurShader);
    this.composer.addPass(this.motionBlurPass);

    // Pass 9: Final ACES colour grading, vignette & grain
    this.gradePass = new ShaderPass(ACESGradeShader);
    this.composer.addPass(this.gradePass);
  }

  private getSharedTextures() {
    if (!this.sharedTextures.asphalt) {
      this.sharedTextures.asphalt = createAsphaltPBR(this.maxAnisotropy);
      this.sharedTextures.rust = createRustedMetalPBR(this.maxAnisotropy);
      this.sharedTextures.bark = createBarkPBR(this.maxAnisotropy);
      this.sharedTextures.ground = createWetGroundPBR(this.maxAnisotropy);
      this.sharedTextures.tire = createTireTreadPBR(this.maxAnisotropy);
      this.sharedTextures.cloth = createCargoClothPBR(this.maxAnisotropy);
    }
    return this.sharedTextures as {
      asphalt: PBRMapSet;
      rust: PBRMapSet;
      bark: PBRMapSet;
      ground: PBRMapSet;
      tire: PBRMapSet;
      cloth: PBRMapSet;
    };
  }

  private disposeActiveScene() {
    if (this.activeScene) {
      for (const d of this.activeScene.disposables) {
        try {
          d.dispose();
        } catch {
          // Ignore cleanup errors
        }
      }
      this.activeScene = null;
    }
    if (this.activeStoryScene) {
      for (const d of this.activeStoryScene.world.disposables) {
        try {
          d.dispose();
        } catch {
          // Ignore cleanup errors
        }
      }
      for (const d of this.activeStoryScene.disposables) {
        try {
          d.dispose();
        } catch {
          // Ignore cleanup errors
        }
      }
      this.activeStoryScene = null;
    }
  }

  private createVerletRibbon(
    anchor: THREE.Vector3,
    count: number,
    segLen: number,
    halfWidth: number,
    dir: THREE.Vector3,
    widthAxis: 'x' | 'y',
    mat: THREE.Material,
    kind: 'mudflap' | 'strap' | 'lantern-cord',
    phase: number,
    parent: THREE.Object3D,
    disposables: Array<{ dispose: () => void }>
  ): VerletRibbonHandle {
    const chain = new VerletChain(count, segLen, anchor, dir, true, false, kind === 'strap' ? 0.92 : 0.95);
    const positions = new Float32Array(count * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < count - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    parent.add(mesh);
    disposables.push(geo);
    return {
      chain,
      mesh,
      geo,
      widthAxis,
      halfWidth,
      localAnchor: anchor.clone(),
      kind,
      phase,
    };
  }

  private buildHeroVehicle(
    heroType: CinemaWebglHeroType,
    spec: CinemaWebglSceneSpec,
    rustPBR: PBRMapSet,
    tirePBR: PBRMapSet,
    clothPBR: PBRMapSet,
    disposables: Array<{ dispose: () => void }>
  ): {
    group: THREE.Group;
    chassisGroup: THREE.Group;
    wheels: THREE.Object3D[];
    wipers: THREE.Object3D[];
    headlightCones: THREE.Mesh[];
    headlightMats: THREE.ShaderMaterial[];
    headlightSpotL: THREE.SpotLight;
    headlightSpotR: THREE.SpotLight;
    verletRibbons: VerletRibbonHandle[];
    lanternMesh?: THREE.Object3D;
  } {
    const group = new THREE.Group();
    const chassisGroup = new THREE.Group();
    group.add(chassisGroup);
    const wheels: THREE.Object3D[] = [];
    const wipers: THREE.Object3D[] = [];
    const headlightCones: THREE.Mesh[] = [];
    const headlightMats: THREE.ShaderMaterial[] = [];
    const verletRibbons: VerletRibbonHandle[] = [];
    let lanternMesh: THREE.Object3D | undefined;

    const palette: Partial<Record<CinemaWebglHeroType, { body: string; stripe: string; len: number; wid: number; hgt: number; sign: string }>> = {
      'vintage-bus': { body: '#1f4e56', stripe: '#b83f2e', len: 9.8, wid: 2.65, hgt: 3.15, sign: 'EXPRESS 407' },
      'modern-coach': { body: '#1f2937', stripe: '#0284c7', len: 10.6, wid: 2.7, hgt: 3.35, sign: 'NIGHT LINER' },
      'train-carriage': { body: '#273545', stripe: '#d97706', len: 11.8, wid: 2.85, hgt: 3.55, sign: 'COAST RAIL' },
      'tram': { body: '#7c2d12', stripe: '#eab308', len: 9.2, wid: 2.45, hgt: 3.25, sign: 'ROUTE 12' },
      'car-convoy': { body: '#28313b', stripe: '#64748b', len: 4.9, wid: 2.05, hgt: 1.52, sign: 'UNIT 01' },
      'pedestrian-lantern': { body: '#262b33', stripe: '#b45309', len: 1.0, wid: 0.7, hgt: 1.85, sign: 'NIGHT' },
    };
    const cfg = palette[heroType] || palette['vintage-bus']!;

    const bodyPBR = createMuddyVehiclePBR(cfg.body, cfg.stripe, this.maxAnisotropy);
    disposables.push(bodyPBR.map, bodyPBR.roughnessMap, bodyPBR.normalMap);

    const bodyMat = new THREE.MeshStandardMaterial({
      map: bodyPBR.map,
      roughnessMap: bodyPBR.roughnessMap,
      normalMap: bodyPBR.normalMap,
      roughness: 0.62,
      metalness: 0.46,
    });
    const rustMat = new THREE.MeshStandardMaterial({
      map: rustPBR.map,
      roughnessMap: rustPBR.roughnessMap,
      normalMap: rustPBR.normalMap,
      roughness: 0.76,
      metalness: 0.64,
    });
    const tireMat = new THREE.MeshStandardMaterial({
      map: tirePBR.map,
      roughnessMap: tirePBR.roughnessMap,
      normalMap: tirePBR.normalMap,
      roughness: 0.84,
      metalness: 0.08,
    });
    const clothMat = new THREE.MeshStandardMaterial({
      map: clothPBR.map,
      roughnessMap: clothPBR.roughnessMap,
      normalMap: clothPBR.normalMap,
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const flapMat = new THREE.MeshStandardMaterial({
      color: '#171a1f',
      roughness: 0.9,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const strapMat = new THREE.MeshStandardMaterial({
      color: '#b45309',
      roughness: 0.72,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    const glassDarkMat = new THREE.MeshStandardMaterial({
      color: '#0b1420',
      roughness: 0.07,
      metalness: 0.88,
    });
    const windowGlowMat = new THREE.MeshStandardMaterial({
      color: spec.lighting.windowGlowHex,
      emissive: new THREE.Color(spec.lighting.windowGlowHex),
      emissiveIntensity: 2.35,
      roughness: 0.12,
      metalness: 0.08,
    });
    const passengerMat = new THREE.MeshStandardMaterial({
      color: '#1c1917',
      roughness: 0.9,
      metalness: 0.05,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: '#d4dae2',
      roughness: 0.18,
      metalness: 0.92,
    });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: '#fff6e0',
      emissive: new THREE.Color(spec.lighting.headlightColorHex),
      emissiveIntensity: 2.1,
      roughness: 0.08,
    });
    const tailMat = new THREE.MeshStandardMaterial({
      color: '#ff2b2b',
      emissive: new THREE.Color(spec.lighting.tailLightHex),
      emissiveIntensity: 2.2,
      roughness: 0.12,
    });
    const amberMarkerMat = new THREE.MeshStandardMaterial({
      color: '#ffaa33',
      emissive: new THREE.Color('#ff9d2e'),
      emissiveIntensity: 1.5,
      roughness: 0.2,
    });
    disposables.push(
      bodyMat, rustMat, tireMat, clothMat, flapMat, strapMat,
      glassDarkMat, windowGlowMat, passengerMat, chromeMat,
      headlightMat, tailMat, amberMarkerMat
    );

    if (heroType === 'pedestrian-lantern') {
      const coatMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.82, metalness: 0.05 });
      const skinMat = new THREE.MeshStandardMaterial({ color: '#a57654', roughness: 0.65 });
      disposables.push(coatMat, skinMat);
      const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.72, 6, 12), coatMat);
      torso.position.set(0, 1.08, 0);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 14), skinMat);
      head.position.set(0, 1.66, 0);
      const hatProfile = [
        new THREE.Vector2(0.01, 0.14),
        new THREE.Vector2(0.16, 0.12),
        new THREE.Vector2(0.2, 0.02),
        new THREE.Vector2(0.38, 0.0),
      ];
      const hatGeo = new THREE.LatheGeometry(hatProfile, 20);
      const hat = new THREE.Mesh(hatGeo, coatMat);
      hat.position.set(0, 1.75, 0);
      disposables.push(hatGeo);

      // Verlet-swung lantern hanging from extended hand
      const armCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.22, 1.32, 0),
        new THREE.Vector3(0.34, 1.24, -0.18),
        new THREE.Vector3(0.4, 1.28, -0.36),
      ]);
      const armGeo = new THREE.TubeGeometry(armCurve, 8, 0.06, 8, false);
      const arm = new THREE.Mesh(armGeo, coatMat);
      disposables.push(armGeo);

      const cord = this.createVerletRibbon(
        new THREE.Vector3(0.4, 1.28, -0.36),
        4,
        0.09,
        0.012,
        new THREE.Vector3(0, -1, 0),
        'x',
        rustMat,
        'lantern-cord',
        0,
        chassisGroup,
        disposables
      );
      verletRibbons.push(cord);

      const lanGroup = new THREE.Group();
      const lanDomeGeo = new THREE.LatheGeometry(
        [new THREE.Vector2(0.02, 0.18), new THREE.Vector2(0.12, 0.12), new THREE.Vector2(0.1, 0.0), new THREE.Vector2(0.12, -0.12), new THREE.Vector2(0.02, -0.16)],
        12
      );
      const lanCore = new THREE.Mesh(lanDomeGeo, windowGlowMat);
      const pLight = new THREE.PointLight(spec.lighting.windowGlowHex, 18, 20, 1.45);
      lanGroup.add(lanCore, pLight);
      lanGroup.position.set(0.4, 0.94, -0.36);
      lanternMesh = lanGroup;
      disposables.push(lanDomeGeo);

      chassisGroup.add(torso, head, hat, arm, lanGroup);
    } else {
      const wheelRadius = heroType === 'car-convoy' ? 0.38 : 0.56;
      const baseH = wheelRadius * 0.98;
      const chassisY = baseH + cfg.hgt * 0.5;

      // 1. REAL 3D MODEL: Sculpted beveled side-profile body shell via ExtrudeGeometry
      const hl = cfg.len * 0.5;
      const shape = new THREE.Shape();
      if (heroType === 'car-convoy') {
        shape.moveTo(-hl, 0);
        shape.lineTo(hl, 0);
        shape.lineTo(hl - 0.12, cfg.hgt * 0.52);
        shape.lineTo(hl - 0.78, cfg.hgt * 0.98);
        shape.lineTo(-hl + 1.55, cfg.hgt);
        shape.lineTo(-hl + 0.92, cfg.hgt * 0.58);
        shape.lineTo(-hl + 0.1, cfg.hgt * 0.45);
        shape.lineTo(-hl, 0.08);
      } else {
        shape.moveTo(-hl, 0.04);
        shape.lineTo(hl, 0.02);
        shape.lineTo(hl, cfg.hgt * 0.88);
        shape.quadraticCurveTo(hl - 0.08, cfg.hgt, hl - 0.36, cfg.hgt);
        shape.lineTo(-hl + 0.55, cfg.hgt);
        shape.quadraticCurveTo(-hl + 0.12, cfg.hgt * 0.98, -hl + 0.04, cfg.hgt * 0.76);
        shape.lineTo(-hl, cfg.hgt * 0.42);
      }
      shape.closePath();

      const extrudeDepth = cfg.wid - 0.16;
      const shellGeo = new THREE.ExtrudeGeometry(shape, {
        depth: extrudeDepth,
        bevelEnabled: true,
        bevelThickness: 0.09,
        bevelSize: 0.07,
        bevelSegments: 3,
        curveSegments: 8,
      });
      // Center depth on X, align front nose toward -Z
      shellGeo.translate(0, 0, -extrudeDepth * 0.5);
      shellGeo.rotateY(-Math.PI / 2);
      const shell = new THREE.Mesh(shellGeo, bodyMat);
      shell.position.set(0, baseH, 0);
      shell.castShadow = !this.isSoftwareGl;
      shell.receiveShadow = true;
      chassisGroup.add(shell);
      disposables.push(shellGeo);

      // 2. Curved Wheel-Arch Flares (Torus half-rings over every tire)
      const axleZs =
        heroType === 'car-convoy'
          ? [-cfg.len * 0.31, cfg.len * 0.31]
          : [-cfg.len * 0.33, cfg.len * 0.28];
      const archGeo = new THREE.TorusGeometry(wheelRadius + 0.13, 0.085, 8, 18, Math.PI);
      archGeo.rotateY(Math.PI / 2);
      disposables.push(archGeo);
      for (const az of axleZs) {
        for (const side of [-1, 1]) {
          const arch = new THREE.Mesh(archGeo, rustMat);
          arch.position.set(side * (cfg.wid * 0.49), wheelRadius, az);
          chassisGroup.add(arch);
        }
      }

      // 3. Tubular Roof Rack + Weathered Cargo Tarp Parcels (TubeGeometry + cargoClothPBR)
      if (heroType !== 'car-convoy') {
        const roofY = baseH + cfg.hgt + 0.1;
        const railCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-cfg.wid * 0.38, roofY, cfg.len * 0.32),
          new THREE.Vector3(-cfg.wid * 0.38, roofY + 0.22, cfg.len * 0.3),
          new THREE.Vector3(-cfg.wid * 0.38, roofY + 0.22, -cfg.len * 0.12),
          new THREE.Vector3(cfg.wid * 0.38, roofY + 0.22, -cfg.len * 0.12),
          new THREE.Vector3(cfg.wid * 0.38, roofY + 0.22, cfg.len * 0.3),
          new THREE.Vector3(cfg.wid * 0.38, roofY, cfg.len * 0.32),
        ]);
        const railGeo = new THREE.TubeGeometry(railCurve, 22, 0.045, 7, false);
        const rack = new THREE.Mesh(railGeo, rustMat);
        chassisGroup.add(rack);
        disposables.push(railGeo);

        // Weathered canvas cargo tarp bundle on rack
        const tarpGeo = new THREE.BoxGeometry(cfg.wid * 0.64, 0.42, cfg.len * 0.34, 4, 2, 4);
        const tPos = tarpGeo.attributes.position;
        for (let i = 0; i < tPos.count; i++) {
          const vx = tPos.getX(i);
          const vy = tPos.getY(i);
          const vz = tPos.getZ(i);
          if (vy > 0) tPos.setY(i, vy + Math.cos(vx * 2.1) * 0.08 + Math.sin(vz * 1.9) * 0.05);
        }
        tarpGeo.computeVertexNormals();
        const tarp = new THREE.Mesh(tarpGeo, clothMat);
        tarp.position.set(0, roofY + 0.22, cfg.len * 0.1);
        chassisGroup.add(tarp);
        disposables.push(tarpGeo);

        // Sculpted AC pod at front roof
        const acGeo = new THREE.CapsuleGeometry(0.42, 0.95, 5, 10);
        acGeo.rotateZ(Math.PI / 2);
        acGeo.scale(1.0, 0.42, 1.35);
        const acPod = new THREE.Mesh(acGeo, rustMat);
        acPod.position.set(0, roofY + 0.16, -cfg.len * 0.24);
        chassisGroup.add(acPod);
        disposables.push(acGeo);

        // PASS 4 (Verlet Physics): 2 rear tie-down straps anchored flush on the cargo bundle
        for (const [idx, sx] of [[-cfg.wid * 0.28, 0], [cfg.wid * 0.28, 1.9]].map((v, i) => [i, v[0]])) {
          const strap = this.createVerletRibbon(
            new THREE.Vector3(sx, roofY + 0.18, cfg.len * 0.25),
            6,
            0.16,
            0.04,
            new THREE.Vector3(0, -0.55, 0.84).normalize(),
            'x',
            strapMat,
            'strap',
            idx * 2.1,
            group,
            disposables
          );
          verletRibbons.push(strap);
        }
      }

      // 4. Sculpted Curved Front & Rear Bumpers + Exhaust Tailpipe
      const bumperGeo = new THREE.BoxGeometry(cfg.wid + 0.16, 0.26, 0.3, 4, 1, 1);
      const bPos = bumperGeo.attributes.position;
      for (let i = 0; i < bPos.count; i++) {
        const bx = bPos.getX(i);
        bPos.setZ(i, bPos.getZ(i) + Math.pow(Math.abs(bx) / (cfg.wid * 0.55), 2.0) * 0.14);
      }
      bumperGeo.computeVertexNormals();
      const fBumper = new THREE.Mesh(bumperGeo, chromeMat);
      fBumper.position.set(0, 0.7, -cfg.len * 0.5 - 0.08);
      const rBumper = new THREE.Mesh(bumperGeo, rustMat);
      rBumper.rotation.y = Math.PI;
      rBumper.position.set(0, 0.7, cfg.len * 0.5 + 0.08);
      chassisGroup.add(fBumper, rBumper);
      disposables.push(bumperGeo);

      const exhaustCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-cfg.wid * 0.32, 0.55, cfg.len * 0.32),
        new THREE.Vector3(-cfg.wid * 0.36, 0.42, cfg.len * 0.52),
        new THREE.Vector3(-cfg.wid * 0.38, 0.38, cfg.len * 0.58),
      ]);
      const exhaustGeo = new THREE.TubeGeometry(exhaustCurve, 8, 0.065, 8, false);
      const exhaust = new THREE.Mesh(exhaustGeo, rustMat);
      chassisGroup.add(exhaust);
      disposables.push(exhaustGeo);

      // 5. Recessed front radiator grille slats
      const grilleFrameGeo = new THREE.BoxGeometry(cfg.wid * 0.56, cfg.hgt * 0.19, 0.09);
      const grille = new THREE.Mesh(grilleFrameGeo, rustMat);
      grille.position.set(0, 1.15, -cfg.len * 0.5 - 0.05);
      chassisGroup.add(grille);
      const slatGeo = new THREE.BoxGeometry(cfg.wid * 0.52, 0.035, 0.11);
      for (let s = -2; s <= 2; s++) {
        const slat = new THREE.Mesh(slatGeo, chromeMat);
        slat.position.set(0, 1.15 + s * 0.085, -cfg.len * 0.5 - 0.06);
        chassisGroup.add(slat);
      }
      disposables.push(grilleFrameGeo, slatGeo);

      // 6. Front windshield + animated dual wipers
      const wsGeo = new THREE.BoxGeometry(cfg.wid * 0.88, cfg.hgt * 0.35, 0.08);
      const ws = new THREE.Mesh(wsGeo, glassDarkMat);
      ws.position.set(0, chassisY + cfg.hgt * 0.16, -cfg.len * 0.5 - 0.05);
      chassisGroup.add(ws);
      disposables.push(wsGeo);

      const wiperGeo = new THREE.BoxGeometry(0.04, 0.68, 0.03);
      for (const wx of [-cfg.wid * 0.22, cfg.wid * 0.22]) {
        const wPivot = new THREE.Group();
        wPivot.position.set(wx, chassisY + 0.02, -cfg.len * 0.5 - 0.11);
        const wBlade = new THREE.Mesh(wiperGeo, rustMat);
        wBlade.position.set(0, 0.34, 0);
        wPivot.add(wBlade);
        chassisGroup.add(wPivot);
        wipers.push(wPivot);
      }
      disposables.push(wiperGeo);

      // 7. Destination LED Sign above windshield
      if (heroType !== 'car-convoy') {
        const signTex = createDestinationSignTexture(cfg.sign, spec.lighting.windowGlowHex);
        const signMat = new THREE.MeshStandardMaterial({
          map: signTex,
          emissiveMap: signTex,
          emissive: new THREE.Color(spec.lighting.windowGlowHex),
          emissiveIntensity: 2.15,
          roughness: 0.2,
        });
        const signGeo = new THREE.PlaneGeometry(cfg.wid * 0.48, 0.3);
        const signMesh = new THREE.Mesh(signGeo, signMat);
        signMesh.rotation.y = Math.PI;
        signMesh.position.set(0, chassisY + cfg.hgt * 0.39, -cfg.len * 0.5 - 0.06);
        chassisGroup.add(signMesh);
        disposables.push(signTex, signMat, signGeo);
      }

      // 8. Recessed glowing side windows with mullions, passenger silhouettes & tubular mirror arms
      const winCount = heroType === 'car-convoy' ? 2 : 6;
      const winW = (cfg.len * 0.8) / winCount - 0.14;
      const winH = heroType === 'car-convoy' ? cfg.hgt * 0.28 : cfg.hgt * 0.33;
      const winGeo = new THREE.BoxGeometry(0.06, winH, winW);
      const mullionGeo = new THREE.BoxGeometry(0.09, winH + 0.06, 0.06);
      const passHeadGeo = new THREE.SphereGeometry(0.16, 8, 8);
      const mirHousingGeo = new THREE.BoxGeometry(0.16, 0.28, 0.22);
      disposables.push(winGeo, mullionGeo, passHeadGeo, mirHousingGeo);

      for (const side of [-1, 1]) {
        for (let i = 0; i < winCount; i++) {
          const zPos = -cfg.len * 0.36 + i * ((cfg.len * 0.72) / Math.max(1, winCount - 1));
          const isLit = !(i === 2 && heroType === 'vintage-bus');
          const win = new THREE.Mesh(winGeo, isLit ? windowGlowMat : glassDarkMat);
          win.position.set(side * (cfg.wid * 0.5 + 0.01), chassisY + cfg.hgt * 0.17, zPos);
          chassisGroup.add(win);

          // Window frame vertical mullion bar
          const mullion = new THREE.Mesh(mullionGeo, rustMat);
          mullion.position.set(side * (cfg.wid * 0.5 + 0.025), chassisY + cfg.hgt * 0.17, zPos + winW * 0.5 + 0.03);
          chassisGroup.add(mullion);

          // Subtle silhouetted passenger head visible against warm lit cabin glass
          if (isLit && (i + (side > 0 ? 1 : 0)) % 2 === 0 && heroType !== 'car-convoy') {
            const head = new THREE.Mesh(passHeadGeo, passengerMat);
            head.position.set(side * (cfg.wid * 0.5 + 0.035), chassisY + cfg.hgt * 0.11, zPos - 0.12);
            head.scale.set(0.18, 1.0, 0.9);
            chassisGroup.add(head);
          }
        }

        // Tubular gooseneck mirror arm (TubeGeometry)
        const mirCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(side * (cfg.wid * 0.5), chassisY + cfg.hgt * 0.24, -cfg.len * 0.43),
          new THREE.Vector3(side * (cfg.wid * 0.5 + 0.28), chassisY + cfg.hgt * 0.24, -cfg.len * 0.46),
          new THREE.Vector3(side * (cfg.wid * 0.5 + 0.28), chassisY + cfg.hgt * 0.08, -cfg.len * 0.46),
        ]);
        const mirArmGeo = new THREE.TubeGeometry(mirCurve, 8, 0.028, 6, false);
        const mirArm = new THREE.Mesh(mirArmGeo, chromeMat);
        const mirHousing = new THREE.Mesh(mirHousingGeo, rustMat);
        mirHousing.position.set(side * (cfg.wid * 0.5 + 0.28), chassisY + cfg.hgt * 0.07, -cfg.len * 0.46);
        chassisGroup.add(mirArm, mirHousing);
        disposables.push(mirArmGeo);
      }

      const cabinSpillL = new THREE.PointLight(spec.lighting.windowGlowHex, 14, 14, 1.8);
      cabinSpillL.position.set(-cfg.wid * 0.5 - 0.6, chassisY + 0.1, 0);
      const cabinSpillR = new THREE.PointLight(spec.lighting.windowGlowHex, 14, 14, 1.8);
      cabinSpillR.position.set(cfg.wid * 0.5 + 0.6, chassisY + 0.1, 0);
      chassisGroup.add(cabinSpillL, cabinSpillR);

      // 9. Sculpted LatheGeometry Deep-Dish Chrome Headlight Bezels + Emissive Bulbs
      const bezelGeo = new THREE.LatheGeometry(
        [
          new THREE.Vector2(0.14, 0.0),
          new THREE.Vector2(0.22, 0.03),
          new THREE.Vector2(0.24, 0.12),
          new THREE.Vector2(0.18, 0.14),
        ],
        18
      );
      bezelGeo.rotateX(Math.PI / 2);
      const hlGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.08, 16);
      hlGeo.rotateX(Math.PI / 2);
      disposables.push(bezelGeo, hlGeo);
      for (const hx of [-cfg.wid * 0.34, cfg.wid * 0.34]) {
        const bezel = new THREE.Mesh(bezelGeo, chromeMat);
        bezel.position.set(hx, 1.05, -cfg.len * 0.5 - 0.03);
        const hl = new THREE.Mesh(hlGeo, headlightMat);
        hl.position.set(hx, 1.05, -cfg.len * 0.5 - 0.09);
        chassisGroup.add(bezel, hl);
      }
      const mkGeo = new THREE.BoxGeometry(0.16, 0.09, 0.08);
      disposables.push(mkGeo);
      for (const mx of [-cfg.wid * 0.38, 0, cfg.wid * 0.38]) {
        const mk = new THREE.Mesh(mkGeo, amberMarkerMat);
        mk.position.set(mx, chassisY + cfg.hgt * 0.47 + 0.08, -cfg.len * 0.5 - 0.05);
        chassisGroup.add(mk);
      }

      // 10. Twin emissive red tail lights + rear real PointLight
      const tlGeo = new THREE.BoxGeometry(0.46, 0.22, 0.09);
      disposables.push(tlGeo);
      for (const tx of [-cfg.wid * 0.35, cfg.wid * 0.35]) {
        const tl = new THREE.Mesh(tlGeo, tailMat);
        tl.position.set(tx, 1.08, cfg.len * 0.5 + 0.07);
        chassisGroup.add(tl);
      }
      const rearLight = new THREE.PointLight(spec.lighting.tailLightHex, 24, 17, 1.65);
      rearLight.position.set(0, 1.15, cfg.len * 0.5 + 1.0);
      chassisGroup.add(rearLight);

      // 11. Grounded rotating tires with Tire Tread PBR & deep-dish bolted rims flush at y = 0
      const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.36, 24);
      wheelGeo.rotateZ(Math.PI / 2);
      const rimGeo = new THREE.CylinderGeometry(wheelRadius * 0.56, wheelRadius * 0.48, 0.38, 16);
      rimGeo.rotateZ(Math.PI / 2);
      const hubGeo = new THREE.CylinderGeometry(wheelRadius * 0.22, wheelRadius * 0.26, 0.42, 10);
      hubGeo.rotateZ(Math.PI / 2);
      disposables.push(wheelGeo, rimGeo, hubGeo);

      for (const az of axleZs) {
        for (const side of [-1, 1]) {
          const wPivot = new THREE.Group();
          wPivot.position.set(side * (cfg.wid * 0.46), wheelRadius, az);
          const tire = new THREE.Mesh(wheelGeo, tireMat);
          const rim = new THREE.Mesh(rimGeo, rustMat);
          const hub = new THREE.Mesh(hubGeo, chromeMat);
          wPivot.add(tire, rim, hub);
          group.add(wPivot);
          wheels.push(wPivot);
        }
      }

      // 12. PASS 4 (Verlet Physics): Hanging rear rubber mudflaps whipping backward with speed!
      const rearAxleZ = axleZs[axleZs.length - 1];
      for (const [mIdx, side] of [-1, 1].entries()) {
        const flapAnchor = new THREE.Vector3(
          side * (cfg.wid * 0.45),
          wheelRadius * 0.92,
          rearAxleZ + wheelRadius + 0.14
        );
        const flap = this.createVerletRibbon(
          flapAnchor,
          5,
          0.11,
          0.22,
          new THREE.Vector3(0, -1, 0),
          'x',
          flapMat,
          'mudflap',
          mIdx * 1.4,
          group,
          disposables
        );
        verletRibbons.push(flap);
      }

      // Soft contact shadow plane flush just above y = 0.02
      const shadowGeo = new THREE.PlaneGeometry(cfg.wid + 1.25, cfg.len + 1.85);
      const shadowMat = new THREE.MeshBasicMaterial({
        color: '#000000',
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
      });
      const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
      contactShadow.rotation.x = -Math.PI / 2;
      contactShadow.position.y = 0.024;
      group.add(contactShadow);
      disposables.push(shadowGeo, shadowMat);
    }

    // Real SpotLights emitting forward from headlights (calibrated to avoid white blowout)
    const frontZ = -cfg.len * 0.5 - 0.14;
    const headlightSpotL = new THREE.SpotLight(spec.lighting.headlightColorHex, 42, 48, Math.PI * 0.17, 0.65, 1.55);
    headlightSpotL.position.set(-cfg.wid * 0.34, 1.05, frontZ);
    headlightSpotL.target.position.set(-1.1, 0.0, frontZ - 26);
    const headlightSpotR = new THREE.SpotLight(spec.lighting.headlightColorHex, 42, 48, Math.PI * 0.17, 0.65, 1.55);
    headlightSpotR.position.set(cfg.wid * 0.34, 1.05, frontZ);
    headlightSpotR.target.position.set(1.1, 0.0, frontZ - 26);
    chassisGroup.add(headlightSpotL, headlightSpotL.target, headlightSpotR, headlightSpotR.target);

    // Volumetric headlight beam cones (Pass 7 — subtle, cinematic mist cones)
    const coneLen = 22;
    const coneGeo = new THREE.ConeGeometry(3.2, coneLen, 22, 1, true);
    coneGeo.translate(0, -coneLen * 0.5, 0);
    coneGeo.rotateX(Math.PI / 2 + 0.08);
    disposables.push(coneGeo);

    for (const hx of [-cfg.wid * 0.34, cfg.wid * 0.34]) {
      const cMat = createVolumetricBeamMaterial(spec.lighting.headlightColorHex, 0.085);
      cMat.uniforms.uMistDensity.value = Math.min(0.65, spec.weather.mistDensity);
      const cone = new THREE.Mesh(coneGeo, cMat);
      cone.position.set(hx, 1.05, frontZ);
      cone.renderOrder = 8;
      chassisGroup.add(cone);
      headlightCones.push(cone);
      headlightMats.push(cMat);
      disposables.push(cMat);
    }

    return {
      group,
      chassisGroup,
      wheels,
      wipers,
      headlightCones,
      headlightMats,
      headlightSpotL,
      headlightSpotR,
      verletRibbons,
      lanternMesh,
    };
  }

  private buildSceneForSpec(spec: CinemaWebglSceneSpec): ActiveCinemaScene {
    const key = JSON.stringify({
      env: spec.environment,
      hero: spec.heroVehicleOrSubject,
      time: spec.timeOfDay,
      inst: spec.instancing,
      seed: spec.seed,
      lamps: spec.lighting.lampColorHex,
      hl: spec.lighting.headlightColorHex,
      tl: spec.lighting.tailLightHex,
      win: spec.lighting.windowGlowHex,
    });

    const disposables: Array<{ dispose: () => void }> = [];
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(spec.lighting.fogHex);
    scene.fog = new THREE.FogExp2(spec.lighting.fogHex, 0.014 + spec.weather.mistDensity * 0.013);
    if (this.envMapRT) {
      scene.environment = this.envMapRT.texture;
      scene.environmentIntensity = spec.timeOfDay === 'night' ? 0.58 : 0.88;
    }

    const camera = new THREE.PerspectiveCamera(48, this.activeWidth / Math.max(1, this.activeHeight), 0.2, 260);
    const mirrorCamera = new THREE.PerspectiveCamera(48, this.activeWidth / Math.max(1, this.activeHeight), 0.2, 260);

    const textures = this.getSharedTextures();

    // Sky dome gradient matching timeOfDay + storm clouds
    const skyGeo = new THREE.SphereGeometry(195, 24, 14);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(spec.lighting.skyTopHex) },
        uHorizon: { value: new THREE.Color(spec.lighting.skyHorizonHex) },
        uFog: { value: new THREE.Color(spec.lighting.fogHex) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uFog;
        varying vec3 vPos;
        void main() {
          float h = clamp(normalize(vPos).y, -0.1, 1.0);
          vec3 col = mix(uHorizon, uTop, pow(max(h, 0.0), 0.55));
          col = mix(uFog, col, smoothstep(-0.08, 0.14, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    scene.add(skyMesh);
    disposables.push(skyGeo, skyMat);

    // Subtle moonlight key + cool night hemisphere fill
    const hemi = new THREE.HemisphereLight('#3b5578', '#14171c', spec.timeOfDay === 'night' ? 0.65 : 1.05);
    const moon = new THREE.DirectionalLight('#93b4e0', spec.timeOfDay === 'night' ? 0.85 : 1.35);
    moon.position.set(18, 28, -22);
    if (!this.isSoftwareGl) {
      moon.castShadow = true;
      moon.shadow.mapSize.set(1024, 1024);
      moon.shadow.camera.near = 2;
      moon.shadow.camera.far = 90;
      const d = 28;
      moon.shadow.camera.left = -d;
      moon.shadow.camera.right = d;
      moon.shadow.camera.top = d;
      moon.shadow.camera.bottom = -d;
      moon.shadow.bias = -0.0005;
    }
    scene.add(hemi, moon);

    // PASS 3: Wet asphalt road with mirrored-camera planar reflection shader
    const roadGeo = new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, ROAD_LENGTH, 1, 1);
    roadGeo.rotateX(-Math.PI / 2);
    const roadMat = createWetRoadShaderMaterial(textures.asphalt, spec);
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.position.set(0, 0, -35);
    roadMesh.receiveShadow = true;
    scene.add(roadMesh);
    disposables.push(roadGeo, roadMat);

    // Flanking wet earth shoulders (slightly below asphalt edge)
    const groundMat = new THREE.MeshStandardMaterial({
      map: textures.ground.map,
      roughnessMap: textures.ground.roughnessMap,
      normalMap: textures.ground.normalMap,
      roughness: 0.86,
      metalness: 0.04,
    });
    const bankGeo = new THREE.PlaneGeometry(92, ROAD_LENGTH);
    bankGeo.rotateX(-Math.PI / 2);
    const leftBank = new THREE.Mesh(bankGeo, groundMat);
    leftBank.position.set(-(ROAD_HALF_WIDTH + 46), -0.04, -35);
    const rightBank = new THREE.Mesh(bankGeo, groundMat);
    rightBank.position.set(ROAD_HALF_WIDTH + 46, -0.04, -35);
    scene.add(leftBank, rightBank);
    disposables.push(bankGeo, groundMat);

    // PASS 1: Dense InstancedMesh Roadside Forest (700 trees, 1,500 bushes, 5,000 grass tufts)
    const forestGroup = new THREE.Group();
    const rng = mulberry32(spec.seed + 77);
    const treeCount = Math.max(120, Math.min(700, Math.round(spec.instancing.trees || 700)));
    const bushCount = Math.max(250, Math.min(1500, Math.round(spec.instancing.bushes || 1500)));
    const grassCount = Math.max(800, Math.min(5000, Math.round(spec.instancing.grassTufts || 5000)));

    const trunkGeo = new THREE.CylinderGeometry(0.14, 0.31, 4.6, 7);
    trunkGeo.translate(0, 2.3, 0);
    const canopyLowGeo = new THREE.ConeGeometry(2.15, 4.4, 7);
    canopyLowGeo.translate(0, 4.8, 0);
    const canopyHighGeo = new THREE.ConeGeometry(1.5, 3.6, 7);
    canopyHighGeo.translate(0, 7.2, 0);

    const trunkMat = new THREE.MeshStandardMaterial({
      map: textures.bark.map,
      roughnessMap: textures.bark.roughnessMap,
      normalMap: textures.bark.normalMap,
      roughness: 0.9,
      metalness: 0.02,
    });
    const foliageMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.72, // Wet rain-darkened leaves pick up subtle moonlight
      metalness: 0.06,
    });

    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const canopyLowInst = new THREE.InstancedMesh(canopyLowGeo, foliageMat, treeCount);
    const canopyHighInst = new THREE.InstancedMesh(canopyHighGeo, foliageMat, treeCount);

    for (let i = 0; i < treeCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const distOut = ROAD_HALF_WIDTH + SHOULDER_WIDTH + 1.8 + Math.pow(rng(), 1.35) * 44;
      const z = -142 + rng() * (ROAD_LENGTH - 22);
      const scale = 0.72 + rng() * 0.78;
      const rotY = rng() * Math.PI * 2;
      const leanX = (rng() - 0.5) * 0.08;
      const leanZ = (rng() - 0.5) * 0.08;

      _dummy.position.set(side * distOut, -0.05, z);
      _dummy.rotation.set(leanX, rotY, leanZ);
      _dummy.scale.set(scale * (0.85 + rng() * 0.3), scale, scale * (0.85 + rng() * 0.3));
      _dummy.updateMatrix();
      trunkInst.setMatrixAt(i, _dummy.matrix);
      canopyLowInst.setMatrixAt(i, _dummy.matrix);
      canopyHighInst.setMatrixAt(i, _dummy.matrix);

      // Tint variation across pine/rainforest greens
      const hue = 0.25 + (rng() - 0.5) * 0.09;
      const sat = 0.34 + rng() * 0.26;
      const lit = 0.14 + rng() * 0.13;
      _colorTmp.setHSL(hue, sat, lit);
      canopyLowInst.setColorAt(i, _colorTmp);
      _colorTmp.offsetHSL(0, 0.03, 0.04);
      canopyHighInst.setColorAt(i, _colorTmp);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyLowInst.instanceMatrix.needsUpdate = true;
    canopyHighInst.instanceMatrix.needsUpdate = true;
    if (canopyLowInst.instanceColor) canopyLowInst.instanceColor.needsUpdate = true;
    if (canopyHighInst.instanceColor) canopyHighInst.instanceColor.needsUpdate = true;
    trunkInst.computeBoundingSphere();
    canopyLowInst.computeBoundingSphere();
    canopyHighInst.computeBoundingSphere();
    forestGroup.add(trunkInst, canopyLowInst, canopyHighInst);

    // 1,500 Bushes
    const bushGeo = new THREE.IcosahedronGeometry(0.82, 1);
    bushGeo.scale(1.25, 0.72, 1.15);
    bushGeo.translate(0, 0.42, 0);
    const bushMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.68,
      metalness: 0.05,
    });
    const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, bushCount);
    for (let i = 0; i < bushCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const distOut = ROAD_HALF_WIDTH + 0.9 + Math.pow(rng(), 1.65) * 32;
      const z = -142 + rng() * (ROAD_LENGTH - 22);
      const scale = 0.55 + rng() * 1.15;
      _dummy.position.set(side * distOut, -0.05, z);
      _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      _dummy.scale.set(scale, scale * (0.8 + rng() * 0.45), scale);
      _dummy.updateMatrix();
      bushInst.setMatrixAt(i, _dummy.matrix);

      _colorTmp.setHSL(0.24 + (rng() - 0.5) * 0.09, 0.36 + rng() * 0.25, 0.13 + rng() * 0.14);
      bushInst.setColorAt(i, _colorTmp);
    }
    bushInst.instanceMatrix.needsUpdate = true;
    if (bushInst.instanceColor) bushInst.instanceColor.needsUpdate = true;
    bushInst.computeBoundingSphere();
    forestGroup.add(bushInst);

    // 5,000 Grass tufts
    const grassGeo = buildGrassTuftGeometry();
    const grassMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.64,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });
    const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
    for (let i = 0; i < grassCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const distOut = ROAD_HALF_WIDTH + 0.25 + Math.pow(rng(), 1.9) * 18;
      const z = -132 + rng() * (ROAD_LENGTH - 32);
      const scale = 0.68 + rng() * 0.95;
      _dummy.position.set(side * distOut, -0.03, z);
      _dummy.rotation.set((rng() - 0.5) * 0.2, rng() * Math.PI * 2, (rng() - 0.5) * 0.2);
      _dummy.scale.set(scale, scale * (0.7 + rng() * 0.7), scale);
      _dummy.updateMatrix();
      grassInst.setMatrixAt(i, _dummy.matrix);

      _colorTmp.setHSL(0.22 + (rng() - 0.5) * 0.08, 0.38 + rng() * 0.28, 0.22 + rng() * 0.2);
      grassInst.setColorAt(i, _colorTmp);
    }
    grassInst.instanceMatrix.needsUpdate = true;
    if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
    grassInst.computeBoundingSphere();
    forestGroup.add(grassInst);

    scene.add(forestGroup);
    disposables.push(
      trunkGeo, canopyLowGeo, canopyHighGeo, trunkMat, foliageMat,
      bushGeo, bushMat, grassGeo, grassMat
    );

    // Rusted Steel Guardrails + Streetlamps + Environment Props
    const propGroup = new THREE.Group();
    const rustMat = new THREE.MeshStandardMaterial({
      map: textures.rust.map,
      roughnessMap: textures.rust.roughnessMap,
      normalMap: textures.rust.normalMap,
      roughness: 0.76,
      metalness: 0.65,
    });
    const railBeamGeo = new THREE.BoxGeometry(0.14, 0.26, ROAD_LENGTH);
    const postGeo = new THREE.BoxGeometry(0.14, 0.95, 0.14);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railBeamGeo, rustMat);
      rail.position.set(side * (ROAD_HALF_WIDTH + 0.55), 0.72, -35);
      propGroup.add(rail);
    }
    const postInst = new THREE.InstancedMesh(postGeo, rustMat, 96);
    for (let i = 0; i < 96; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = -142 + Math.floor(i / 2) * 4.5;
      _dummy.position.set(side * (ROAD_HALF_WIDTH + 0.55), 0.45, z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      postInst.setMatrixAt(i, _dummy.matrix);
    }
    postInst.instanceMatrix.needsUpdate = true;
    postInst.computeBoundingSphere();
    propGroup.add(postInst);
    disposables.push(rustMat, railBeamGeo, postGeo);

    // Environment-specific landmarks (city towers, bridge pylons, neon stalls, mountain ridges, temple pillars)
    this.addEnvironmentLandmarks(spec.environment, propGroup, rustMat, spec, disposables);

    // Streetlamps: sculpted curved gooseneck TubeGeometry arms + domed hoods + Verlet power cables
    const lampAnchors: LampAnchor[] = [];
    const poleGeo = new THREE.CylinderGeometry(0.085, 0.145, 7.6, 10);
    poleGeo.translate(0, 3.8, 0);
    const basePlinthGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.55, 8);
    basePlinthGeo.translate(0, 0.275, 0);
    const bulbGeo = new THREE.BoxGeometry(0.76, 0.14, 0.34);
    const hoodGeo = new THREE.CylinderGeometry(0.24, 0.48, 0.2, 12);
    hoodGeo.scale(1.2, 1.0, 0.72);
    const bulbMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: new THREE.Color(spec.lighting.lampColorHex),
      emissiveIntensity: 3.6,
      roughness: 0.15,
    });
    const lampConeGeo = new THREE.ConeGeometry(5.6, 8.2, 18, 1, true);
    lampConeGeo.translate(0, -4.1, 0);

    // Gooseneck curved arm geometry (mirrored per side via scale.x)
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 7.4, 0),
      new THREE.Vector3(-0.3, 8.35, 0),
      new THREE.Vector3(-1.35, 8.42, 0),
      new THREE.Vector3(-2.3, 7.98, 0),
    ]);
    const armGeo = new THREE.TubeGeometry(armCurve, 14, 0.068, 7, false);
    disposables.push(poleGeo, basePlinthGeo, armGeo, bulbGeo, hoodGeo, bulbMat, lampConeGeo);

    const lampSpacing = 26;
    for (let i = 0; i < LAMP_COUNT; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const baseZ = 40 - i * lampSpacing;
      const xBase = side * (ROAD_HALF_WIDTH + 1.05);
      const xBulb = side * (ROAD_HALF_WIDTH - 1.25);

      const poleGroup = new THREE.Group();
      poleGroup.position.set(xBase, 0, baseZ);
      const pole = new THREE.Mesh(poleGeo, rustMat);
      const plinth = new THREE.Mesh(basePlinthGeo, rustMat);
      const arm = new THREE.Mesh(armGeo, rustMat);
      if (side < 0) arm.scale.x = -1;
      const hood = new THREE.Mesh(hoodGeo, rustMat);
      hood.position.set(side * -2.3, 8.0, 0);
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(side * -2.3, 7.88, 0);
      poleGroup.add(plinth, pole, arm, hood, bulb);

      const light = new THREE.PointLight(spec.lighting.lampColorHex, 78, 28, 1.55);
      light.position.set(xBulb, 7.55, baseZ);

      const cMat = createVolumetricBeamMaterial(spec.lighting.lampColorHex, 0.18);
      cMat.uniforms.uMistDensity.value = spec.weather.mistDensity;
      const cone = new THREE.Mesh(lampConeGeo, cMat);
      cone.position.set(xBulb, 7.85, baseZ);
      cone.renderOrder = 7;

      propGroup.add(poleGroup, light, cone);
      disposables.push(cMat);

      lampAnchors.push({
        position: new THREE.Vector3(xBase, 0, baseZ),
        bulbPos: new THREE.Vector3(xBulb, 7.8, baseZ),
        side,
        baseZ,
        poleMesh: poleGroup,
        cone,
        light,
        mat: cMat,
      });
    }

    // PASS 4 (Verlet Physics): Swaying overhead utility/power catenary cables between consecutive same-side poles
    const verletCables: VerletCableHandle[] = [];
    const cableMat = new THREE.LineBasicMaterial({ color: '#1a2433', transparent: true, opacity: 0.85 });
    disposables.push(cableMat);
    const cableSegs = 12;
    for (let i = 0; i < LAMP_COUNT - 2; i++) {
      const a = lampAnchors[i];
      const b = lampAnchors[i + 2];
      const start = new THREE.Vector3(a.position.x, 7.15, a.baseZ);
      const end = new THREE.Vector3(b.position.x, 7.15, b.baseZ);
      const dist = start.distanceTo(end);
      const chain = new VerletChain(cableSegs, (dist * 1.035) / (cableSegs - 1), start, new THREE.Vector3(0, 0, -1), true, true, 0.94);
      chain.resetStraight(start, end, true);
      const cGeo = new THREE.BufferGeometry();
      cGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cableSegs * 3), 3));
      const line = new THREE.Line(cGeo, cableMat);
      line.frustumCulled = false;
      propGroup.add(line);
      disposables.push(cGeo);
      verletCables.push({
        chain,
        line,
        geo: cGeo,
        lampAIdx: i,
        lampBIdx: i + 2,
        side: a.side,
      });
    }

    scene.add(propGroup);

    // Hero Vehicle / Subject (Pass 2 Real 3D Models + Pass 3 PBR + Pass 4 Verlet Physics + Pass 7 Headlight Beams)
    const hero = this.buildHeroVehicle(
      spec.heroVehicleOrSubject,
      spec,
      textures.rust,
      textures.tire,
      textures.cloth,
      disposables
    );
    scene.add(hero.group);

    // PASS 5: Falling Rain Streaks illuminated brightly inside headlight & streetlamp cones!
    const rainCount = 2200;
    const rainPos = new Float32Array(rainCount * 2 * 3);
    const rainMeta = new Float32Array(rainCount * 2 * 2); // [isBottom, seed]
    const rainRng = mulberry32(spec.seed + 555);
    for (let i = 0; i < rainCount; i++) {
      const rx = (rainRng() - 0.5) * 34;
      const ry = rainRng() * 20;
      const rz = (rainRng() - 0.5) * 68;
      const sd = rainRng();
      const idx = i * 6;
      rainPos[idx] = rx;
      rainPos[idx + 1] = ry;
      rainPos[idx + 2] = rz;
      rainPos[idx + 3] = rx;
      rainPos[idx + 4] = ry - 0.85;
      rainPos[idx + 5] = rz;
      const mIdx = i * 4;
      rainMeta[mIdx] = 0;
      rainMeta[mIdx + 1] = sd;
      rainMeta[mIdx + 2] = 1;
      rainMeta[mIdx + 3] = sd;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
    rainGeo.setAttribute('aMeta', new THREE.BufferAttribute(rainMeta, 2));

    const rainMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uHeroPos: { value: new THREE.Vector3(0, 0, 0) },
        uRainIntensity: { value: spec.weather.rainIntensity },
        uWind: { value: spec.weather.windStrength },
        uHeadlightColor: { value: new THREE.Color(spec.lighting.headlightColorHex) },
        uLampColor: { value: new THREE.Color(spec.lighting.lampColorHex) },
        uLampBulbs: {
          value: lampAnchors.map((l) => l.bulbPos.clone()),
        },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aMeta;
        uniform float uTime;
        uniform vec3 uHeroPos;
        uniform float uWind;
        varying float vTail;
        varying vec3 vWorld;
        void main() {
          vTail = aMeta.x;
          float speed = 22.0 + aMeta.y * 10.0;
          float y = mod(position.y - uTime * speed, 20.0);
          float streakLen = 0.65 + aMeta.y * 0.65;
          vec3 p = vec3(
            position.x + sin(uTime * 1.4 + aMeta.y * 12.0) * 0.4 * uWind + vTail * (0.28 * uWind),
            y - vTail * streakLen,
            position.z + uHeroPos.z - 8.0
          );
          vWorld = p;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uHeroPos;
        uniform float uRainIntensity;
        uniform vec3 uHeadlightColor;
        uniform vec3 uLampColor;
        uniform vec3 uLampBulbs[${LAMP_COUNT}];
        varying float vTail;
        varying vec3 vWorld;
        void main() {
          // Subtle cool base rain visibility
          vec3 col = vec3(0.24, 0.32, 0.42) * 0.42;

          // Brightly illuminate raindrops passing through the forward headlight cone!
          vec3 fromHL = vWorld - vec3(uHeroPos.x, 1.05, uHeroPos.z - 4.8);
          if (fromHL.z < 0.0 && fromHL.z > -32.0) {
            float fwd = -fromHL.z;
            float r = length(vec2(fromHL.x * 0.72, fromHL.y - fwd * 0.02));
            float cone = smoothstep(1.2 + fwd * 0.24, 0.2, r) * smoothstep(26.0, 2.5, fwd);
            col += uHeadlightColor * cone * 0.68;
          }

          // Light up raindrops falling under streetlamp beams
          for (int i = 0; i < ${LAMP_COUNT}; i++) {
            vec3 d = vWorld - uLampBulbs[i];
            if (d.y < 0.0 && d.y > -8.2) {
              float depthBelow = -d.y;
              float r = length(d.xz);
              float cone = smoothstep(0.6 + depthBelow * 0.58, 0.1, r) * smoothstep(8.2, 0.4, depthBelow);
              col += uLampColor * cone * 1.4;
            }
          }

          float alpha = mix(0.85, 0.12, vTail) * (0.28 + uRainIntensity * 0.72);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const rainPoints = new THREE.LineSegments(rainGeo, rainMat);
    rainPoints.frustumCulled = false;
    rainPoints.renderOrder = 9;
    scene.add(rainPoints);
    disposables.push(rainGeo, rainMat);

    // Drifting road-hugging mist layers
    const mistGroup = new THREE.Group();
    const mistMats: THREE.ShaderMaterial[] = [];
    const mistPlaneGeo = new THREE.PlaneGeometry(24, 6);
    disposables.push(mistPlaneGeo);
    for (let m = 0; m < 8; m++) {
      const mMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        uniforms: {
          uColor: { value: new THREE.Color(spec.lighting.fogHex) },
          uTime: { value: m * 1.7 },
          uOpacity: { value: 0.08 + spec.weather.mistDensity * 0.11 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uOpacity;
          varying vec2 vUv;
          void main() {
            float radial = smoothstep(0.5, 0.05, length((vUv - 0.5) * vec2(1.0, 1.4)));
            float wave = 0.65 + 0.35 * sin(vUv.x * 6.0 + uTime * 0.4);
            gl_FragColor = vec4(uColor * 1.25, radial * wave * uOpacity);
          }
        `,
      });
      const mp = new THREE.Mesh(mistPlaneGeo, mMat);
      mp.position.set((m % 2 === 0 ? -1 : 1) * 4.2, 1.3 + (m % 3) * 0.9, 18 - m * 14);
      mp.renderOrder = 6;
      mistGroup.add(mp);
      mistMats.push(mMat);
      disposables.push(mMat);
    }
    scene.add(mistGroup);

    return {
      key,
      spec,
      scene,
      camera,
      mirrorCamera,
      roadMesh,
      roadMat,
      heroGroup: hero.group,
      chassisGroup: hero.chassisGroup,
      wheelMeshes: hero.wheels,
      lampAnchors,
      headlightCones: hero.headlightCones,
      headlightMats: hero.headlightMats,
      headlightSpotL: hero.headlightSpotL,
      headlightSpotR: hero.headlightSpotR,
      headlightWorldL: new THREE.Vector3(),
      headlightWorldR: new THREE.Vector3(),
      headlightDirWorld: new THREE.Vector3(),
      verletRibbons: hero.verletRibbons,
      verletCables,
      lanternMesh: hero.lanternMesh,
      lastElapsedSec: -1,
      hasPrevCamera: false,
      rainPoints,
      rainMat,
      mistGroup,
      mistMats,
      forestGroup,
      propGroup,
      wipers: hero.wipers,
      disposables,
    };
  }

  private addEnvironmentLandmarks(
    env: CinemaWebglEnvironment,
    propGroup: THREE.Group,
    rustMat: THREE.MeshStandardMaterial,
    spec: CinemaWebglSceneSpec,
    disposables: Array<{ dispose: () => void }>
  ) {
    if (env === 'night-city-avenue' || env === 'neon-market-rain') {
      const bldgGeo = new THREE.BoxGeometry(10, 26, 10);
      const bldgMat = new THREE.MeshStandardMaterial({
        color: '#0e1624',
        roughness: 0.72,
        metalness: 0.25,
      });
      const neonMat = new THREE.MeshStandardMaterial({
        color: env === 'neon-market-rain' ? '#38bdf8' : spec.lighting.windowGlowHex,
        emissive: new THREE.Color(env === 'neon-market-rain' ? '#f43f5e' : spec.lighting.windowGlowHex),
        emissiveIntensity: 2.2,
      });
      const neonGeo = new THREE.BoxGeometry(0.25, 3.2, 6.5);
      disposables.push(bldgGeo, bldgMat, neonGeo, neonMat);

      for (let i = 0; i < 12; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = 34 - i * 15;
        const hScale = 0.55 + (i % 4) * 0.35;
        const b = new THREE.Mesh(bldgGeo, bldgMat);
        b.scale.set(1, hScale, 1);
        b.position.set(side * 22, 13 * hScale - 0.1, z);
        const sign = new THREE.Mesh(neonGeo, neonMat);
        sign.position.set(side * 16.8, 5.2, z);
        propGroup.add(b, sign);
      }
    } else if (env === 'coastal-bridge-storm') {
      const pylonGeo = new THREE.BoxGeometry(1.1, 22, 1.4);
      const cableGeo = new THREE.CylinderGeometry(0.06, 0.06, 26, 6);
      disposables.push(pylonGeo, cableGeo);
      for (const z of [-24, -68]) {
        for (const side of [-1, 1]) {
          const pylon = new THREE.Mesh(pylonGeo, rustMat);
          pylon.position.set(side * (ROAD_HALF_WIDTH + 1.6), 11, z);
          const cable = new THREE.Mesh(cableGeo, rustMat);
          cable.position.set(side * (ROAD_HALF_WIDTH + 1.6), 11, z + 10);
          cable.rotation.x = 0.72;
          propGroup.add(pylon, cable);
        }
      }
    } else if (env === 'rural-temple-lane') {
      const pillarGeo = new THREE.CylinderGeometry(0.36, 0.46, 5.2, 8);
      const lanternGeo = new THREE.OctahedronGeometry(0.32, 0);
      const lanternMat = new THREE.MeshStandardMaterial({
        color: '#ffd280',
        emissive: new THREE.Color('#ff9d2e'),
        emissiveIntensity: 3.0,
      });
      disposables.push(pillarGeo, lanternGeo, lanternMat);
      for (const z of [14, -22, -58]) {
        for (const side of [-1, 1]) {
          const pillar = new THREE.Mesh(pillarGeo, rustMat);
          pillar.position.set(side * (ROAD_HALF_WIDTH + 2.4), 2.5, z);
          const lan = new THREE.Mesh(lanternGeo, lanternMat);
          lan.position.set(side * (ROAD_HALF_WIDTH + 2.4), 5.4, z);
          propGroup.add(pillar, lan);
        }
      }
    } else if (env === 'misty-mountain-road') {
      const ridgeGeo = new THREE.ConeGeometry(42, 34, 7);
      const ridgeMat = new THREE.MeshStandardMaterial({ color: '#0c1522', roughness: 0.95 });
      disposables.push(ridgeGeo, ridgeMat);
      for (const [rx, rz, sc] of [[-46, -120, 1.4], [28, -135, 1.7], [58, -96, 1.15]]) {
        const r = new THREE.Mesh(ridgeGeo, ridgeMat);
        r.position.set(rx, 14, rz);
        r.scale.set(sc, sc, sc);
        propGroup.add(r);
      }
    }
  }

  private updateCameraPreset(active: ActiveCinemaScene, progress: number, elapsedSec: number) {
    const cam = active.camera;
    const preset = active.spec.cameraPreset;
    const heroZ = active.heroGroup.position.z;
    const microBob = Math.sin(elapsedSec * 2.2) * 0.04;
    const microSway = Math.cos(elapsedSec * 1.1) * 0.08;
    const isPortrait = cam.aspect < 0.85;
    const pull = isPortrait ? 1.38 : cam.aspect < 1.15 ? 1.14 : 1.0;

    cam.fov = isPortrait ? 60 : 48;
    cam.updateProjectionMatrix();

    switch (preset) {
      case 'low-wet-road-track':
        _vecA.set((-4.8 + progress * 2.0 + microSway) * pull, 1.45 + microBob, heroZ - (16.5 - progress * 3.8) * pull);
        _vecB.set(0.0, 1.75, heroZ + 1.0);
        break;
      case 'hero-front-3q':
        _vecA.set((6.4 - progress * 2.0) * pull, 2.75 + microBob, heroZ - (14.5 - progress * 2.2) * pull);
        _vecB.set(0.0, 1.9, heroZ + 0.5);
        break;
      case 'side-dolly-forest':
        _vecA.set((-9.8 + microSway) * pull, 2.6 + microBob, heroZ + 5.5 - progress * 10.5);
        _vecB.set(0.2, 1.95, heroZ - 1.5);
        break;
      case 'rear-tail-lights':
        _vecA.set((3.6 - progress * 2.4) * pull, 1.95 + microBob, heroZ + (13.5 - progress * 2.5) * pull);
        _vecB.set(0.0, 1.7, heroZ - 3.0);
        break;
      case 'window-pass-by':
        _vecA.set(-5.6 * pull, 2.35 + microBob, heroZ + 7.5 - progress * 14.0);
        _vecB.set(0.0, 2.0, heroZ - 1.0);
        break;
      case 'aerial-pullback':
      default:
        _vecA.set((5.2 - progress * 2.5) * pull, 5.2 + progress * 3.8, heroZ - (15.5 + progress * 4.5) * pull);
        _vecB.set(0.0, 1.7, heroZ + 1.5);
        break;
    }

    cam.position.copy(_vecA);
    cam.lookAt(_vecB);
    cam.updateMatrixWorld();
  }

  private buildStoryWorldScene(spec: CinemaWebglSceneSpec, key: string): ActiveStoryWorldScene {
    const disposables: Array<{ dispose: () => void }> = [];
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(spec.lighting.fogHex);
    scene.fog = new THREE.FogExp2(spec.lighting.fogHex, 0.011 + spec.weather.mistDensity * 0.008);
    if (this.envMapRT) {
      scene.environment = this.envMapRT.texture;
      scene.environmentIntensity = spec.timeOfDay === 'night' ? 0.62 : 0.92;
    }

    const aspect = this.activeWidth / Math.max(1, this.activeHeight);
    const camera = new THREE.PerspectiveCamera(aspect < 0.85 ? 60 : 48, aspect, 0.2, 260);
    const mirrorCamera = new THREE.PerspectiveCamera(aspect < 0.85 ? 60 : 48, aspect, 0.2, 260);

    // Sky dome gradient matching the story's palette
    const skyGeo = new THREE.SphereGeometry(195, 24, 14);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(spec.lighting.skyTopHex) },
        uHorizon: { value: new THREE.Color(spec.lighting.skyHorizonHex) },
        uFog: { value: new THREE.Color(spec.lighting.fogHex) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uFog;
        varying vec3 vPos;
        void main() {
          float h = clamp(normalize(vPos).y, -0.1, 1.0);
          vec3 col = mix(uHorizon, uTop, pow(max(h, 0.0), 0.55));
          col = mix(uFog, col, smoothstep(-0.08, 0.14, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));
    disposables.push(skyGeo, skyMat);

    // Warm/cool 3-point cinema lighting
    const hemi = new THREE.HemisphereLight('#5e82ad', '#181c22', spec.timeOfDay === 'night' ? 0.72 : 1.15);
    const keyDir = new THREE.DirectionalLight(spec.lighting.warmHighlightHex, spec.timeOfDay === 'night' ? 1.1 : 1.55);
    keyDir.position.set(18, 26, -24);
    const rimDir = new THREE.DirectionalLight('#7ea8db', 0.62);
    rimDir.position.set(-18, 14, 18);
    scene.add(hemi, keyDir, rimDir);

    const world = buildStoryWorld(scene, spec, this.maxAnisotropy);
    return {
      key,
      spec,
      scene,
      camera,
      mirrorCamera,
      world,
      hasPrevCamera: false,
      lastElapsedSec: -1,
      disposables,
    };
  }

  public renderCinemaSceneToCanvas(params: {
    targetCtx: CanvasRenderingContext2D;
    width: number;
    height: number;
    spec: CinemaWebglSceneSpec;
    elapsedSec: number;
    durationSec: number;
  }): boolean {
    const { targetCtx, width, height, spec, elapsedSec, durationSec } = params;
    if (!this.ensureRenderer(width, height) || !this.renderer || !this.glCanvas) {
      return false;
    }

    const desiredKey = JSON.stringify({
      env: spec.environment,
      hero: spec.heroVehicleOrSubject,
      time: spec.timeOfDay,
      inst: spec.instancing,
      seed: spec.seed,
      lamps: spec.lighting.lampColorHex,
      hl: spec.lighting.headlightColorHex,
      tl: spec.lighting.tailLightHex,
      win: spec.lighting.windowGlowHex,
    });

    const useStoryWorld = !isRoadEnvironment(spec.environment);
    if (useStoryWorld) {
      if (!this.activeStoryScene || this.activeStoryScene.key !== desiredKey) {
        this.disposeActiveScene();
        this.activeStoryScene = this.buildStoryWorldScene(spec, desiredKey);
        if (this.composer && this.composer.passes.length > 0) {
          const renderPass = this.composer.passes[0] as RenderPass;
          renderPass.scene = this.activeStoryScene.scene;
          renderPass.camera = this.activeStoryScene.camera;
        }
      }
      const sw = this.activeStoryScene;
      const safeDur = Math.max(2, durationSec || 7);
      const progress = Math.max(0, Math.min(1, elapsedSec / safeDur));
      const aspect = width / Math.max(1, height);
      sw.camera.aspect = aspect;
      sw.world.updateCamera(sw.camera, progress, elapsedSec, aspect);
      sw.world.update(elapsedSec, progress);

      const dtRaw = sw.lastElapsedSec < 0 ? 0.016 : elapsedSec - sw.lastElapsedSec;
      const needsReset = sw.lastElapsedSec < 0 || dtRaw < -0.02 || dtRaw > 0.3;
      sw.lastElapsedSec = elapsedSec;

      if (!this.isSoftwareGl && this.reflectionRT && this.depthRT && this.composer && this.gradePass && this.bloomPass && this.motionBlurPass) {
        // Pass 5: Planar reflection into reflectionRT
        const mCam = sw.mirrorCamera;
        mCam.copy(sw.camera);
        mCam.position.set(sw.camera.position.x, -sw.camera.position.y, sw.camera.position.z);
        sw.camera.getWorldDirection(_vecC);
        _vecC.y = -_vecC.y;
        mCam.up.set(0, 1, 0);
        mCam.lookAt(mCam.position.x + _vecC.x * 10, mCam.position.y + _vecC.y * 10, mCam.position.z + _vecC.z * 10);
        mCam.updateMatrixWorld();
        mCam.updateProjectionMatrix();

        sw.world.reflectiveMat.uniforms.uReflectTex.value = this.reflectionRT.texture;
        sw.world.reflectiveMat.uniforms.uHasReflect.value = 1.0;
        this.renderer.setRenderTarget(this.reflectionRT);
        this.renderer.clear();
        this.renderer.render(sw.scene, mCam);

        // Pass 7 & 8: Depth pre-pass
        sw.world.reflectiveMat.uniforms.uHasReflect.value = 0.0;
        this.renderer.setRenderTarget(this.depthRT);
        this.renderer.clear();
        this.renderer.render(sw.scene, sw.camera);
        sw.world.reflectiveMat.uniforms.uHasReflect.value = 1.0;

        _currViewProj.multiplyMatrices(sw.camera.projectionMatrix, sw.camera.matrixWorldInverse);
        _currInvViewProj.copy(_currViewProj).invert();
        if (!sw.hasPrevCamera || needsReset) {
          _prevViewProj.copy(_currViewProj);
          sw.hasPrevCamera = true;
        }
        this.motionBlurPass.uniforms.uDepthTex.value = this.depthRT.depthTexture;
        this.motionBlurPass.uniforms.uHasDepth.value = 1.0;
        this.motionBlurPass.uniforms.uInvViewProj.value.copy(_currInvViewProj);
        this.motionBlurPass.uniforms.uPrevViewProj.value.copy(_prevViewProj);
        this.motionBlurPass.uniforms.uBlurStrength.value = (spec.physics?.motionBlurStrength ?? 0.35) * 0.65;
        this.motionBlurPass.uniforms.uRadialSpeed.value = 0.0028;
        this.motionBlurPass.uniforms.uTime.value = elapsedSec;
        _prevViewProj.copy(_currViewProj);

        this.renderer.setRenderTarget(null);
        this.bloomPass.strength = 0.34;
        this.gradePass.uniforms.uTime.value = elapsedSec;
        this.gradePass.uniforms.uCoolShadow.value.set(spec.lighting.coolShadowHex);
        this.gradePass.uniforms.uWarmHighlight.value.set(spec.lighting.warmHighlightHex);
        this.gradePass.uniforms.uExposure.value = spec.timeOfDay === 'night' ? 1.06 : 0.98;
        this.composer.render();
      } else {
        sw.world.reflectiveMat.uniforms.uHasReflect.value = 0.0;
        this.renderer.setRenderTarget(null);
        this.renderer.render(sw.scene, sw.camera);
      }
      targetCtx.drawImage(this.glCanvas, 0, 0, width, height);
      return true;
    }

    if (!this.activeScene || this.activeScene.key !== desiredKey) {
      this.disposeActiveScene();
      this.activeScene = this.buildSceneForSpec(spec);
      if (this.composer && this.composer.passes.length > 0) {
        const renderPass = this.composer.passes[0] as RenderPass;
        renderPass.scene = this.activeScene.scene;
        renderPass.camera = this.activeScene.camera;
      }
    }

    const active = this.activeScene;
    const safeDur = Math.max(2, durationSec || 7);
    const progress = Math.max(0, Math.min(1, elapsedSec / safeDur));

    // Smooth forward vehicle travel along the rain-slicked road
    const travelSpeed = 6.8;
    const heroZ = 6 - elapsedSec * travelSpeed;
    const roadBump = Math.sin(elapsedSec * 9.0) * 0.018 + Math.sin(elapsedSec * 14.3) * 0.008;
    active.heroGroup.position.set(Math.sin(elapsedSec * 0.45) * 0.14, 0, heroZ);

    // PASS 4: Chassis spring-damped suspension pitch & roll responding to wet road unevenness
    const suspStiff = spec.physics?.suspensionStiffness ?? 0.72;
    const suspFlex = 1.45 - suspStiff * 0.85;
    active.chassisGroup.position.y = roadBump * suspFlex;
    active.chassisGroup.rotation.x = Math.sin(elapsedSec * 3.4) * 0.007 * suspFlex;
    active.chassisGroup.rotation.z = Math.cos(elapsedSec * 0.45) * 0.011 * suspFlex;

    // Loop roadside streetlamps (poles + gooseneck arms + bulbs + lights + cones) smoothly
    const totalSpan = LAMP_COUNT * 26;
    for (let i = 0; i < active.lampAnchors.length; i++) {
      const lamp = active.lampAnchors[i];
      let relZ = lamp.baseZ - heroZ;
      while (relZ > 48) {
        lamp.baseZ -= totalSpan;
        relZ = lamp.baseZ - heroZ;
      }
      while (relZ < -totalSpan + 48) {
        lamp.baseZ += totalSpan;
        relZ = lamp.baseZ - heroZ;
      }
      lamp.bulbPos.z = lamp.baseZ;
      lamp.poleMesh.position.z = lamp.baseZ;
      lamp.light.position.z = lamp.baseZ;
      lamp.cone.position.z = lamp.baseZ;
      lamp.mat.uniforms.uTime.value = elapsedSec;
      active.roadMat.uniforms.uLampPositions.value[i].copy(lamp.bulbPos);
      active.rainMat.uniforms.uLampBulbs.value[i].copy(lamp.bulbPos);
    }

    // PASS 4: Deterministic fixed-timestep Verlet physics step (auto-resets cleanly on timeline seek!)
    const dtRaw = active.lastElapsedSec < 0 ? 0.016 : elapsedSec - active.lastElapsedSec;
    const needsReset = active.lastElapsedSec < 0 || dtRaw < -0.02 || dtRaw > 0.3;
    const dt = needsReset ? 0.016 : Math.max(0.008, Math.min(0.033, dtRaw));
    const windPower = (spec.physics?.verletWindStrength ?? 0.68) * (0.65 + spec.weather.windStrength * 0.7);

    // Step hanging mudflaps, fluttering roof straps & lantern cord
    for (const r of active.verletRibbons) {
      if (needsReset) {
        r.chain.resetStraight(r.localAnchor, r.kind === 'strap' ? _vecA.set(0, -0.1, 1).normalize() : _vecA.set(0, -1, 0), false);
      } else {
        r.chain.setAnchors(r.localAnchor);
      }
      const gustX = Math.sin(elapsedSec * 5.2 + r.phase) * 3.8 * windPower;
      const whipZ =
        r.kind === 'strap'
          ? 12.0 + Math.cos(elapsedSec * 9.4 + r.phase) * 3.5 * windPower
          : r.kind === 'mudflap'
            ? 14.5 + Math.sin(elapsedSec * 8.6 + r.phase) * 4.5 * windPower
            : 2.2 + Math.sin(elapsedSec * 4.0) * 1.4 * windPower;
      const gravY = r.kind === 'strap' ? -13.5 : -16.5;
      r.chain.step(dt, gustX, gravY, whipZ, 4);

      const posAttr = r.geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < r.chain.pos.length; i++) {
        const pt = r.chain.pos[i];
        const vBase = i * 6;
        posAttr.array[vBase] = pt.x - r.halfWidth;
        posAttr.array[vBase + 1] = pt.y;
        posAttr.array[vBase + 2] = pt.z;
        posAttr.array[vBase + 3] = pt.x + r.halfWidth;
        posAttr.array[vBase + 4] = pt.y;
        posAttr.array[vBase + 5] = pt.z;
      }
      posAttr.needsUpdate = true;
      r.geo.computeVertexNormals();

      if (r.kind === 'lantern-cord' && active.lanternMesh) {
        const tip = r.chain.pos[r.chain.pos.length - 1];
        active.lanternMesh.position.set(tip.x, tip.y - 0.14, tip.z);
      }
    }

    // Step swaying overhead catenary power cables spanning roadside poles
    for (const c of active.verletCables) {
      const lampA = active.lampAnchors[c.lampAIdx];
      const lampB = active.lampAnchors[c.lampBIdx];
      const spanDist = Math.abs(lampA.baseZ - lampB.baseZ);
      _vecA.set(lampA.position.x, 7.15, lampA.baseZ);
      _vecB.set(lampB.position.x, 7.15, lampB.baseZ);
      // Hide cable when poles wrap across the far end of the corridor
      const validSpan = spanDist < 60;
      c.line.visible = validSpan;
      if (!validSpan) continue;
      if (needsReset) {
        c.chain.resetStraight(_vecA, _vecB, true);
      } else {
        c.chain.setAnchors(_vecA, _vecB);
        c.chain.step(
          dt,
          Math.sin(elapsedSec * 2.1 + c.lampAIdx * 0.9) * 3.2 * windPower,
          -9.8,
          Math.cos(elapsedSec * 1.4 + c.side) * 0.8 * windPower,
          5
        );
      }
      const cAttr = c.geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < c.chain.pos.length; i++) {
        const pt = c.chain.pos[i];
        cAttr.array[i * 3] = pt.x;
        cAttr.array[i * 3 + 1] = pt.y;
        cAttr.array[i * 3 + 2] = pt.z;
      }
      cAttr.needsUpdate = true;
    }
    active.lastElapsedSec = elapsedSec;

    // Spin wheels & swing windshield wipers
    const wheelAngle = -(elapsedSec * travelSpeed) / 0.54;
    for (const w of active.wheelMeshes) w.rotation.x = wheelAngle;
    for (const wp of active.wipers) wp.rotation.z = Math.sin(elapsedSec * 3.8) * 0.72;

    // Update road, rain, headlight beam, and mist uniforms
    active.roadMat.uniforms.uTime.value = elapsedSec;
    active.roadMat.uniforms.uHeroZ.value = heroZ;
    active.rainMat.uniforms.uTime.value = elapsedSec;
    active.rainMat.uniforms.uHeroPos.value.copy(active.heroGroup.position);
    for (const hm of active.headlightMats) hm.uniforms.uTime.value = elapsedSec;
    for (const mm of active.mistMats) mm.uniforms.uTime.value = elapsedSec + 1.0;

    // Sync aspect ratio & camera preset
    active.camera.aspect = width / Math.max(1, height);
    active.camera.updateProjectionMatrix();
    this.updateCameraPreset(active, progress, elapsedSec);

    // Move drifting mist sheets with hero Z
    for (let m = 0; m < active.mistGroup.children.length; m++) {
      const mp = active.mistGroup.children[m];
      mp.position.z = heroZ + 12 - m * 12;
      mp.lookAt(active.camera.position);
    }

    // Full 9-Pass GPU Path vs Software WebGL Fast Path (exact same scene content, 3D models & Verlet physics!)
    if (!this.isSoftwareGl && this.reflectionRT && this.depthRT && this.composer && this.gradePass && this.bloomPass && this.motionBlurPass) {
      // ---- PASS 5: Render mirrored-camera planar reflection into reflectionRT ----
      const mCam = active.mirrorCamera;
      mCam.copy(active.camera);
      mCam.position.set(active.camera.position.x, -active.camera.position.y, active.camera.position.z);
      active.camera.getWorldDirection(_vecC);
      _vecC.y = -_vecC.y;
      mCam.up.set(0, 1, 0);
      mCam.lookAt(mCam.position.x + _vecC.x * 10, mCam.position.y + _vecC.y * 10, mCam.position.z + _vecC.z * 10);
      mCam.updateMatrixWorld();
      mCam.updateProjectionMatrix();

      _reflMatrix.copy(_biasMatrix);
      _reflMatrix.multiply(mCam.projectionMatrix);
      _reflMatrix.multiply(mCam.matrixWorldInverse);
      active.roadMat.uniforms.uTextureMatrix.value.copy(_reflMatrix);
      active.roadMat.uniforms.uReflectionTex.value = this.reflectionRT.texture;
      active.roadMat.uniforms.uHasReflection.value = 1.0;

      // Hide road, rain, volumetric beams during mirrored reflection pass
      active.roadMesh.visible = false;
      active.rainPoints.visible = false;
      active.mistGroup.visible = false;
      for (const hc of active.headlightCones) hc.visible = false;
      for (const la of active.lampAnchors) la.cone.visible = false;

      this.renderer.setRenderTarget(this.reflectionRT);
      this.renderer.clear();
      this.renderer.render(active.scene, mCam);

      // ---- PASS 7 & 8 (Depth pre-pass): Render scene depth buffer for volumetrics & motion blur ----
      active.roadMesh.visible = true;
      active.roadMat.uniforms.uHasReflection.value = 0.0;
      this.renderer.setRenderTarget(this.depthRT);
      this.renderer.clear();
      this.renderer.render(active.scene, active.camera);
      active.roadMat.uniforms.uHasReflection.value = 1.0;

      // Restore rain, mist, volumetric beams with depth buffer bound
      active.rainPoints.visible = true;
      active.mistGroup.visible = true;
      for (const hc of active.headlightCones) hc.visible = true;
      for (const la of active.lampAnchors) la.cone.visible = true;
      const bindDepth = (m: THREE.ShaderMaterial) => {
        m.uniforms.uDepthTex.value = this.depthRT!.depthTexture;
        m.uniforms.uHasDepth.value = 1.0;
        m.uniforms.uResolution.value.set(width, height);
        m.uniforms.uNear.value = active.camera.near;
        m.uniforms.uFar.value = active.camera.far;
      };
      for (const hm of active.headlightMats) bindDepth(hm);
      for (const la of active.lampAnchors) bindDepth(la.mat);

      // ---- PASS 8: Update depth-reprojected Motion Blur matrices ----
      _currViewProj.multiplyMatrices(active.camera.projectionMatrix, active.camera.matrixWorldInverse);
      _currInvViewProj.copy(_currViewProj).invert();
      if (!active.hasPrevCamera || needsReset) {
        _prevViewProj.copy(_currViewProj);
        active.hasPrevCamera = true;
      }
      this.motionBlurPass.uniforms.uDepthTex.value = this.depthRT.depthTexture;
      this.motionBlurPass.uniforms.uHasDepth.value = 1.0;
      this.motionBlurPass.uniforms.uInvViewProj.value.copy(_currInvViewProj);
      this.motionBlurPass.uniforms.uPrevViewProj.value.copy(_prevViewProj);
      this.motionBlurPass.uniforms.uBlurStrength.value = spec.physics?.motionBlurStrength ?? 0.62;
      this.motionBlurPass.uniforms.uRadialSpeed.value =
        spec.cameraPreset === 'low-wet-road-track' || spec.cameraPreset === 'window-pass-by' ? 0.011 : 0.0065;
      this.motionBlurPass.uniforms.uTime.value = elapsedSec;
      _prevViewProj.copy(_currViewProj);

      // ---- PASS 6, 8 & 9: Render full scene -> Selective UnrealBloomPass -> Motion Blur -> ACES Colour Grading ----
      this.renderer.setRenderTarget(null);
      this.bloomPass.strength = spec.timeOfDay === 'night' ? 0.38 : 0.28;
      this.gradePass.uniforms.uTime.value = elapsedSec;
      this.gradePass.uniforms.uCoolShadow.value.set(spec.lighting.coolShadowHex);
      this.gradePass.uniforms.uWarmHighlight.value.set(spec.lighting.warmHighlightHex);
      this.gradePass.uniforms.uExposure.value = spec.timeOfDay === 'night' ? 1.04 : 0.96;

      this.composer.render();
    } else {
      // Software WebGL fallback (keeps exact same 700/1500/5000 instancing, sculpted 3D models, Verlet physics & rain)
      active.roadMat.uniforms.uHasReflection.value = 0.0;
      for (const hm of active.headlightMats) hm.uniforms.uHasDepth.value = 0.0;
      for (const la of active.lampAnchors) la.mat.uniforms.uHasDepth.value = 0.0;
      this.renderer.setRenderTarget(null);
      this.renderer.render(active.scene, active.camera);
    }

    targetCtx.drawImage(this.glCanvas, 0, 0, width, height);
    return true;
  }

  public dispose() {
    this.disposeActiveScene();
    this.reflectionRT?.dispose();
    this.depthRT?.dispose();
    this.composer?.dispose();
    this.envMapRT?.dispose();
    this.pmremGenerator?.dispose();
    const sets = Object.values(this.sharedTextures);
    for (const s of sets) {
      if (!s) continue;
      s.map.dispose();
      s.roughnessMap.dispose();
      s.normalMap.dispose();
      s.maskMap?.dispose();
    }
    this.sharedTextures = {};
    this.renderer?.dispose();
    this.renderer = null;
    this.glCanvas = null;
  }
}

export const cinemaWebglRenderer = new CinemaWebglRenderer();
