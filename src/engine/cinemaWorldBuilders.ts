import * as THREE from 'three';
import type { CinemaWebglSceneSpec } from '../types/studio';

export interface StoryWorldAnimHandle {
  group: THREE.Group;
  reflectiveMat: THREE.ShaderMaterial;
  heroPivot: THREE.Group;
  beamMeshes: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial; baseRotY: number; spinSpeed: number }>;
  flickerLights: Array<{ light: THREE.PointLight; baseIntensity: number; phase: number }>;
  verletFlags: Array<{
    geo: THREE.BufferGeometry;
    cols: number;
    rows: number;
    width: number;
    height: number;
    anchorPos: THREE.Vector3;
    phase: number;
    kind: 'sail' | 'banner' | 'awning' | 'prayer-flag';
  }>;
  swingLanterns: Array<{ pivot: THREE.Group; phase: number; amp: number }>;
  spinnerRings: Array<{ obj: THREE.Object3D; axis: 'x' | 'y' | 'z'; speed: number }>;
  particlesMat: THREE.ShaderMaterial;
  updateCamera: (camera: THREE.PerspectiveCamera, progress: number, elapsedSec: number, aspect: number) => void;
  update: (elapsedSec: number, progress: number) => void;
  disposables: Array<{ dispose: () => void }>;
}

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createWoodPlankTexture(anisotropy: number, base = '#4e3320', dark = '#2f1d11'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 512, 512);
  const plankH = 42;
  for (let y = 0; y < 512; y += plankH) {
    const shade = ((y * 7) % 18) - 9;
    ctx.fillStyle = shade > 0 ? 'rgba(255,220,175,0.06)' : 'rgba(10,6,2,0.12)';
    ctx.fillRect(0, y, 512, plankH - 3);
    ctx.fillStyle = dark;
    ctx.fillRect(0, y + plankH - 3, 512, 3);
    for (let g = 0; g < 16; g++) {
      ctx.fillStyle = g % 2 === 0 ? 'rgba(0,0,0,0.09)' : 'rgba(255,205,150,0.04)';
      ctx.fillRect(0, y + 3 + (g * (plankH - 6)) / 16, 512, 1.5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = anisotropy;
  return tex;
}

function createStoneTileTexture(anisotropy: number, base = '#2e3138', grout = '#17191e'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = grout;
  ctx.fillRect(0, 0, 512, 512);
  const size = 64;
  for (let r = 0; r < 8; r++) {
    for (let col = 0; col < 8; col++) {
      const ox = (r % 2) * (size / 2);
      const x = (col * size + ox) % 512;
      const v = ((r * 13 + col * 7) % 16) - 8;
      ctx.fillStyle = base;
      ctx.fillRect(x + 2, r * size + 2, size - 4, size - 4);
      ctx.fillStyle = v > 0 ? `rgba(255,240,210,${v * 0.008})` : `rgba(0,0,0,${-v * 0.015})`;
      ctx.fillRect(x + 2, r * size + 2, size - 4, size - 4);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.anisotropy = anisotropy;
  return tex;
}

function createWovenSailTexture(anisotropy: number, tint = '#e8d8b9', stripe = '#8f3f2a'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = stripe;
  ctx.fillRect(0, 42, 256, 18);
  ctx.fillRect(0, 196, 256, 18);
  for (let i = 0; i < 256; i += 8) {
    ctx.fillStyle = 'rgba(70,45,25,0.08)';
    ctx.fillRect(i, 0, 1, 256);
    ctx.fillRect(0, i, 256, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function createReflectiveSurfaceMaterial(
  baseColorHex: string,
  shallowColorHex: string,
  waveScale: number,
  glossStrength: number,
  isWater: boolean
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBaseColor: { value: new THREE.Color(baseColorHex) },
      uShallowColor: { value: new THREE.Color(shallowColorHex) },
      uSunDir: { value: new THREE.Vector3(0.25, 0.42, -0.88).normalize() },
      uSunColor: { value: new THREE.Color('#ffcb85') },
      uReflectTex: { value: null as THREE.Texture | null },
      uHasReflect: { value: 0.0 },
      uWaveScale: { value: waveScale },
      uGloss: { value: glossStrength },
      uIsWater: { value: isWater ? 1.0 : 0.0 },
      uFogColor: { value: new THREE.Color('#13243a') },
      uFogDensity: { value: 0.012 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWaveScale;
      uniform float uIsWater;
      varying vec3 vWorldPos;
      varying vec4 vClipPos;
      varying float vWaveH;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w = 0.0;
        if (uIsWater > 0.5) {
          w = sin(wp.x * 0.22 + uTime * 1.1) * 0.14
            + cos(wp.z * 0.19 - uTime * 0.9) * 0.12
            + sin((wp.x + wp.z) * 0.48 + uTime * 1.8) * 0.05;
          wp.y += w * uWaveScale;
        }
        vWaveH = w;
        vWorldPos = wp.xyz;
        vClipPos = projectionMatrix * viewMatrix * wp;
        gl_Position = vClipPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uBaseColor;
      uniform vec3 uShallowColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform sampler2D uReflectTex;
      uniform float uHasReflect;
      uniform float uGloss;
      uniform float uIsWater;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vWorldPos;
      varying vec4 vClipPos;
      varying float vWaveH;

      void main() {
        vec2 p = vWorldPos.xz;
        float r1 = sin(p.x * 0.72 + uTime * 1.55) * cos(p.y * 0.65 - uTime * 1.25);
        float r2 = sin(p.x * 1.85 - p.y * 1.35 + uTime * 2.2);
        vec3 n = normalize(vec3(
          (r1 * 0.055 + r2 * 0.03) * (uIsWater > 0.5 ? 1.0 : 0.22),
          1.0,
          (r1 * 0.055 - r2 * 0.03) * (uIsWater > 0.5 ? 1.0 : 0.22)
        ));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(n, V), 0.0), 3.6);
        fresnel = clamp(0.14 + fresnel * 0.86, 0.0, 1.0);

        float distCenter = length(p);
        vec3 col = mix(uShallowColor, uBaseColor, smoothstep(10.0, 48.0, distCenter));
        if (uIsWater > 0.5) {
          col += vec3(0.06, 0.11, 0.14) * max(vWaveH, 0.0);
        }

        // Planar mirrored reflection (Pass 5)
        vec2 ndc = (vClipPos.xy / max(vClipPos.w, 0.001)) * 0.5 + 0.5;
        vec2 rUv = clamp(vec2(ndc.x, 1.0 - ndc.y) + n.xz * (uIsWater > 0.5 ? 0.06 : 0.02), vec2(0.005), vec2(0.995));
        vec3 reflCol = uHasReflect > 0.5
          ? (texture2D(uReflectTex, rUv).rgb * 0.55
            + texture2D(uReflectTex, rUv + vec2(0.004, 0.0)).rgb * 0.225
            + texture2D(uReflectTex, rUv - vec2(0.004, 0.0)).rgb * 0.225)
          : mix(uShallowColor, uSunColor * 0.45, fresnel);
        col = mix(col, reflCol, fresnel * uGloss);

        // Specular moon/sunset path on water or wet stone
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(n, H), 0.0), uIsWater > 0.5 ? 96.0 : 54.0);
        col += uSunColor * spec * (uIsWater > 0.5 ? 0.85 : 0.45);

        // Horizon fog blend
        float dist = length(cameraPosition - vWorldPos);
        float fogAmt = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        col = mix(col, uFogColor, clamp(fogAmt, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createSoftShaftMaterial(colorHex: string, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0 },
      uOpacity: { value: opacity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float fres = pow(abs(dot(vNormal, vViewDir)), 1.6);
        float along = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.08, vUv.y);
        float wave = 0.85 + 0.15 * sin(vUv.y * 10.0 - uTime * 0.9);
        float a = fres * along * wave * uOpacity;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
}

function buildClothFlagGeometry(width: number, height: number, cols = 8, rows = 5): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, cols, rows);
  geo.translate(width * 0.5, 0, 0);
  return geo;
}

function addPalmInstanced(
  scene: THREE.Scene,
  count: number,
  positions: Array<{ x: number; y: number; z: number; s: number; rot: number }>,
  disposables: Array<{ dispose: () => void }>
) {
  // Curved palm trunk
  const trunkCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.45, 3.2, 0.15),
    new THREE.Vector3(0.95, 6.4, 0.2),
    new THREE.Vector3(1.25, 9.0, 0.05),
  ]);
  const trunkGeo = new THREE.TubeGeometry(trunkCurve, 10, 0.24, 6, false);
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#4a3728', roughness: 0.92, metalness: 0.02 });

  // Radiating frond cluster (merged manually into a simple cross-frond crown geometry)
  const crownGeo = new THREE.ConeGeometry(3.4, 2.3, 7, 1, true);
  crownGeo.scale(1.0, 0.45, 1.0);
  crownGeo.translate(1.25, 9.2, 0.05);
  const crownMat = new THREE.MeshStandardMaterial({
    color: '#1e4630',
    roughness: 0.85,
    side: THREE.DoubleSide,
  });

  const n = Math.min(count, positions.length);
  const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, n);
  const crownIM = new THREE.InstancedMesh(crownGeo, crownMat, n);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let i = 0; i < n; i++) {
    const p = positions[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.rot, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    trunkIM.setMatrixAt(i, dummy.matrix);
    crownIM.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.32 + ((i % 7) - 3) * 0.012, 0.42, 0.22 + (i % 5) * 0.025);
    crownIM.setColorAt(i, color);
  }
  trunkIM.instanceMatrix.needsUpdate = true;
  crownIM.instanceMatrix.needsUpdate = true;
  if (crownIM.instanceColor) crownIM.instanceColor.needsUpdate = true;
  trunkIM.computeBoundingSphere();
  crownIM.computeBoundingSphere();
  scene.add(trunkIM, crownIM);
  disposables.push(trunkGeo, trunkMat, crownGeo, crownMat);
}

function addPineOrCypressInstanced(
  scene: THREE.Scene,
  positions: Array<{ x: number; y: number; z: number; s: number; rot: number }>,
  slimCypress: boolean,
  baseHue: number,
  disposables: Array<{ dispose: () => void }>
) {
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6);
  trunkGeo.translate(0, 1.1, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#3b2c20', roughness: 0.94 });
  const coneGeo = slimCypress
    ? new THREE.ConeGeometry(1.1, 8.2, 7)
    : new THREE.ConeGeometry(2.6, 7.6, 7);
  coneGeo.translate(0, slimCypress ? 5.6 : 5.1, 0);
  const coneMat = new THREE.MeshStandardMaterial({ color: '#243c2f', roughness: 0.88 });

  const n = positions.length;
  const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, n);
  const coneIM = new THREE.InstancedMesh(coneGeo, coneMat, n);
  const dummy = new THREE.Object3D();
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const p = positions[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.rot, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    trunkIM.setMatrixAt(i, dummy.matrix);
    coneIM.setMatrixAt(i, dummy.matrix);
    c.setHSL(baseHue + ((i % 5) - 2) * 0.015, 0.34, 0.19 + (i % 6) * 0.02);
    coneIM.setColorAt(i, c);
  }
  trunkIM.instanceMatrix.needsUpdate = true;
  coneIM.instanceMatrix.needsUpdate = true;
  if (coneIM.instanceColor) coneIM.instanceColor.needsUpdate = true;
  trunkIM.computeBoundingSphere();
  coneIM.computeBoundingSphere();
  scene.add(trunkIM, coneIM);
  disposables.push(trunkGeo, trunkMat, coneGeo, coneMat);
}

function addBushesAndGrass(
  scene: THREE.Scene,
  positions: Array<{ x: number; y: number; z: number; s: number }>,
  tintHex: string,
  disposables: Array<{ dispose: () => void }>
) {
  const bushGeo = new THREE.DodecahedronGeometry(0.95, 0);
  bushGeo.scale(1.2, 0.72, 1.1);
  bushGeo.translate(0, 0.45, 0);
  const bushMat = new THREE.MeshStandardMaterial({ color: tintHex, roughness: 0.9 });
  const n = positions.length;
  const im = new THREE.InstancedMesh(bushGeo, bushMat, n);
  const dummy = new THREE.Object3D();
  const c = new THREE.Color();
  const base = new THREE.Color(tintHex);
  for (let i = 0; i < n; i++) {
    const p = positions[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, i * 1.17, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    im.setMatrixAt(i, dummy.matrix);
    c.copy(base).offsetHSL(((i % 7) - 3) * 0.01, 0, ((i % 5) - 2) * 0.03);
    im.setColorAt(i, c);
  }
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.computeBoundingSphere();
  scene.add(im);
  disposables.push(bushGeo, bushMat);
}

function createAmbientParticles(
  count: number,
  spreadX: number,
  spreadY: number,
  spreadZ: number,
  colorHex: string,
  riseSpeed: number,
  seed: number,
  disposables: Array<{ dispose: () => void }>
): { points: THREE.Points; mat: THREE.ShaderMaterial } {
  const rng = seededRng(seed);
  const pos = new Float32Array(count * 3);
  const meta = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rng() - 0.5) * spreadX;
    pos[i * 3 + 1] = rng() * spreadY;
    pos[i * 3 + 2] = (rng() - 0.5) * spreadZ;
    meta[i * 2] = rng();
    meta[i * 2 + 1] = 0.6 + rng() * 1.6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMeta', new THREE.BufferAttribute(meta, 2));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uRise: { value: riseSpeed },
      uHeight: { value: spreadY },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aMeta;
      uniform float uTime;
      uniform float uRise;
      uniform float uHeight;
      varying float vFade;
      void main() {
        vec3 p = position;
        p.y = mod(p.y + uTime * uRise * (0.6 + aMeta.x), uHeight);
        p.x += sin(uTime * 0.7 + aMeta.x * 20.0) * 1.2;
        p.z += cos(uTime * 0.55 + aMeta.x * 16.0) * 1.0;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp(aMeta.y * (18.0 / max(1.5, -mv.z)), 1.5, 5.5);
        vFade = smoothstep(0.0, 0.2, p.y / uHeight) * smoothstep(1.0, 0.7, p.y / uHeight);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vFade;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        gl_FragColor = vec4(uColor, smoothstep(0.5, 0.05, d) * vFade * 0.72);
      }
    `,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  disposables.push(geo, mat);
  return { points, mat };
}

function buildSailingShipHero(
  woodTex: THREE.CanvasTexture,
  sailTex: THREE.CanvasTexture,
  lampHex: string,
  verletFlags: StoryWorldAnimHandle['verletFlags'],
  swingLanterns: StoryWorldAnimHandle['swingLanterns'],
  flickerLights: StoryWorldAnimHandle['flickerLights'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const ship = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.72, metalness: 0.06 });
  const darkWood = new THREE.MeshStandardMaterial({ color: '#2b1b11', roughness: 0.8 });
  const brassMat = new THREE.MeshStandardMaterial({ color: '#c89b4b', roughness: 0.32, metalness: 0.85 });
  const sailMat = new THREE.MeshStandardMaterial({
    map: sailTex,
    roughness: 0.88,
    side: THREE.DoubleSide,
  });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: '#ffe0a3',
    emissive: new THREE.Color(lampHex),
    emissiveIntensity: 2.1,
    roughness: 0.25,
  });
  disposables.push(hullMat, darkWood, brassMat, sailMat, lanternMat);

  // Sculpted beveled hull profile (ExtrudeGeometry)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-6.2, 0.4);
  hullShape.quadraticCurveTo(-5.2, -1.0, -3.5, -1.1);
  hullShape.lineTo(3.8, -1.1);
  hullShape.quadraticCurveTo(5.8, -0.8, 7.6, 1.85); // graceful upturned dhow prow
  hullShape.lineTo(6.4, 2.05);
  hullShape.lineTo(3.4, 1.25);
  hullShape.lineTo(-3.4, 1.25);
  hullShape.lineTo(-6.4, 2.25); // raised stern deck
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 3.4,
    bevelEnabled: true,
    bevelThickness: 0.48,
    bevelSize: 0.28,
    bevelSegments: 3,
  });
  hullGeo.translate(0, 0, -1.7);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.7;
  ship.add(hull);
  disposables.push(hullGeo);

  // Raised stern cabin with warm glowing windows
  const cabinGeo = new THREE.BoxGeometry(3.8, 1.85, 3.1);
  const cabin = new THREE.Mesh(cabinGeo, darkWood);
  cabin.position.set(-4.3, 2.6, 0);
  ship.add(cabin);
  const winGeo = new THREE.PlaneGeometry(0.75, 0.6);
  for (const wz of [-0.9, 0, 0.9]) {
    const win = new THREE.Mesh(winGeo, lanternMat);
    win.rotation.y = -Math.PI / 2;
    win.position.set(-6.23, 2.65, wz);
    ship.add(win);
  }
  disposables.push(cabinGeo, winGeo);

  // Main & fore masts + spars + billowing Verlet cloth sails
  for (const [mx, mh, sw, sh, phase] of [
    [0.2, 11.2, 5.4, 5.2, 0.0],
    [3.8, 8.6, 3.8, 3.8, 1.7],
  ]) {
    const mastGeo = new THREE.CylinderGeometry(0.11, 0.22, mh, 10);
    const mast = new THREE.Mesh(mastGeo, darkWood);
    mast.position.set(mx, 1.2 + mh * 0.5, 0);
    const yardGeo = new THREE.CylinderGeometry(0.07, 0.09, sw + 0.6, 8);
    yardGeo.rotateX(Math.PI / 2);
    const yard = new THREE.Mesh(yardGeo, darkWood);
    yard.position.set(mx, mh * 0.74 + 1.0, 0);
    yard.rotation.z = -0.22;

    const sGeo = buildClothFlagGeometry(sw, sh, 8, 6);
    sGeo.translate(-sw * 0.5, 0, 0);
    const sail = new THREE.Mesh(sGeo, sailMat);
    sail.position.set(mx + 0.15, mh * 0.52 + 0.4, 0);
    sail.rotation.y = Math.PI / 2;

    verletFlags.push({
      geo: sGeo,
      cols: 8,
      rows: 6,
      width: sw,
      height: sh,
      anchorPos: new THREE.Vector3(mx + 0.15, mh * 0.52 + 0.4, 0),
      phase,
      kind: 'sail',
    });

    // Mast pennant banner
    const penGeo = buildClothFlagGeometry(2.1, 0.48, 6, 2);
    const penMat = new THREE.MeshStandardMaterial({ color: '#c44536', roughness: 0.75, side: THREE.DoubleSide });
    const pen = new THREE.Mesh(penGeo, penMat);
    pen.position.set(mx, mh + 1.0, 0);
    verletFlags.push({
      geo: penGeo,
      cols: 6,
      rows: 2,
      width: 2.1,
      height: 0.48,
      anchorPos: new THREE.Vector3(mx, mh + 1.0, 0),
      phase: phase + 0.9,
      kind: 'banner',
    });

    ship.add(mast, yard, sail, pen);
    disposables.push(mastGeo, yardGeo, sGeo, penGeo, penMat);
  }

  // Swinging brass stern lantern + warm light
  const pivot = new THREE.Group();
  pivot.position.set(-6.5, 3.85, 0);
  const cordGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.8, 6);
  const lGeo = new THREE.OctahedronGeometry(0.26, 1);
  const cord = new THREE.Mesh(cordGeo, brassMat);
  cord.position.y = -0.4;
  const bulb = new THREE.Mesh(lGeo, lanternMat);
  bulb.position.y = -0.85;
  const sLight = new THREE.PointLight(lampHex, 18, 22, 1.7);
  sLight.position.y = -0.9;
  pivot.add(cord, bulb, sLight);
  ship.add(pivot);
  swingLanterns.push({ pivot, phase: 0.4, amp: 0.12 });
  flickerLights.push({ light: sLight, baseIntensity: 18, phase: 0.3 });
  disposables.push(cordGeo, lGeo);

  // Subtle spice crates on deck
  const crateGeo = new THREE.BoxGeometry(0.95, 0.65, 0.95);
  const crateMat = new THREE.MeshStandardMaterial({ color: '#7a542f', roughness: 0.86 });
  for (const [cx, cz] of [[1.6, 0.6], [1.9, -0.5], [-0.9, 0.7]]) {
    const cr = new THREE.Mesh(crateGeo, crateMat);
    cr.position.set(cx, 2.25, cz);
    ship.add(cr);
  }
  disposables.push(crateGeo, crateMat);

  // Subtle bow wake glow light
  const bowLight = new THREE.PointLight('#ffce82', 11, 16, 1.8);
  bowLight.position.set(6.8, 3.1, 0);
  const bowBulb = new THREE.Mesh(lGeo, lanternMat);
  bowBulb.position.copy(bowLight.position);
  bowBulb.scale.setScalar(0.75);
  ship.add(bowLight, bowBulb);
  flickerLights.push({ light: bowLight, baseIntensity: 11, phase: 2.1 });

  return ship;
}

function buildTraditionalBoatHero(
  woodTex: THREE.CanvasTexture,
  lampHex: string,
  swingLanterns: StoryWorldAnimHandle['swingLanterns'],
  flickerLights: StoryWorldAnimHandle['flickerLights'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const boat = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.78 });
  const thatchMat = new THREE.MeshStandardMaterial({ color: '#9c7848', roughness: 0.94, side: THREE.DoubleSide });
  const lampMat = new THREE.MeshStandardMaterial({
    color: '#ffe0a3',
    emissive: new THREE.Color(lampHex),
    emissiveIntensity: 2.0,
  });
  disposables.push(woodMat, thatchMat, lampMat);

  const hullShape = new THREE.Shape();
  hullShape.moveTo(-5.8, 0.9);
  hullShape.quadraticCurveTo(-4.6, -0.5, -2.5, -0.6);
  hullShape.lineTo(2.8, -0.6);
  hullShape.quadraticCurveTo(4.9, -0.4, 6.2, 1.45);
  hullShape.lineTo(5.4, 1.6);
  hullShape.lineTo(2.8, 0.85);
  hullShape.lineTo(-2.8, 0.85);
  hullShape.lineTo(-5.2, 1.4);
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 2.2,
    bevelEnabled: true,
    bevelThickness: 0.3,
    bevelSize: 0.2,
    bevelSegments: 2,
  });
  hullGeo.translate(0, 0, -1.1);
  const hull = new THREE.Mesh(hullGeo, woodMat);
  hull.position.y = 0.28;
  boat.add(hull);

  // Classic Kerala kettuvallam arched woven bamboo roof
  const canopyGeo = new THREE.CylinderGeometry(1.55, 1.55, 5.2, 14, 1, true, 0, Math.PI);
  canopyGeo.rotateZ(Math.PI / 2);
  canopyGeo.scale(1.0, 1.12, 1.0);
  const canopy = new THREE.Mesh(canopyGeo, thatchMat);
  canopy.position.set(-0.2, 1.15, 0);
  boat.add(canopy);

  // Warm interior glow
  const glowLight = new THREE.PointLight(lampHex, 16, 16, 1.6);
  glowLight.position.set(0, 1.8, 0);
  const lMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 1), lampMat);
  lMesh.position.set(3.0, 2.0, 0);
  const pivot = new THREE.Group();
  pivot.position.set(4.5, 2.25, 0);
  pivot.add(lMesh);
  lMesh.position.set(0, -0.55, 0);
  boat.add(glowLight, pivot);
  swingLanterns.push({ pivot, phase: 0.2, amp: 0.14 });
  flickerLights.push({ light: glowLight, baseIntensity: 16, phase: 1.0 });
  disposables.push(hullGeo, canopyGeo);
  return boat;
}

function buildRoyalPavilionHero(
  stoneTex: THREE.CanvasTexture,
  lampHex: string,
  verletFlags: StoryWorldAnimHandle['verletFlags'],
  flickerLights: StoryWorldAnimHandle['flickerLights'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const pav = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.45, metalness: 0.12 });
  const goldMat = new THREE.MeshStandardMaterial({ color: '#c89b42', roughness: 0.3, metalness: 0.88 });
  const silkMat = new THREE.MeshStandardMaterial({ color: '#9e2a2b', roughness: 0.72, side: THREE.DoubleSide });
  const flameMat = new THREE.MeshStandardMaterial({
    color: '#ffe8b0',
    emissive: new THREE.Color(lampHex),
    emissiveIntensity: 2.2,
  });
  disposables.push(stoneMat, goldMat, silkMat, flameMat);

  // Stepped marble plinth
  const p1Geo = new THREE.BoxGeometry(11.5, 0.7, 11.5);
  const p2Geo = new THREE.BoxGeometry(9.6, 0.6, 9.6);
  const p1 = new THREE.Mesh(p1Geo, stoneMat);
  p1.position.y = 0.35;
  const p2 = new THREE.Mesh(p2Geo, stoneMat);
  p2.position.y = 0.95;
  pav.add(p1, p2);

  // Fluted corner pillars + carved lotus capitals
  const colGeo = new THREE.CylinderGeometry(0.32, 0.38, 5.4, 14);
  const capGeo = new THREE.CylinderGeometry(0.54, 0.34, 0.45, 10);
  const lampBowlGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.08, 0),
      new THREE.Vector2(0.28, 0.1),
      new THREE.Vector2(0.09, 0.25),
      new THREE.Vector2(0.08, 1.15),
      new THREE.Vector2(0.32, 1.25),
      new THREE.Vector2(0.18, 1.4),
    ],
    14
  );
  const flameGeo = new THREE.ConeGeometry(0.12, 0.34, 8);
  for (const sx of [-3.8, 3.8]) {
    for (const sz of [-3.8, 3.8]) {
      const col = new THREE.Mesh(colGeo, stoneMat);
      col.position.set(sx, 3.9, sz);
      const cap = new THREE.Mesh(capGeo, goldMat);
      cap.position.set(sx, 6.7, sz);
      pav.add(col, cap);

      // Nilavilakku brass oil lamp at each corner
      const lx = sx * 1.18;
      const lz = sz * 1.18;
      const stand = new THREE.Mesh(lampBowlGeo, goldMat);
      stand.position.set(lx, 0.7, lz);
      const fl = new THREE.Mesh(flameGeo, flameMat);
      fl.position.set(lx, 2.25, lz);
      const light = new THREE.PointLight(lampHex, 15, 18, 1.6);
      light.position.set(lx, 2.4, lz);
      pav.add(stand, fl, light);
      flickerLights.push({ light, baseIntensity: 15, phase: sx + sz });
    }
  }

  // Sculpted LatheGeometry palace dome & golden finial
  const domeGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(4.7, 0.0),
      new THREE.Vector2(4.9, 0.45),
      new THREE.Vector2(4.0, 1.2),
      new THREE.Vector2(3.6, 2.4),
      new THREE.Vector2(2.6, 3.8),
      new THREE.Vector2(0.9, 4.9),
      new THREE.Vector2(0.18, 5.8),
      new THREE.Vector2(0.0, 6.3),
    ],
    24
  );
  const dome = new THREE.Mesh(domeGeo, stoneMat);
  dome.position.y = 6.9;
  const finialGeo = new THREE.SphereGeometry(0.42, 12, 12);
  const finial = new THREE.Mesh(finialGeo, goldMat);
  finial.position.y = 12.9;
  pav.add(dome, finial);

  // Inner warm sanctum glow
  const innerLight = new THREE.PointLight(lampHex, 24, 24, 1.5);
  innerLight.position.set(0, 3.4, 0);
  pav.add(innerLight);
  flickerLights.push({ light: innerLight, baseIntensity: 24, phase: 0.7 });

  // Fluttering Verlet silk banners hanging from front arch
  for (const [idx, bx] of [-2.4, 2.4].entries()) {
    const bGeo = buildClothFlagGeometry(0.85, 3.2, 4, 7);
    const bMesh = new THREE.Mesh(bGeo, silkMat);
    bMesh.position.set(bx - 0.42, 4.85, 3.85);
    pav.add(bMesh);
    verletFlags.push({
      geo: bGeo,
      cols: 4,
      rows: 7,
      width: 0.85,
      height: 3.2,
      anchorPos: new THREE.Vector3(bx - 0.42, 4.85, 3.85),
      phase: idx * 1.9,
      kind: 'banner',
    });
    disposables.push(bGeo);
  }

  disposables.push(p1Geo, p2Geo, colGeo, capGeo, lampBowlGeo, flameGeo, domeGeo, finialGeo);
  return pav;
}

function buildFuturisticMonolithHero(
  accentHex: string,
  spinnerRings: StoryWorldAnimHandle['spinnerRings'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const g = new THREE.Group();
  const metalMat = new THREE.MeshStandardMaterial({ color: '#1b2638', roughness: 0.22, metalness: 0.92 });
  const glowMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: new THREE.Color(accentHex),
    emissiveIntensity: 2.0,
    roughness: 0.2,
  });
  const baseGeo = new THREE.CylinderGeometry(4.2, 5.2, 0.85, 16);
  const coreGeo = new THREE.OctahedronGeometry(2.1, 1);
  coreGeo.scale(0.85, 2.35, 0.85);
  const base = new THREE.Mesh(baseGeo, metalMat);
  base.position.y = 0.42;
  const core = new THREE.Mesh(coreGeo, glowMat);
  core.position.y = 5.4;
  g.add(base, core);
  spinnerRings.push({ obj: core, axis: 'y', speed: 0.28 });

  for (const [idx, rad, tilt] of [
    [0, 3.4, 0.42],
    [1, 4.3, -0.58],
    [2, 5.1, 0.16],
  ]) {
    const rGeo = new THREE.TorusGeometry(rad, 0.1, 10, 48);
    const ring = new THREE.Mesh(rGeo, idx === 1 ? glowMat : metalMat);
    ring.position.y = 5.4;
    ring.rotation.x = tilt;
    ring.rotation.z = idx * 0.6;
    g.add(ring);
    spinnerRings.push({ obj: ring, axis: idx % 2 === 0 ? 'y' : 'x', speed: 0.35 + idx * 0.18 });
    disposables.push(rGeo);
  }
  const pLight = new THREE.PointLight(accentHex, 26, 26, 1.5);
  pLight.position.set(0, 5.5, 0);
  g.add(pLight);
  disposables.push(metalMat, glowMat, baseGeo, coreGeo);
  return g;
}

function buildSpiceStallHero(
  woodTex: THREE.CanvasTexture,
  lampHex: string,
  verletFlags: StoryWorldAnimHandle['verletFlags'],
  flickerLights: StoryWorldAnimHandle['flickerLights'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const g = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.8 });
  const awningMat = new THREE.MeshStandardMaterial({ color: '#b4432a', roughness: 0.82, side: THREE.DoubleSide });
  const bulbMat = new THREE.MeshStandardMaterial({
    color: '#ffe8b5',
    emissive: new THREE.Color(lampHex),
    emissiveIntensity: 2.0,
  });
  const counterGeo = new THREE.BoxGeometry(6.8, 1.25, 2.4);
  const counter = new THREE.Mesh(counterGeo, woodMat);
  counter.position.set(0, 0.62, 0);
  g.add(counter);

  const postGeo = new THREE.CylinderGeometry(0.11, 0.13, 3.8, 8);
  for (const px of [-3.2, 3.2]) {
    const p1 = new THREE.Mesh(postGeo, woodMat);
    p1.position.set(px, 1.9, -1.0);
    const p2 = new THREE.Mesh(postGeo, woodMat);
    p2.position.set(px, 1.9, 1.0);
    g.add(p1, p2);
  }

  // Mound sacks filled with turmeric gold, chili crimson, cardamom green & pepper dark
  const spiceColors = ['#e0a11b', '#b82a20', '#4f7a38', '#2a221c', '#d46a1c'];
  const moundGeo = new THREE.ConeGeometry(0.56, 0.52, 12);
  for (let i = 0; i < 5; i++) {
    const sm = new THREE.MeshStandardMaterial({ color: spiceColors[i], roughness: 0.96 });
    const m = new THREE.Mesh(moundGeo, sm);
    m.position.set(-2.3 + i * 1.15, 1.48, 0.15);
    g.add(m);
    disposables.push(sm);
  }

  // Verlet fluttering cloth awning
  const aGeo = buildClothFlagGeometry(7.2, 2.5, 10, 4);
  aGeo.rotateX(-Math.PI / 2 + 0.25);
  aGeo.translate(-3.6, 0, 0);
  const awning = new THREE.Mesh(aGeo, awningMat);
  awning.position.set(0, 3.65, -1.05);
  g.add(awning);
  verletFlags.push({
    geo: aGeo,
    cols: 10,
    rows: 4,
    width: 7.2,
    height: 2.5,
    anchorPos: new THREE.Vector3(0, 3.65, -1.05),
    phase: 0.5,
    kind: 'awning',
  });

  // Warm hanging Edison bulb string
  const bulbGeo = new THREE.SphereGeometry(0.11, 8, 8);
  for (let b = -2; b <= 2; b++) {
    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.position.set(b * 1.35, 3.05, 0.95);
    g.add(bulb);
  }
  const stallLight = new THREE.PointLight(lampHex, 19, 18, 1.5);
  stallLight.position.set(0, 2.9, 1.0);
  g.add(stallLight);
  flickerLights.push({ light: stallLight, baseIntensity: 19, phase: 1.2 });

  disposables.push(woodMat, awningMat, bulbMat, counterGeo, postGeo, moundGeo, aGeo, bulbGeo);
  return g;
}

function buildMountainCampHero(
  lampHex: string,
  verletFlags: StoryWorldAnimHandle['verletFlags'],
  flickerLights: StoryWorldAnimHandle['flickerLights'],
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const g = new THREE.Group();
  const tentMat = new THREE.MeshStandardMaterial({
    color: '#d97724',
    emissive: new THREE.Color('#ff8c24'),
    emissiveIntensity: 0.55,
    roughness: 0.78,
  });
  const tentGeo = new THREE.SphereGeometry(2.3, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
  tentGeo.scale(1.25, 0.85, 1.0);
  const tent = new THREE.Mesh(tentGeo, tentMat);
  g.add(tent);

  // Campfire glow + beacon pole
  const fireLight = new THREE.PointLight(lampHex, 20, 20, 1.5);
  fireLight.position.set(3.2, 0.85, 1.4);
  const flame = new THREE.Mesh(
    new THREE.ConeGeometry(0.45, 1.1, 8),
    new THREE.MeshStandardMaterial({
      color: '#ffe0a3',
      emissive: new THREE.Color('#ff9d2e'),
      emissiveIntensity: 2.3,
    })
  );
  flame.position.set(3.2, 0.5, 1.4);
  g.add(fireLight, flame);
  flickerLights.push({ light: fireLight, baseIntensity: 20, phase: 0.4 });

  // Verlet prayer flag line
  const poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 5.2, 8);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#4a3d34', roughness: 0.85 });
  const poleA = new THREE.Mesh(poleGeo, poleMat);
  poleA.position.set(-4.2, 2.6, -1.2);
  const poleB = new THREE.Mesh(poleGeo, poleMat);
  poleB.position.set(4.8, 2.2, -1.6);
  g.add(poleA, poleB);

  const pfGeo = buildClothFlagGeometry(8.8, 0.65, 14, 2);
  const pfMat = new THREE.MeshStandardMaterial({
    color: '#3b82f6',
    roughness: 0.82,
    side: THREE.DoubleSide,
  });
  const pf = new THREE.Mesh(pfGeo, pfMat);
  pf.position.set(-4.2, 4.6, -1.2);
  g.add(pf);
  verletFlags.push({
    geo: pfGeo,
    cols: 14,
    rows: 2,
    width: 8.8,
    height: 0.65,
    anchorPos: new THREE.Vector3(-4.2, 4.6, -1.2),
    phase: 0.2,
    kind: 'prayer-flag',
  });
  disposables.push(tentMat, tentGeo, poleGeo, poleMat, pfGeo, pfMat);
  return g;
}

export function buildStoryWorld(
  scene: THREE.Scene,
  spec: CinemaWebglSceneSpec,
  anisotropy: number
): StoryWorldAnimHandle {
  const env = spec.environment;
  const group = new THREE.Group();
  const heroPivot = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const beamMeshes: StoryWorldAnimHandle['beamMeshes'] = [];
  const flickerLights: StoryWorldAnimHandle['flickerLights'] = [];
  const verletFlags: StoryWorldAnimHandle['verletFlags'] = [];
  const swingLanterns: StoryWorldAnimHandle['swingLanterns'] = [];
  const spinnerRings: StoryWorldAnimHandle['spinnerRings'] = [];

  const woodTex = createWoodPlankTexture(anisotropy);
  const stoneTex = createStoneTileTexture(anisotropy);
  const sailTex = createWovenSailTexture(anisotropy);
  disposables.push(woodTex, stoneTex, sailTex);

  const rng = seededRng(spec.seed + 77);
  const lampHex = spec.lighting.lampColorHex || '#ffbe6b';

  // Build world-specific terrain & reflective plane (Pass 1, 2, 3, 5)
  const isWater = env === 'spice-coast-harbor' || env === 'deep-forest-sanctuary';
  const surfaceColor =
    env === 'spice-coast-harbor'
      ? '#09243b'
      : env === 'deep-forest-sanctuary'
        ? '#0a2926'
        : env === 'futuristic-skyline'
          ? '#0b1424'
          : env === 'desert-caravan-dunes'
            ? '#133146'
            : '#1c2028';
  const shallowColor =
    env === 'spice-coast-harbor'
      ? '#164d63'
      : env === 'futuristic-skyline'
        ? '#123354'
        : '#2b323d';

  const reflectiveMat = createReflectiveSurfaceMaterial(
    surfaceColor,
    shallowColor,
    env === 'spice-coast-harbor' ? 1.15 : 0.45,
    env === 'futuristic-skyline' ? 0.78 : env === 'royal-palace-courtyard' ? 0.62 : 0.72,
    isWater
  );
  reflectiveMat.uniforms.uFogColor.value.set(spec.lighting.fogHex);
  reflectiveMat.uniforms.uSunColor.value.set(spec.lighting.warmHighlightHex);
  const reflGeo = new THREE.PlaneGeometry(220, 220, isWater ? 48 : 2, isWater ? 48 : 2);
  reflGeo.rotateX(-Math.PI / 2);
  const reflMesh = new THREE.Mesh(reflGeo, reflectiveMat);
  reflMesh.position.y = 0;
  group.add(reflMesh);
  disposables.push(reflGeo, reflectiveMat);

  if (env === 'spice-coast-harbor') {
    // Golden wet curving shore beach + coastal rocks + wooden harbor jetty + lighthouse!
    const shoreGeo = new THREE.CylinderGeometry(42, 48, 2.2, 32, 1, false, 0, Math.PI * 1.1);
    const shoreMat = new THREE.MeshStandardMaterial({ color: '#5c462e', roughness: 0.9 });
    const shore = new THREE.Mesh(shoreGeo, shoreMat);
    shore.position.set(-22, -0.5, 24);
    shore.rotation.y = 0.65;
    group.add(shore);

    // Harbor wooden jetty extending into the calm glowing ocean
    const jettyMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.8 });
    const deckGeo = new THREE.BoxGeometry(3.8, 0.28, 24);
    const deck = new THREE.Mesh(deckGeo, jettyMat);
    deck.position.set(-10.5, 1.35, 10);
    deck.rotation.y = 0.28;
    group.add(deck);
    const pilingGeo = new THREE.CylinderGeometry(0.18, 0.22, 3.2, 8);
    for (let i = 0; i < 6; i++) {
      for (const side of [-1.5, 1.5]) {
        const pil = new THREE.Mesh(pilingGeo, jettyMat);
        pil.position.set(-10.5 + side + i * 0.9, 0.2, 2 + i * 3.6);
        group.add(pil);
      }
    }

    // Coastal lighthouse with rotating volumetric golden beam on distant rocky headland!
    const lhBaseGeo = new THREE.LatheGeometry(
      [
        new THREE.Vector2(3.6, 0),
        new THREE.Vector2(2.6, 1.8),
        new THREE.Vector2(2.1, 4.0),
        new THREE.Vector2(1.4, 14.5),
        new THREE.Vector2(1.85, 15.1),
        new THREE.Vector2(1.5, 16.8),
        new THREE.Vector2(0.0, 18.2),
      ],
      18
    );
    const lhMat = new THREE.MeshStandardMaterial({ color: '#d4c9b8', roughness: 0.78 });
    const lh = new THREE.Mesh(lhBaseGeo, lhMat);
    lh.position.set(22, 0.2, -32);
    group.add(lh);
    const lhGlowMat = new THREE.MeshStandardMaterial({
      color: '#fff0c4',
      emissive: new THREE.Color('#ffcf75'),
      emissiveIntensity: 2.2,
    });
    const lhBulb = new THREE.Mesh(new THREE.SphereGeometry(0.95, 12, 12), lhGlowMat);
    lhBulb.position.set(22, 15.8, -32);
    group.add(lhBulb);

    const beamGeo = new THREE.ConeGeometry(7.2, 52, 20, 1, true);
    beamGeo.translate(0, -26, 0);
    beamGeo.rotateZ(Math.PI / 2 - 0.14);
    const bMat = createSoftShaftMaterial('#ffd790', 0.11);
    const bMesh = new THREE.Mesh(beamGeo, bMat);
    bMesh.position.set(22, 15.8, -32);
    group.add(bMesh);
    beamMeshes.push({ mesh: bMesh, mat: bMat, baseRotY: 0.8, spinSpeed: 0.35 });

    // Instanced swaying coconut palms lining the Malabar coast
    const palms: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    for (let i = 0; i < 65; i++) {
      const ang = -0.3 + rng() * 2.1;
      const rad = 22 + rng() * 34;
      palms.push({
        x: -24 + Math.cos(ang) * rad,
        y: 0.25,
        z: 18 + Math.sin(ang) * rad - 8,
        s: 0.75 + rng() * 0.65,
        rot: rng() * Math.PI * 2,
      });
    }
    addPalmInstanced(scene, palms.length, palms, disposables);
    const bushPos = Array.from({ length: 90 }, () => ({
      x: -36 + rng() * 30,
      y: 0.3,
      z: 6 + rng() * 36,
      s: 0.8 + rng() * 1.1,
    }));
    addBushesAndGrass(scene, bushPos, '#1d442d', disposables);

    disposables.push(shoreGeo, shoreMat, jettyMat, deckGeo, pilingGeo, lhBaseGeo, lhMat, lhGlowMat, beamGeo, bMat);
  } else if (env === 'royal-palace-courtyard') {
    // Distant citadel ramparts & instanced royal cypress trees
    const wallMat = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.78 });
    const wallGeo = new THREE.BoxGeometry(92, 9.5, 3.2);
    const backWall = new THREE.Mesh(wallGeo, wallMat);
    backWall.position.set(0, 4.75, -28);
    group.add(backWall);

    const cypresses = Array.from({ length: 85 }, (_, i) => {
      const side = i % 2 === 0 ? -1 : 1;
      return {
        x: side * (16 + rng() * 28),
        y: 0,
        z: -32 + rng() * 58,
        s: 0.8 + rng() * 0.55,
        rot: rng() * Math.PI * 2,
      };
    });
    addPineOrCypressInstanced(scene, cypresses, true, 0.34, disposables);
    const shaftGeo = new THREE.ConeGeometry(5.8, 34, 16, 1, true);
    const shaftMat = createSoftShaftMaterial('#ffce82', 0.08);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    shaft.position.set(-4, 16, -2);
    shaft.rotation.z = -0.35;
    group.add(shaft);
    beamMeshes.push({ mesh: shaft, mat: shaftMat, baseRotY: 0, spinSpeed: 0.04 });
    disposables.push(wallMat, wallGeo, shaftGeo, shaftMat);
  } else if (env === 'futuristic-skyline') {
    // Instanced glowing glass towers flanking reflective plaza
    const tGeo = new THREE.BoxGeometry(6.5, 1, 6.5);
    const tMat = new THREE.MeshStandardMaterial({ color: '#0d1a2e', roughness: 0.25, metalness: 0.85 });
    const winMat = new THREE.MeshStandardMaterial({
      color: spec.lighting.lampColorHex,
      emissive: new THREE.Color(spec.lighting.lampColorHex),
      emissiveIntensity: 1.5,
    });
    const stripGeo = new THREE.BoxGeometry(0.18, 1, 0.18);
    for (let i = 0; i < 28; i++) {
      const ang = (i / 28) * Math.PI * 2;
      const rad = 26 + (i % 4) * 9;
      const h = 14 + rng() * 34;
      const tx = Math.cos(ang) * rad;
      const tz = Math.sin(ang) * rad - 8;
      const b = new THREE.Mesh(tGeo, tMat);
      b.scale.set(0.85 + rng() * 0.65, h, 0.85 + rng() * 0.65);
      b.position.set(tx, h * 0.5, tz);
      const st = new THREE.Mesh(stripGeo, winMat);
      st.scale.set(1, h * 0.92, 1);
      st.position.set(tx * 0.92, h * 0.48, tz * 0.92);
      group.add(b, st);
    }
    const beamGeo = new THREE.CylinderGeometry(0.4, 3.8, 36, 16, 1, true);
    const bMat = createSoftShaftMaterial(spec.lighting.lampColorHex, 0.08);
    const bMesh = new THREE.Mesh(beamGeo, bMat);
    bMesh.position.set(0, 18, 0);
    group.add(bMesh);
    beamMeshes.push({ mesh: bMesh, mat: bMat, baseRotY: 0, spinSpeed: 0.25 });
    disposables.push(tGeo, tMat, winMat, stripGeo, beamGeo, bMat);
  } else if (env === 'deep-forest-sanctuary') {
    const trees = Array.from({ length: 180 }, () => {
      const x = (rng() > 0.5 ? 1 : -1) * (8 + rng() * 44);
      const z = -42 + rng() * 82;
      return { x, y: 0, z, s: 0.85 + rng() * 0.95, rot: rng() * Math.PI * 2 };
    });
    addPineOrCypressInstanced(scene, trees, false, 0.36, disposables);
    const bushPos = Array.from({ length: 140 }, () => ({
      x: (rng() > 0.5 ? 1 : -1) * (6.5 + rng() * 28),
      y: 0,
      z: -32 + rng() * 64,
      s: 0.9 + rng() * 1.25,
    }));
    addBushesAndGrass(scene, bushPos, '#1d4029', disposables);
  } else if (env === 'desert-caravan-dunes') {
    const duneGeo = new THREE.SphereGeometry(28, 22, 12);
    duneGeo.scale(1.8, 0.35, 1.3);
    const duneMat = new THREE.MeshStandardMaterial({ color: '#9c6e42', roughness: 0.96 });
    for (const [dx, dz, s] of [
      [-28, -28, 1.2],
      [34, -36, 1.5],
      [0, -52, 2.0],
      [-42, 10, 1.1],
    ]) {
      const d = new THREE.Mesh(duneGeo, duneMat);
      d.position.set(dx, -2.5, dz);
      d.scale.setScalar(s);
      group.add(d);
    }
    const palms = Array.from({ length: 28 }, (_, i) => ({
      x: Math.cos(i * 0.45) * (14 + rng() * 14),
      y: 0,
      z: Math.sin(i * 0.45) * (14 + rng() * 14),
      s: 0.72 + rng() * 0.45,
      rot: rng() * Math.PI * 2,
    }));
    addPalmInstanced(scene, palms.length, palms, disposables);
    disposables.push(duneGeo, duneMat);
  } else if (env === 'mountain-summit-camp') {
    const peakGeo = new THREE.ConeGeometry(26, 36, 7);
    const peakMat = new THREE.MeshStandardMaterial({ color: '#243142', roughness: 0.9 });
    for (const [px, pz, s] of [
      [-32, -46, 1.4],
      [26, -52, 1.7],
      [0, -68, 2.2],
      [48, -22, 1.25],
    ]) {
      const p = new THREE.Mesh(peakGeo, peakMat);
      p.position.set(px, 14, pz);
      p.scale.setScalar(s);
      group.add(p);
    }
    const pines = Array.from({ length: 90 }, () => ({
      x: (rng() - 0.5) * 62,
      y: 0,
      z: -32 + rng() * 48,
      s: 0.65 + rng() * 0.55,
      rot: rng() * Math.PI * 2,
    })).filter((t) => Math.hypot(t.x, t.z) > 10);
    addPineOrCypressInstanced(scene, pines, false, 0.38, disposables);
    disposables.push(peakGeo, peakMat);
  } else if (env === 'spice-market-bazaar') {
    const archMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.82 });
    const archGeo = new THREE.BoxGeometry(1.1, 6.2, 12);
    const lanternMat = new THREE.MeshStandardMaterial({
      color: '#ffe2ad',
      emissive: new THREE.Color('#ffaa44'),
      emissiveIntensity: 2.0,
    });
    const lGeo = new THREE.OctahedronGeometry(0.28, 1);
    for (let z = -22; z <= 18; z += 10) {
      for (const side of [-9.5, 9.5]) {
        const sh = new THREE.Mesh(archGeo, archMat);
        sh.position.set(side, 3.1, z);
        const lan = new THREE.Mesh(lGeo, lanternMat);
        lan.position.set(side * 0.72, 4.3, z);
        group.add(sh, lan);
      }
    }
    disposables.push(archMat, archGeo, lanternMat, lGeo);
  }

  // Build content-matched sculpted hero subject
  const heroType = spec.heroVehicleOrSubject;
  let heroObj: THREE.Group;
  if (heroType === 'wooden-sailing-ship') {
    heroObj = buildSailingShipHero(woodTex, sailTex, lampHex, verletFlags, swingLanterns, flickerLights, disposables);
    heroObj.position.set(0, 0.1, 0);
  } else if (heroType === 'traditional-boat') {
    heroObj = buildTraditionalBoatHero(woodTex, lampHex, swingLanterns, flickerLights, disposables);
    heroObj.position.set(0, 0.08, 0);
  } else if (heroType === 'futuristic-monolith') {
    heroObj = buildFuturisticMonolithHero(lampHex, spinnerRings, disposables);
  } else if (heroType === 'spice-stall') {
    heroObj = buildSpiceStallHero(woodTex, lampHex, verletFlags, flickerLights, disposables);
  } else if (heroType === 'mountain-camp') {
    heroObj = buildMountainCampHero(lampHex, verletFlags, flickerLights, disposables);
  } else {
    heroObj = buildRoyalPavilionHero(stoneTex, lampHex, verletFlags, flickerLights, disposables);
  }
  heroPivot.add(heroObj);
  group.add(heroPivot);

  // Ambient fireflies / spice-gold mist motes / embers
  const pColor =
    env === 'futuristic-skyline' ? '#67e8f9' : env === 'deep-forest-sanctuary' ? '#d9f99d' : '#ffcf80';
  const { points: ambientPts, mat: particlesMat } = createAmbientParticles(
    260,
    46,
    14,
    46,
    pColor,
    env === 'spice-coast-harbor' ? 0.45 : 0.75,
    spec.seed + 99,
    disposables
  );
  group.add(ambientPts);

  scene.add(group);

  const updateCamera = (
    camera: THREE.PerspectiveCamera,
    progress: number,
    elapsedSec: number,
    aspect: number
  ) => {
    const portraitBoost = aspect < 0.85 ? 1.38 : aspect < 1.15 ? 1.15 : 1.0;
    const baseDist =
      env === 'spice-coast-harbor'
        ? 22
        : env === 'royal-palace-courtyard'
          ? 20
          : env === 'futuristic-skyline'
            ? 19
            : env === 'spice-market-bazaar'
              ? 13
              : 17;
    const dist = baseDist * portraitBoost;
    const targetY =
      heroType === 'wooden-sailing-ship'
        ? 4.6
        : heroType === 'royal-pavilion'
          ? 4.4
          : heroType === 'futuristic-monolith'
            ? 5.0
            : 2.2;

    camera.fov = aspect < 0.85 ? 60 : 48;
    camera.updateProjectionMatrix();

    const orbitAngle =
      spec.cameraPreset === 'aerial-pullback'
        ? -0.35 + progress * 0.55
        : spec.cameraPreset === 'side-dolly-forest'
          ? -1.25 + progress * 0.85
          : -0.55 + progress * 1.1 + Math.sin(elapsedSec * 0.25) * 0.08;
    const camY =
      spec.cameraPreset === 'aerial-pullback'
        ? 9.5 + progress * 4.5
        : spec.cameraPreset === 'low-wet-road-track'
          ? 2.8 + Math.sin(elapsedSec * 0.5) * 0.25
          : 5.2 + Math.sin(elapsedSec * 0.35) * 0.3;

    camera.position.set(
      Math.sin(orbitAngle) * dist,
      camY,
      Math.cos(orbitAngle) * dist
    );
    camera.lookAt(0, targetY, 0);
    camera.updateMatrixWorld();
  };

  const update = (elapsedSec: number, _progress: number) => {
    reflectiveMat.uniforms.uTime.value = elapsedSec;
    particlesMat.uniforms.uTime.value = elapsedSec;

    // Gentle wave rocking for coastal ships & boats
    if (heroType === 'wooden-sailing-ship' || heroType === 'traditional-boat') {
      heroPivot.position.y = Math.sin(elapsedSec * 1.05) * 0.18;
      heroPivot.rotation.z = Math.sin(elapsedSec * 0.72) * 0.032;
      heroPivot.rotation.x = Math.cos(elapsedSec * 0.88) * 0.018;
    }

    // Animate cloth sails, banners, awnings, prayer flags (wave Verlet deformation)
    const wind = 0.5 + (spec.physics?.verletWindStrength ?? 0.65) * 0.85;
    for (const f of verletFlags) {
      const posAttr = f.geo.attributes.position as THREE.BufferAttribute;
      for (let r = 0; r <= f.rows; r++) {
        for (let c = 0; c <= f.cols; c++) {
          const i = r * (f.cols + 1) + c;
          const u = c / f.cols;
          const v = r / f.rows;
          if (f.kind === 'sail') {
            const billow = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * (0.9 + Math.sin(elapsedSec * 1.9 + f.phase) * 0.22) * wind;
            posAttr.setZ(i, billow);
          } else if (f.kind === 'banner') {
            const wave = Math.sin(u * 5.2 - elapsedSec * 4.5 + f.phase) * 0.22 * u * wind;
            posAttr.setZ(i, wave);
          } else {
            const wave = Math.sin(u * 6.0 - elapsedSec * 3.8 + f.phase) * 0.14 * Math.sin(v * Math.PI) * wind;
            posAttr.setY(i, posAttr.getY(i) * 0 + (0.5 - v) * f.height * 0.25 + wave);
          }
        }
      }
      posAttr.needsUpdate = true;
      f.geo.computeVertexNormals();
    }

    for (const sw of swingLanterns) {
      sw.pivot.rotation.z = Math.sin(elapsedSec * 2.1 + sw.phase) * sw.amp;
      sw.pivot.rotation.x = Math.cos(elapsedSec * 1.5 + sw.phase) * (sw.amp * 0.6);
    }

    for (const fl of flickerLights) {
      fl.light.intensity = fl.baseIntensity * (0.88 + Math.sin(elapsedSec * 7.2 + fl.phase) * 0.12);
    }

    for (const bm of beamMeshes) {
      bm.mesh.rotation.y = bm.baseRotY + elapsedSec * bm.spinSpeed;
      bm.mat.uniforms.uTime.value = elapsedSec;
    }

    for (const sr of spinnerRings) {
      sr.obj.rotation[sr.axis] = elapsedSec * sr.speed;
    }
  };

  return {
    group,
    reflectiveMat,
    heroPivot,
    beamMeshes,
    flickerLights,
    verletFlags,
    swingLanterns,
    spinnerRings,
    particlesMat,
    updateCamera,
    update,
    disposables,
  };
}
