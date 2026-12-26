import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Character3DAppearance,
  CharacterCameraShot,
  CharacterStoryAction,
  Three3DParticleStyle,
  Three3DSceneSpec,
} from '../types/studio';
import {
  animateArticulated3DCharacter,
  ArticulatedCharacterRig,
  buildArticulated3DCharacter,
  disposeArticulatedCharacterRig,
} from './three3dCharacterRig';

// Reusable pre-allocated math objects (zero GC allocations inside per-frame rendering)
const _dummy = new THREE.Object3D();
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _colorTmp = new THREE.Color();

interface ParticleMeta {
  x: number;
  y: number;
  z: number;
  speedY: number;
  speedX: number;
  phase: number;
  scale: number;
}

interface ActiveWorldState {
  key: string;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  rootGroup: THREE.Group;
  animatedParts: Array<(t: number, progress: number) => void>;
  particles?: {
    mesh: THREE.InstancedMesh;
    meta: ParticleMeta[];
    style: Three3DParticleStyle;
  };
  flickerLights: Array<{ light: THREE.PointLight; baseIntensity: number; phase: number }>;
  disposables: Array<{ dispose: () => void }>;
}

interface ActiveDepthCgiState {
  srcKey: string;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  texture: THREE.Texture;
  uniforms: {
    uMap: { value: THREE.Texture };
    uTime: { value: number };
    uDepthStrength: { value: number };
  };
  particles: {
    mesh: THREE.InstancedMesh;
    meta: ParticleMeta[];
    style: Three3DParticleStyle;
  };
  disposables: Array<{ dispose: () => void }>;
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

function createProceduralSurfaceTexture(
  kind: 'stone' | 'windows' | 'water' | 'marble' | 'wood',
  baseHex: string,
  accentHex: string,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);

  if (kind === 'stone' || kind === 'marble') {
    for (let i = 0; i < 420; i++) {
      const x = (i * 73) % 256;
      const y = (i * 139) % 256;
      const r = 2 + (i % 9);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (kind === 'stone') {
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 2;
      for (let y = 0; y < 256; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(256, y);
        ctx.stroke();
        const offset = (y / 32) % 2 === 0 ? 0 : 32;
        for (let x = offset; x < 256; x += 64) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + 32);
          ctx.stroke();
        }
      }
    } else {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.moveTo(0, i * 20);
        ctx.bezierCurveTo(85, i * 20 + 18, 170, i * 20 - 16, 256, i * 20 + 6);
        ctx.stroke();
      }
    }
  } else if (kind === 'windows') {
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 16; row++) {
      for (let col = 0; col < 8; col++) {
        const lit = (row * 17 + col * 31) % 5 !== 0;
        ctx.fillStyle = lit
          ? (row + col) % 4 === 0
            ? accentHex
            : 'rgba(255, 236, 198, 0.85)'
          : 'rgba(30, 48, 72, 0.5)';
        ctx.fillRect(col * 32 + 5, row * 16 + 3, 22, 10);
      }
    }
  } else if (kind === 'wood') {
    for (let y = 0; y < 256; y += 4) {
      ctx.fillStyle = y % 8 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,225,185,0.06)';
      ctx.fillRect(0, y, 256, 2);
    }
  } else {
    // Water shimmer texture
    for (let i = 0; i < 90; i++) {
      const y = (i * 19) % 256;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.09)';
      ctx.fillRect((i * 47) % 256, y, 42, 3);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(kind === 'windows' ? 2 : 4, kind === 'windows' ? 4 : 4);
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function createSkyDome(topHex: string, horizonHex: string, sunHex: string): THREE.Mesh {
  const geo = new THREE.SphereGeometry(95, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color(topHex) },
      uHorizon: { value: new THREE.Color(horizonHex) },
      uSun: { value: new THREE.Color(sunHex) },
      uSunDir: { value: new THREE.Vector3(0.35, 0.22, -0.9).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uSun;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;
      void main() {
        float h = clamp(vWorldDir.y * 0.5 + 0.5, 0.0, 1.0);
        float curve = pow(clamp(vWorldDir.y + 0.12, 0.0, 1.0), 0.55);
        vec3 col = mix(uHorizon, uTop, curve);
        float sunDot = max(dot(normalize(vWorldDir), uSunDir), 0.0);
        col += uSun * pow(sunDot, 22.0) * 0.65;
        col += uSun * pow(sunDot, 4.0) * 0.18;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}

function createParticles(
  style: Three3DParticleStyle,
  accentHex: string,
  highlightHex: string,
  disposables: Array<{ dispose: () => void }>
): { mesh: THREE.InstancedMesh; meta: ParticleMeta[]; style: Three3DParticleStyle } {
  const count = style === 'stars' ? 180 : 90;
  const geo =
    style === 'data-nodes'
      ? new THREE.OctahedronGeometry(0.09, 0)
      : new THREE.SphereGeometry(style === 'stars' ? 0.08 : 0.055, 6, 6);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: style === 'dust-motes' ? 0.62 : 0.85,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;

  const meta: ParticleMeta[] = [];
  const cAccent = new THREE.Color(accentHex);
  const cHigh = new THREE.Color(highlightHex);

  for (let i = 0; i < count; i++) {
    const spread = style === 'stars' ? 62 : 24;
    const x = (((i * 37.3) % 100) / 100 - 0.5) * spread;
    const y =
      style === 'stars'
        ? 4 + (((i * 29.1) % 100) / 100) * 28
        : 0.4 + (((i * 43.7) % 100) / 100) * 9.5;
    const z = (((i * 59.9) % 100) / 100 - 0.5) * spread;

    meta.push({
      x,
      y,
      z,
      speedY:
        style === 'embers'
          ? 0.65 + (i % 5) * 0.22
          : style === 'rain-sparks'
            ? -(2.4 + (i % 4) * 0.7)
            : 0.14 + (i % 4) * 0.08,
      speedX: ((i % 7) - 3) * 0.09,
      phase: i * 0.73,
      scale: 0.55 + ((i * 19) % 10) * 0.12,
    });

    _colorTmp.copy(i % 2 === 0 ? cHigh : cAccent);
    mesh.setColorAt(i, _colorTmp);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  disposables.push(geo, mat);
  return { mesh, meta, style };
}

function updateParticles(
  particles: { mesh: THREE.InstancedMesh; meta: ParticleMeta[]; style: Three3DParticleStyle },
  elapsedSec: number
) {
  const { mesh, meta, style } = particles;
  for (let i = 0; i < meta.length; i++) {
    const p = meta[i];
    let y = p.y + elapsedSec * p.speedY;
    if (style === 'embers' || style === 'dust-motes' || style === 'fireflies' || style === 'data-nodes') {
      y = ((y - 0.3) % 10 + 10) % 10 + 0.3;
    } else if (style === 'rain-sparks') {
      y = ((y % 11) + 11) % 11;
    }
    const x = p.x + Math.sin(elapsedSec * 0.7 + p.phase) * 0.65 + p.speedX * elapsedSec * 0.25;
    const z = p.z + Math.cos(elapsedSec * 0.55 + p.phase) * 0.65;
    const pulse = 0.7 + 0.35 * Math.sin(elapsedSec * 2.2 + p.phase);

    _dummy.position.set(x, y, z);
    _dummy.scale.setScalar(p.scale * pulse);
    _dummy.rotation.set(elapsedSec * 0.4 + p.phase, elapsedSec * 0.6, 0);
    _dummy.updateMatrix();
    mesh.setMatrixAt(i, _dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

class Three3DCinemaRenderer {
  private renderer: THREE.WebGLRenderer | null = null;
  private envTexture: THREE.Texture | null = null;
  private isSoftwareGl = false;
  private currentWidth = 0;
  private currentHeight = 0;
  private activeWorld: ActiveWorldState | null = null;
  private activeDepthCgi: ActiveDepthCgiState | null = null;
  private activeCharStage: {
    key: string;
    world: ActiveWorldState;
    primaryRig: ArticulatedCharacterRig;
    secondaryRig?: ArticulatedCharacterRig;
  } | null = null;
  private failed = false;

  private ensureRenderer(width: number, height: number): THREE.WebGLRenderer | null {
    if (this.failed) return null;
    if (!this.renderer) {
      try {
        this.isSoftwareGl = detectSoftwareWebGL();
        const canvas = document.createElement('canvas');
        const renderer = new THREE.WebGLRenderer({
          canvas,
          antialias: !this.isSoftwareGl,
          alpha: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;
        renderer.setPixelRatio(1);
        renderer.shadowMap.enabled = !this.isSoftwareGl;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        const pmrem = new THREE.PMREMGenerator(renderer);
        const envScene = new RoomEnvironment();
        this.envTexture = pmrem.fromScene(envScene, 0.04).texture;
        envScene.dispose();
        pmrem.dispose();

        this.renderer = renderer;
      } catch {
        this.failed = true;
        return null;
      }
    }

    // Cap internal WebGL render size on software GL for fast deterministic 30fps MP4 capture
    const maxDim = this.isSoftwareGl ? 768 : 1280;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const rw = Math.max(256, Math.round((width * scale) / 2) * 2);
    const rh = Math.max(256, Math.round((height * scale) / 2) * 2);

    if (this.currentWidth !== rw || this.currentHeight !== rh) {
      this.renderer.setSize(rw, rh, false);
      this.currentWidth = rw;
      this.currentHeight = rh;
    }

    return this.renderer;
  }

  private disposeWorld(world: ActiveWorldState | null) {
    if (!world) return;
    for (const d of world.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    world.scene.clear();
  }

  private disposeDepthCgi(state: ActiveDepthCgiState | null) {
    if (!state) return;
    for (const d of state.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    state.scene.clear();
  }

  private buildWorld(
    key: string,
    spec: Three3DSceneSpec,
    aspect: number,
    maxAniso: number
  ): ActiveWorldState {
    const scene = new THREE.Scene();
    const disposables: Array<{ dispose: () => void }> = [];
    const animatedParts: Array<(t: number, progress: number) => void> = [];
    const flickerLights: Array<{ light: THREE.PointLight; baseIntensity: number; phase: number }> = [];

    if (this.envTexture) {
      scene.environment = this.envTexture;
    }

    // Horizon-matched atmospheric sky & exponential fog
    const moodSkyMap: Record<Three3DSceneSpec['lightingMood'], { top: string; horizon: string; fog: string; key: string; hemiSky: string; hemiGround: string }> = {
      'golden-hour': {
        top: '#182b4d',
        horizon: '#d98a4e',
        fog: '#4d3a36',
        key: '#ffd194',
        hemiSky: '#7ab2e8',
        hemiGround: '#4a3525',
      },
      'twilight-glow': {
        top: '#0c142c',
        horizon: '#5b3c6e',
        fog: '#1c1b33',
        key: '#ffb87c',
        hemiSky: '#6a82c9',
        hemiGround: '#241b30',
      },
      'night-neon': {
        top: '#050814',
        horizon: '#10243f',
        fog: '#0a1426',
        key: '#9fd7ff',
        hemiSky: '#3b6ea5',
        hemiGround: '#111827',
      },
      'sunlit-day': {
        top: '#2463a8',
        horizon: '#cfe3f5',
        fog: '#8cb3d9',
        key: '#fff4dc',
        hemiSky: '#a8d4ff',
        hemiGround: '#475b46',
      },
      'dramatic-ember': {
        top: '#14090d',
        horizon: '#7a2a1d',
        fog: '#291416',
        key: '#ff9654',
        hemiSky: '#8c4438',
        hemiGround: '#1f1210',
      },
    };
    const mood = moodSkyMap[spec.lightingMood] || moodSkyMap['golden-hour'];
    scene.background = new THREE.Color(mood.fog);
    scene.fog = new THREE.FogExp2(mood.fog, spec.archetype === 'space-cosmos' ? 0.008 : 0.022);

    const skyDome = createSkyDome(mood.top, mood.horizon, spec.keyLightHex || mood.key);
    scene.add(skyDome);
    disposables.push(skyDome.geometry, skyDome.material as THREE.Material);

    // Warm/cool 3-point cinema lighting rig
    const hemi = new THREE.HemisphereLight(mood.hemiSky, mood.hemiGround, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(spec.keyLightHex || mood.key, 2.35);
    keyLight.position.set(14, 18, 12);
    if (!this.isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 60;
      keyLight.shadow.camera.left = -18;
      keyLight.shadow.camera.right = 18;
      keyLight.shadow.camera.top = 18;
      keyLight.shadow.camera.bottom = -18;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(spec.rimLightHex || spec.accentHex || '#38bdf8', 1.25);
    rimLight.position.set(-14, 10, -14);
    scene.add(rimLight);

    const camera = new THREE.PerspectiveCamera(42, aspect, 0.2, 220);
    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    const track = <T extends { dispose: () => void }>(res: T): T => {
      disposables.push(res);
      return res;
    };

    const addWaterPlane = (y = -0.04, size = 140) => {
      const waterTex = track(createProceduralSurfaceTexture('water', '#0e2c3d', spec.accentHex, maxAniso));
      const geo = track(new THREE.PlaneGeometry(size, size, 40, 40));
      geo.rotateX(-Math.PI / 2);
      const baseY = new Float32Array(geo.attributes.position.count);
      const posAttr = geo.attributes.position;
      for (let i = 0; i < posAttr.count; i++) baseY[i] = posAttr.getY(i);

      const mat = track(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#123a4f'),
          map: waterTex,
          roughness: 0.14,
          metalness: 0.25,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          envMapIntensity: 1.35,
        })
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = y;
      mesh.receiveShadow = true;
      rootGroup.add(mesh);

      animatedParts.push((t) => {
        for (let i = 0; i < posAttr.count; i++) {
          const x = posAttr.getX(i);
          const z = posAttr.getZ(i);
          const wave =
            Math.sin(x * 0.38 + t * 1.6) * 0.09 + Math.cos(z * 0.44 + t * 1.25) * 0.07;
          posAttr.setY(i, baseY[i] + wave);
        }
        posAttr.needsUpdate = true;
        waterTex.offset.x = t * 0.02;
        waterTex.offset.y = t * 0.015;
      });
    };

    const addGroundPlane = (hex: string, texKind: 'stone' | 'marble' | 'wood' = 'stone', roughness = 0.72) => {
      const tex = track(createProceduralSurfaceTexture(texKind, hex, spec.accentHex, maxAniso));
      const geo = track(new THREE.PlaneGeometry(150, 150));
      geo.rotateX(-Math.PI / 2);
      const mat = track(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          map: tex,
          roughness,
          metalness: texKind === 'marble' ? 0.18 : 0.06,
        })
      );
      const ground = new THREE.Mesh(geo, mat);
      ground.position.y = 0;
      ground.receiveShadow = true;
      rootGroup.add(ground);
    };

    // Build archetype-specific multi-part 3D PBR world (3-12 part composite groups, grounded pivots)
    switch (spec.archetype) {
      case 'royal-palace': {
        addGroundPlane('#3b2f26', 'stone', 0.68);
        // Reflective central water courtyard pool slightly above stone floor
        const poolMat = track(
          new THREE.MeshPhysicalMaterial({
            color: '#102d3b',
            roughness: 0.08,
            metalness: 0.35,
            clearcoat: 1,
          })
        );
        const poolGeo = track(new THREE.BoxGeometry(5.6, 0.06, 12.5));
        const pool = new THREE.Mesh(poolGeo, poolMat);
        pool.position.set(0, 0.04, 3.8);
        rootGroup.add(pool);

        const stoneTex = track(createProceduralSurfaceTexture('stone', '#8f6b4b', '#d9a45b', maxAniso));
        const sandstoneMat = track(
          new THREE.MeshStandardMaterial({ color: '#b8895e', map: stoneTex, roughness: 0.78, metalness: 0.05 })
        );
        const bronzeGoldMat = track(
          new THREE.MeshPhysicalMaterial({
            color: '#d4a24c',
            roughness: 0.22,
            metalness: 0.92,
            clearcoat: 0.4,
          })
        );
        const flameMat = track(
          new THREE.MeshBasicMaterial({ color: '#ffcf6b' })
        );

        // Multi-tiered royal sanctuary pavilion (composite 10+ parts grounded at y=0)
        const pavilion = new THREE.Group();
        const step1 = new THREE.Mesh(track(new THREE.BoxGeometry(11.2, 0.55, 9.2)), sandstoneMat);
        step1.position.y = 0.275;
        step1.castShadow = true;
        step1.receiveShadow = true;
        const step2 = new THREE.Mesh(track(new THREE.BoxGeometry(9.4, 0.55, 7.6)), sandstoneMat);
        step2.position.y = 0.825;
        step2.castShadow = true;
        step2.receiveShadow = true;
        pavilion.add(step1, step2);

        // 8 Fluted columns with capitals and plinths
        const colGeo = track(new THREE.CylinderGeometry(0.28, 0.34, 4.1, 16));
        const capGeo = track(new THREE.BoxGeometry(0.92, 0.32, 0.92));
        const colPositions: [number, number][] = [
          [-3.7, -2.7], [-1.3, -2.7], [1.3, -2.7], [3.7, -2.7],
          [-3.7, 2.7], [-1.3, 2.7], [1.3, 2.7], [3.7, 2.7],
        ];
        for (const [cx, cz] of colPositions) {
          const col = new THREE.Mesh(colGeo, sandstoneMat);
          col.position.set(cx, 1.1 + 2.05, cz);
          col.castShadow = true;
          const cap = new THREE.Mesh(capGeo, bronzeGoldMat);
          cap.position.set(cx, 5.25, cz);
          pavilion.add(col, cap);
        }

        // Sculpted entablature + ornate LatheGeometry dome + spire finial
        const roofDeck = new THREE.Mesh(track(new THREE.BoxGeometry(9.8, 0.65, 8.0)), sandstoneMat);
        roofDeck.position.y = 5.65;
        roofDeck.castShadow = true;
        const cornice = new THREE.Mesh(track(new THREE.BoxGeometry(10.3, 0.22, 8.5)), bronzeGoldMat);
        cornice.position.y = 6.08;

        const domePts = [
          new THREE.Vector2(0.01, 3.6),
          new THREE.Vector2(0.22, 2.9),
          new THREE.Vector2(1.45, 2.15),
          new THREE.Vector2(2.65, 1.2),
          new THREE.Vector2(3.05, 0.3),
          new THREE.Vector2(2.9, 0),
        ];
        const dome = new THREE.Mesh(track(new THREE.LatheGeometry(domePts, 32)), bronzeGoldMat);
        dome.position.y = 6.18;
        dome.castShadow = true;

        // Inner warm sanctuary core glow
        const sanctum = new THREE.Mesh(
          track(new THREE.CylinderGeometry(1.5, 1.7, 3.4, 24)),
          track(new THREE.MeshStandardMaterial({ color: '#45281c', roughness: 0.65, metalness: 0.15 }))
        );
        sanctum.position.set(0, 2.8, 0);
        pavilion.add(roofDeck, cornice, dome, sanctum);
        pavilion.position.set(0, 0, -4.5);
        rootGroup.add(pavilion);

        // 6 Glowing Traditional Brass Oil Lamps flanking the reflecting pool
        const lampPts = [
          new THREE.Vector2(0.45, 0),
          new THREE.Vector2(0.14, 0.22),
          new THREE.Vector2(0.09, 1.25),
          new THREE.Vector2(0.32, 1.48),
          new THREE.Vector2(0.16, 1.62),
        ];
        const lampGeo = track(new THREE.LatheGeometry(lampPts, 18));
        const flameGeo = track(new THREE.ConeGeometry(0.12, 0.34, 10));
        for (let i = 0; i < 6; i++) {
          const side = i % 2 === 0 ? -3.4 : 3.4;
          const zPos = 1.2 + Math.floor(i / 2) * 3.1;
          const lamp = new THREE.Mesh(lampGeo, bronzeGoldMat);
          lamp.position.set(side, 0, zPos);
          lamp.castShadow = true;
          const flame = new THREE.Mesh(flameGeo, flameMat);
          flame.position.set(side, 1.76, zPos);
          rootGroup.add(lamp, flame);
          if (i < 2) {
            const pLight = new THREE.PointLight('#ff9d3b', 8.5, 15, 1.8);
            pLight.position.set(side, 2.1, zPos);
            rootGroup.add(pLight);
            flickerLights.push({ light: pLight, baseIntensity: 8.5, phase: i * 2.1 });
          }
          animatedParts.push((t) => {
            flame.scale.set(
              0.92 + Math.sin(t * 7 + i) * 0.12,
              0.95 + Math.cos(t * 9.5 + i * 1.7) * 0.18,
              0.92 + Math.sin(t * 7 + i) * 0.12
            );
          });
        }
        break;
      }

      case 'nature-water': {
        addWaterPlane(0, 160);
        // Sculpted coastal islands/hills framing the horizon
        const hillMat = track(
          new THREE.MeshStandardMaterial({ color: '#1f422b', roughness: 0.88, metalness: 0.02 })
        );
        const hillSpecs: [number, number, number, number][] = [
          [-16, -24, 14, 5.5],
          [18, -28, 16, 6.2],
          [-24, -8, 10, 3.2],
          [22, -10, 11, 3.8],
        ];
        for (const [hx, hz, hr, hh] of hillSpecs) {
          const hill = new THREE.Mesh(track(new THREE.ConeGeometry(hr, hh, 18)), hillMat);
          hill.position.set(hx, hh * 0.36 - 0.6, hz);
          hill.scale.set(1.4, 1, 1.1);
          rootGroup.add(hill);
        }

        // Composite wooden houseboat / vessel gliding gracefully on water
        const boat = new THREE.Group();
        const woodTex = track(createProceduralSurfaceTexture('wood', '#6b4226', '#b87d4b', maxAniso));
        const hullMat = track(new THREE.MeshStandardMaterial({ color: '#6b3f23', map: woodTex, roughness: 0.72, metalness: 0.08 }));
        const canopyMat = track(new THREE.MeshStandardMaterial({ color: '#c9a675', roughness: 0.86, metalness: 0.02 }));
        const brassMat = track(new THREE.MeshPhysicalMaterial({ color: '#e0b050', roughness: 0.2, metalness: 0.9 }));

        const hull = new THREE.Mesh(track(new THREE.BoxGeometry(2.1, 0.72, 6.2)), hullMat);
        hull.position.y = 0.25;
        hull.castShadow = true;
        const prow = new THREE.Mesh(track(new THREE.ConeGeometry(1.08, 2.2, 4)), hullMat);
        prow.rotation.x = Math.PI / 2;
        prow.rotation.y = Math.PI / 4;
        prow.position.set(0, 0.36, 4.1);
        const canopy = new THREE.Mesh(
          track(new THREE.CylinderGeometry(1.12, 1.12, 3.8, 16, 1, false, 0, Math.PI)),
          canopyMat
        );
        canopy.rotation.z = Math.PI / 2;
        canopy.rotation.y = Math.PI / 2;
        canopy.position.set(0, 0.65, -0.2);
        canopy.castShadow = true;
        const lanternPost = new THREE.Mesh(track(new THREE.CylinderGeometry(0.05, 0.06, 1.4, 8)), brassMat);
        lanternPost.position.set(0, 1.1, 2.5);
        const lanternOrb = new THREE.Mesh(
          track(new THREE.SphereGeometry(0.18, 12, 12)),
          track(new THREE.MeshBasicMaterial({ color: '#ffd98a' }))
        );
        lanternOrb.position.set(0, 1.82, 2.5);
        const boatLight = new THREE.PointLight('#ffbb66', 7, 14, 1.6);
        boatLight.position.set(0, 1.85, 2.5);
        flickerLights.push({ light: boatLight, baseIntensity: 7, phase: 0.7 });

        boat.add(hull, prow, canopy, lanternPost, lanternOrb, boatLight);
        rootGroup.add(boat);

        // Instanced coastal palm trees on the banks
        const trunkGeo = track(new THREE.CylinderGeometry(0.12, 0.22, 4.8, 8));
        const trunkMat = track(new THREE.MeshStandardMaterial({ color: '#5c432c', roughness: 0.9 }));
        const crownGeo = track(new THREE.DodecahedronGeometry(1.45, 1));
        const crownMat = track(new THREE.MeshStandardMaterial({ color: '#276335', roughness: 0.78 }));
        const treeCount = 26;
        const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
        const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
        for (let i = 0; i < treeCount; i++) {
          const side = i % 2 === 0 ? -1 : 1;
          const tx = side * (9.5 + (i % 5) * 3.1);
          const tz = -22 + i * 1.4;
          const sc = 0.85 + (i % 4) * 0.14;
          _dummy.position.set(tx, 2.1 * sc, tz);
          _dummy.rotation.set(0, i * 0.6, side * -0.14);
          _dummy.scale.setScalar(sc);
          _dummy.updateMatrix();
          trunks.setMatrixAt(i, _dummy.matrix);

          _dummy.position.set(tx + side * -0.35 * sc, 4.6 * sc, tz);
          _dummy.scale.set(sc * 1.2, sc * 0.65, sc * 1.2);
          _dummy.updateMatrix();
          crowns.setMatrixAt(i, _dummy.matrix);
        }
        trunks.instanceMatrix.needsUpdate = true;
        crowns.instanceMatrix.needsUpdate = true;
        rootGroup.add(trunks, crowns);

        animatedParts.push((t, progress) => {
          boat.position.z = -3.2 + progress * 5.2;
          boat.position.y = Math.sin(t * 1.6) * 0.11;
          boat.rotation.z = Math.sin(t * 1.2) * 0.04;
          boat.rotation.x = Math.cos(t * 1.4) * 0.025;
        });
        break;
      }

      case 'futuristic-city': {
        addGroundPlane('#121a28', 'marble', 0.22);
        const winTex = track(createProceduralSurfaceTexture('windows', '#0f1c30', spec.accentHex, maxAniso));
        const glassMat = track(
          new THREE.MeshPhysicalMaterial({
            color: '#9ec5e8',
            map: winTex,
            emissive: new THREE.Color(spec.accentHex),
            emissiveMap: winTex,
            emissiveIntensity: 0.45,
            roughness: 0.16,
            metalness: 0.72,
            clearcoat: 0.85,
          })
        );
        const titanMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#6b7b90', roughness: 0.28, metalness: 0.88 })
        );
        const neonMat = track(new THREE.MeshBasicMaterial({ color: spec.accentHex || '#38bdf8' }));

        // Composite architectural megastructures flanking an illuminated avenue
        const towerSpecs: Array<[number, number, number, number, number]> = [
          [-5.8, -4, 2.8, 12.5, 2.8],
          [5.8, -5, 3.0, 14.2, 3.0],
          [-9.5, -12, 3.5, 16.0, 3.5],
          [9.2, -13, 3.4, 15.2, 3.4],
          [-5.2, 5.5, 2.4, 9.2, 2.4],
          [5.5, 4.8, 2.6, 10.4, 2.6],
          [0, -18, 4.8, 21.0, 4.4],
        ];
        for (const [x, z, w, h, d] of towerSpecs) {
          const tower = new THREE.Group();
          const podium = new THREE.Mesh(track(new THREE.BoxGeometry(w * 1.2, 1.4, d * 1.2)), titanMat);
          podium.position.y = 0.7;
          const core = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, d)), glassMat);
          core.position.y = h / 2 + 1.4;
          core.castShadow = true;
          const crown = new THREE.Mesh(track(new THREE.BoxGeometry(w * 0.75, 0.5, d * 0.75)), titanMat);
          crown.position.y = h + 1.65;
          const beacon = new THREE.Mesh(track(new THREE.CylinderGeometry(0.06, 0.1, 2.6, 8)), neonMat);
          beacon.position.y = h + 3.1;
          tower.add(podium, core, crown, beacon);
          tower.position.set(x, 0, z);
          rootGroup.add(tower);
        }

        // Curved elevated skybridge + moving light-transit capsule
        const bridgeCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-12, 4.2, -2),
          new THREE.Vector3(-3, 4.8, -6),
          new THREE.Vector3(4, 4.6, -5),
          new THREE.Vector3(12, 4.2, -1),
        ]);
        const bridgeMesh = new THREE.Mesh(track(new THREE.TubeGeometry(bridgeCurve, 44, 0.28, 10, false)), titanMat);
        rootGroup.add(bridgeMesh);

        const pod = new THREE.Mesh(track(new THREE.CapsuleGeometry(0.28, 1.1, 8, 14)), neonMat);
        rootGroup.add(pod);
        const podLight = new THREE.PointLight(spec.accentHex || '#38bdf8', 9, 14, 1.8);
        rootGroup.add(podLight);

        animatedParts.push((t) => {
          const u = (t * 0.14) % 1;
          bridgeCurve.getPointAt(u, _vec3A);
          bridgeCurve.getPointAt((u + 0.02) % 1, _vec3B);
          pod.position.copy(_vec3A).add(new THREE.Vector3(0, 0.42, 0));
          pod.lookAt(_vec3B.x, _vec3B.y + 0.42, _vec3B.z);
          pod.rotateX(Math.PI / 2);
          podLight.position.copy(pod.position);
        });
        break;
      }

      case 'space-cosmos': {
        // Ringed planet + Fresnel atmosphere + composite orbital space station
        const planetGroup = new THREE.Group();
        const planetTex = track(createProceduralSurfaceTexture('marble', '#2d5c9e', spec.accentHex, maxAniso));
        const planet = new THREE.Mesh(
          track(new THREE.SphereGeometry(5.2, 40, 32)),
          track(new THREE.MeshStandardMaterial({ color: '#4c7fc4', map: planetTex, roughness: 0.65, metalness: 0.1 }))
        );
        const atmo = new THREE.Mesh(
          track(new THREE.SphereGeometry(5.55, 32, 24)),
          track(
            new THREE.MeshBasicMaterial({
              color: spec.rimLightHex || '#60a5fa',
              transparent: true,
              opacity: 0.16,
              side: THREE.BackSide,
            })
          )
        );
        const ring = new THREE.Mesh(
          track(new THREE.RingGeometry(6.8, 10.6, 64)),
          track(
            new THREE.MeshStandardMaterial({
              color: '#d8c29d',
              roughness: 0.55,
              metalness: 0.25,
              side: THREE.DoubleSide,
              transparent: true,
              opacity: 0.72,
            })
          )
        );
        ring.rotation.x = Math.PI * 0.42;
        ring.rotation.y = 0.25;
        planetGroup.add(planet, atmo, ring);
        planetGroup.position.set(-4.5, -1.5, -14);
        rootGroup.add(planetGroup);

        // Composite orbital station in foreground
        const station = new THREE.Group();
        const hullMat = track(new THREE.MeshPhysicalMaterial({ color: '#e2e8f0', roughness: 0.25, metalness: 0.82 }));
        const solarMat = track(
          new THREE.MeshPhysicalMaterial({
            color: '#1e3a8a',
            emissive: '#1d4ed8',
            emissiveIntensity: 0.35,
            roughness: 0.18,
            metalness: 0.85,
            clearcoat: 1,
          })
        );
        const spine = new THREE.Mesh(track(new THREE.CylinderGeometry(0.28, 0.28, 5.2, 16)), hullMat);
        spine.rotation.z = Math.PI / 2;
        const habRing = new THREE.Mesh(track(new THREE.TorusGeometry(1.75, 0.24, 14, 48)), hullMat);
        const wingL = new THREE.Mesh(track(new THREE.BoxGeometry(2.8, 0.06, 1.1)), solarMat);
        wingL.position.set(-1.9, 0, 1.3);
        const wingR = new THREE.Mesh(track(new THREE.BoxGeometry(2.8, 0.06, 1.1)), solarMat);
        wingR.position.set(1.9, 0, -1.3);
        const beacon = new THREE.Mesh(
          track(new THREE.SphereGeometry(0.18, 12, 12)),
          track(new THREE.MeshBasicMaterial({ color: spec.accentHex || '#38bdf8' }))
        );
        beacon.position.set(2.6, 0, 0);
        station.add(spine, habRing, wingL, wingR, beacon);
        station.position.set(2.4, 1.6, -1.5);
        rootGroup.add(station);

        animatedParts.push((t) => {
          planet.rotation.y = t * 0.08;
          habRing.rotation.z = t * 0.45;
          station.position.y = 1.6 + Math.sin(t * 0.85) * 0.28;
          station.rotation.y = -0.35 + Math.sin(t * 0.35) * 0.18;
        });
        break;
      }

      case 'cyber-network': {
        addGroundPlane('#0b101d', 'marble', 0.18);
        const coreGroup = new THREE.Group();
        const goldMat = track(new THREE.MeshPhysicalMaterial({ color: '#e5b869', roughness: 0.18, metalness: 0.94, clearcoat: 0.6 }));
        const darkMetal = track(new THREE.MeshPhysicalMaterial({ color: '#243247', roughness: 0.32, metalness: 0.86 }));
        const glowMat = track(
          new THREE.MeshStandardMaterial({
            color: spec.accentHex || '#38bdf8',
            emissive: spec.accentHex || '#38bdf8',
            emissiveIntensity: 1.6,
            roughness: 0.15,
            metalness: 0.2,
          })
        );

        const pedestal = new THREE.Mesh(track(new THREE.CylinderGeometry(2.6, 3.2, 0.55, 32)), darkMetal);
        pedestal.position.y = 0.275;
        const innerCore = new THREE.Mesh(track(new THREE.IcosahedronGeometry(1.15, 1)), glowMat);
        innerCore.position.y = 3.1;
        const ring1 = new THREE.Mesh(track(new THREE.TorusGeometry(2.1, 0.09, 14, 56)), goldMat);
        ring1.position.y = 3.1;
        const ring2 = new THREE.Mesh(track(new THREE.TorusGeometry(2.75, 0.07, 14, 56)), darkMetal);
        ring2.position.y = 3.1;
        const ring3 = new THREE.Mesh(track(new THREE.TorusGeometry(3.35, 0.05, 12, 64)), goldMat);
        ring3.position.y = 3.1;

        coreGroup.add(pedestal, innerCore, ring1, ring2, ring3);
        rootGroup.add(coreGroup);

        // Sweeping fiber-optic data arcs connecting surrounding monolithic nodes
        for (let i = 0; i < 6; i++) {
          const angle = (i / 6) * Math.PI * 2;
          const px = Math.cos(angle) * 7.2;
          const pz = Math.sin(angle) * 7.2;
          const pillar = new THREE.Mesh(track(new THREE.BoxGeometry(0.85, 3.2 + (i % 3) * 1.1, 0.85)), darkMetal);
          pillar.position.set(px, (3.2 + (i % 3) * 1.1) / 2, pz);
          pillar.castShadow = true;
          rootGroup.add(pillar);

          const arcCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(px, 2.8, pz),
            new THREE.Vector3(px * 0.5, 5.2, pz * 0.5),
            new THREE.Vector3(0, 3.1, 0),
          ]);
          const arc = new THREE.Mesh(track(new THREE.TubeGeometry(arcCurve, 28, 0.045, 8, false)), glowMat);
          rootGroup.add(arc);
        }

        const coreLight = new THREE.PointLight(spec.accentHex || '#38bdf8', 11, 18, 1.5);
        coreLight.position.set(0, 3.1, 0);
        rootGroup.add(coreLight);
        flickerLights.push({ light: coreLight, baseIntensity: 11, phase: 0 });

        animatedParts.push((t) => {
          innerCore.rotation.y = t * 0.65;
          innerCore.rotation.x = t * 0.32;
          ring1.rotation.set(t * 0.6, t * 0.4, 0.4);
          ring2.rotation.set(-t * 0.35, t * 0.55, 1.1);
          ring3.rotation.set(0.7, -t * 0.4, t * 0.3);
        });
        break;
      }

      case 'green-energy': {
        // Undulating emerald landscape + composite spinning wind turbines + solar arrays
        const terrainGeo = track(new THREE.PlaneGeometry(140, 140, 36, 36));
        terrainGeo.rotateX(-Math.PI / 2);
        const tp = terrainGeo.attributes.position;
        for (let i = 0; i < tp.count; i++) {
          const x = tp.getX(i);
          const z = tp.getZ(i);
          const h = Math.sin(x * 0.08) * 1.2 + Math.cos(z * 0.07) * 1.1 - 0.5;
          tp.setY(i, Math.max(-0.4, h * (Math.hypot(x, z) > 8 ? 1 : 0.15)));
        }
        terrainGeo.computeVertexNormals();
        const terrain = new THREE.Mesh(
          terrainGeo,
          track(new THREE.MeshStandardMaterial({ color: '#2b5936', roughness: 0.88, metalness: 0.02 }))
        );
        terrain.receiveShadow = true;
        rootGroup.add(terrain);

        const whiteMetal = track(new THREE.MeshPhysicalMaterial({ color: '#f1f5f9', roughness: 0.24, metalness: 0.35, clearcoat: 0.5 }));
        const solarGlass = track(
          new THREE.MeshPhysicalMaterial({ color: '#172d54', roughness: 0.12, metalness: 0.82, clearcoat: 1 })
        );
        const frameMat = track(new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.35, metalness: 0.85 }));

        const turbineCoords: [number, number, number][] = [
          [-5.5, -5.5, 1.05],
          [0.5, -8.5, 1.2],
          [6.5, -5.0, 0.98],
          [-10.5, -13, 1.15],
          [11.0, -14, 1.1],
        ];
        const rotors: THREE.Group[] = [];
        for (const [tx, tz, sc] of turbineCoords) {
          const tGroup = new THREE.Group();
          const mast = new THREE.Mesh(track(new THREE.CylinderGeometry(0.16, 0.34, 7.6, 14)), whiteMetal);
          mast.position.y = 3.8;
          mast.castShadow = true;
          const nacelle = new THREE.Mesh(track(new THREE.BoxGeometry(0.55, 0.55, 1.45)), whiteMetal);
          nacelle.position.set(0, 7.65, 0.15);

          const rotor = new THREE.Group();
          rotor.position.set(0, 7.65, 0.92);
          const hub = new THREE.Mesh(track(new THREE.ConeGeometry(0.26, 0.65, 12)), whiteMetal);
          hub.rotation.x = Math.PI / 2;
          rotor.add(hub);

          for (let b = 0; b < 3; b++) {
            const blade = new THREE.Mesh(track(new THREE.BoxGeometry(0.22, 3.1, 0.07)), whiteMetal);
            const pivot = new THREE.Group();
            pivot.rotation.z = (b / 3) * Math.PI * 2;
            blade.position.y = 1.6;
            pivot.add(blade);
            rotor.add(pivot);
          }

          tGroup.add(mast, nacelle, rotor);
          tGroup.position.set(tx, 0, tz);
          tGroup.scale.setScalar(sc);
          rootGroup.add(tGroup);
          rotors.push(rotor);
        }

        // Foreground solar array rows
        for (let r = 0; r < 2; r++) {
          for (let c = -2; c <= 2; c++) {
            const panel = new THREE.Group();
            const stand = new THREE.Mesh(track(new THREE.CylinderGeometry(0.06, 0.08, 0.85, 8)), frameMat);
            stand.position.y = 0.42;
            const plate = new THREE.Mesh(track(new THREE.BoxGeometry(1.85, 0.08, 1.15)), solarGlass);
            plate.position.y = 0.9;
            plate.rotation.x = 0.42;
            plate.castShadow = true;
            panel.add(stand, plate);
            panel.position.set(c * 2.35, 0, 2.2 + r * 2.1);
            rootGroup.add(panel);
          }
        }

        animatedParts.push((t) => {
          for (let i = 0; i < rotors.length; i++) {
            rotors[i].rotation.z = -t * (1.25 + i * 0.08);
          }
        });
        break;
      }

      case 'bio-science': {
        addGroundPlane('#0c1b24', 'marble', 0.28);
        const helixGroup = new THREE.Group();
        const strandAMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#22d3ee', emissive: '#0891b2', emissiveIntensity: 0.45, roughness: 0.16, metalness: 0.25, clearcoat: 1 })
        );
        const strandBMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#34d399', emissive: '#059669', emissiveIntensity: 0.45, roughness: 0.16, metalness: 0.25, clearcoat: 1 })
        );
        const rungMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#f8fafc', roughness: 0.2, metalness: 0.65 })
        );

        const ptsA: THREE.Vector3[] = [];
        const ptsB: THREE.Vector3[] = [];
        const steps = 42;
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const angle = u * Math.PI * 3.5;
          const y = 0.6 + u * 7.8;
          ptsA.push(new THREE.Vector3(Math.cos(angle) * 1.65, y, Math.sin(angle) * 1.65));
          ptsB.push(new THREE.Vector3(Math.cos(angle + Math.PI) * 1.65, y, Math.sin(angle + Math.PI) * 1.65));
          if (i % 2 === 1 && i < steps) {
            const rung = new THREE.Mesh(track(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 8)), rungMat);
            rung.position.set(0, y, 0);
            rung.rotation.z = Math.PI / 2;
            rung.rotation.y = -angle;
            helixGroup.add(rung);
          }
        }
        const tubeA = new THREE.Mesh(track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ptsA), 72, 0.16, 12, false)), strandAMat);
        const tubeB = new THREE.Mesh(track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ptsB), 72, 0.16, 12, false)), strandBMat);
        helixGroup.add(tubeA, tubeB);
        rootGroup.add(helixGroup);

        // Orbiting cellular glass spheres
        const cells: THREE.Mesh[] = [];
        const cellMat = track(
          new THREE.MeshPhysicalMaterial({
            color: spec.accentHex || '#38bdf8',
            roughness: 0.12,
            metalness: 0.1,
            clearcoat: 1,
            transparent: true,
            opacity: 0.72,
          })
        );
        for (let i = 0; i < 8; i++) {
          const cell = new THREE.Mesh(track(new THREE.SphereGeometry(0.45 + (i % 3) * 0.2, 20, 16)), cellMat);
          rootGroup.add(cell);
          cells.push(cell);
        }

        animatedParts.push((t) => {
          helixGroup.rotation.y = t * 0.55;
          for (let i = 0; i < cells.length; i++) {
            const a = t * 0.35 + (i / cells.length) * Math.PI * 2;
            const r = 4.2 + (i % 3) * 1.4;
            cells[i].position.set(Math.cos(a) * r, 1.8 + (i % 4) * 1.5 + Math.sin(t + i) * 0.35, Math.sin(a) * r);
          }
        });
        break;
      }

      case 'mountain-journey': {
        addWaterPlane(-0.08, 150);
        // Layered sculpted alpine peaks with snow caps
        const rockMat = track(new THREE.MeshStandardMaterial({ color: '#3f4959', roughness: 0.88, metalness: 0.05 }));
        const snowMat = track(new THREE.MeshStandardMaterial({ color: '#eef4fa', roughness: 0.62, metalness: 0.04 }));
        const peaks: Array<[number, number, number, number]> = [
          [0, -24, 12, 13.5],
          [-13, -19, 10, 10.5],
          [14, -20, 10.5, 11.2],
          [-22, -10, 8.5, 7.2],
          [21, -11, 9.0, 7.8],
        ];
        for (const [px, pz, pr, ph] of peaks) {
          const mountain = new THREE.Group();
          const body = new THREE.Mesh(track(new THREE.ConeGeometry(pr, ph, 7)), rockMat);
          body.position.y = ph * 0.45;
          const cap = new THREE.Mesh(track(new THREE.ConeGeometry(pr * 0.38, ph * 0.38, 7)), snowMat);
          cap.position.y = ph * 0.78;
          mountain.add(body, cap);
          mountain.position.set(px, -0.5, pz);
          mountain.rotation.y = px * 0.3;
          rootGroup.add(mountain);
        }

        // Instanced evergreen pine groves along foreground banks
        const pineGeo = track(new THREE.ConeGeometry(0.65, 2.5, 7));
        const pineMat = track(new THREE.MeshStandardMaterial({ color: '#1e4532', roughness: 0.85 }));
        const pines = new THREE.InstancedMesh(pineGeo, pineMat, 44);
        for (let i = 0; i < 44; i++) {
          const side = i % 2 === 0 ? -1 : 1;
          const x = side * (4.5 + (i % 7) * 2.2);
          const z = -12 + Math.floor(i / 2) * 1.1;
          const sc = 0.75 + (i % 5) * 0.16;
          _dummy.position.set(x, 1.1 * sc, z);
          _dummy.rotation.set(0, i * 0.9, 0);
          _dummy.scale.setScalar(sc);
          _dummy.updateMatrix();
          pines.setMatrixAt(i, _dummy.matrix);
        }
        pines.instanceMatrix.needsUpdate = true;
        rootGroup.add(pines);
        break;
      }

      case 'epic-battlefield-fire': {
        addGroundPlane('#1c1412', 'stone', 0.82);
        const basaltMat = track(new THREE.MeshStandardMaterial({ color: '#2b2422', roughness: 0.85, metalness: 0.15 }));
        const magmaMat = track(
          new THREE.MeshBasicMaterial({ color: '#ff6a1a' })
        );
        const bronzeMat = track(new THREE.MeshPhysicalMaterial({ color: '#c4863c', roughness: 0.28, metalness: 0.9 }));

        // Glowing lava fissure river across dark basalt ground
        const fissure = new THREE.Mesh(track(new THREE.PlaneGeometry(2.8, 42)), magmaMat);
        fissure.rotation.x = -Math.PI / 2;
        fissure.position.set(0, 0.03, -4);
        rootGroup.add(fissure);

        // Towering ancient monolithic obelisks & volcanic crags
        const monolithCoords: [number, number, number, number][] = [
          [-5.5, -6, 1.8, 9.5],
          [5.5, -7, 1.9, 10.2],
          [-9.5, -14, 2.8, 12.0],
          [9.2, -13, 2.6, 11.4],
          [-4.2, 2.5, 1.2, 5.2],
          [4.4, 2.0, 1.3, 5.8],
        ];
        for (const [mx, mz, mw, mh] of monolithCoords) {
          const obelisk = new THREE.Group();
          const shaft = new THREE.Mesh(track(new THREE.CylinderGeometry(mw * 0.55, mw, mh, 6)), basaltMat);
          shaft.position.y = mh / 2;
          shaft.castShadow = true;
          const collar = new THREE.Mesh(track(new THREE.TorusGeometry(mw * 0.82, 0.12, 8, 6)), bronzeMat);
          collar.rotation.x = Math.PI / 2;
          collar.position.y = mh * 0.45;
          obelisk.add(shaft, collar);
          obelisk.position.set(mx, 0, mz);
          rootGroup.add(obelisk);
        }

        const fireLight = new THREE.PointLight('#ff5e1a', 14, 24, 1.5);
        fireLight.position.set(0, 2.2, -3);
        rootGroup.add(fireLight);
        flickerLights.push({ light: fireLight, baseIntensity: 14, phase: 1.3 });
        break;
      }

      case 'cinematic-studio':
      default: {
        addGroundPlane('#161c26', 'marble', 0.24);
        const bronzeMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#d4a359', roughness: 0.2, metalness: 0.92, clearcoat: 0.6 })
        );
        const slateMat = track(
          new THREE.MeshPhysicalMaterial({ color: '#273244', roughness: 0.32, metalness: 0.72 })
        );
        const crystalMat = track(
          new THREE.MeshPhysicalMaterial({
            color: spec.accentHex || '#38bdf8',
            emissive: spec.accentHex || '#38bdf8',
            emissiveIntensity: 0.42,
            roughness: 0.1,
            metalness: 0.25,
            clearcoat: 1,
          })
        );

        // Tiered luxury architectural stage + floating kinetic sculpture
        const stage1 = new THREE.Mesh(track(new THREE.CylinderGeometry(4.4, 4.8, 0.45, 48)), slateMat);
        stage1.position.y = 0.225;
        stage1.receiveShadow = true;
        const stageTrim = new THREE.Mesh(track(new THREE.TorusGeometry(4.42, 0.06, 12, 64)), bronzeMat);
        stageTrim.rotation.x = Math.PI / 2;
        stageTrim.position.y = 0.45;
        const stage2 = new THREE.Mesh(track(new THREE.CylinderGeometry(2.5, 2.8, 0.45, 40)), slateMat);
        stage2.position.y = 0.675;

        const centerpiece = new THREE.Group();
        const crystal = new THREE.Mesh(track(new THREE.OctahedronGeometry(1.35, 0)), crystalMat);
        crystal.castShadow = true;
        const cageRingA = new THREE.Mesh(track(new THREE.TorusGeometry(2.2, 0.08, 16, 64)), bronzeMat);
        const cageRingB = new THREE.Mesh(track(new THREE.TorusGeometry(2.85, 0.055, 16, 64)), bronzeMat);
        centerpiece.add(crystal, cageRingA, cageRingB);
        centerpiece.position.y = 3.25;

        // Flanking studio architectural arches
        const archLeft = new THREE.Mesh(track(new THREE.TorusGeometry(6.8, 0.16, 12, 48, Math.PI)), slateMat);
        archLeft.position.set(0, 0, -4.5);
        const archBack = new THREE.Mesh(track(new THREE.TorusGeometry(8.6, 0.12, 12, 48, Math.PI)), bronzeMat);
        archBack.position.set(0, 0, -8.5);

        rootGroup.add(stage1, stageTrim, stage2, centerpiece, archLeft, archBack);

        const accentLight = new THREE.PointLight(spec.accentHex || '#38bdf8', 9, 18, 1.6);
        accentLight.position.set(0, 3.3, 1.2);
        rootGroup.add(accentLight);

        animatedParts.push((t) => {
          crystal.rotation.y = t * 0.52;
          crystal.position.y = Math.sin(t * 1.4) * 0.18;
          cageRingA.rotation.set(t * 0.38, t * 0.5, 0.3);
          cageRingB.rotation.set(-t * 0.25, -t * 0.4, 1.2);
        });
        break;
      }
    }

    const particles = createParticles(
      spec.particleStyle || 'dust-motes',
      spec.accentHex || '#38bdf8',
      spec.keyLightHex || '#fbbf24',
      disposables
    );
    scene.add(particles.mesh);

    return {
      key,
      scene,
      camera,
      rootGroup,
      animatedParts,
      particles,
      flickerLights,
      disposables,
    };
  }

  /**
   * Renders a photorealistic 3D CGI keyframe (FLUX.1-schnell) inside a live Three.js 3D WebGL stage
   * with luminance+radial depth parallax relief, smooth 3D perspective camera orbit/dolly, and volumetric 3D particles!
   */
  public render3DDepthCgiToCanvas(params: {
    targetCtx: CanvasRenderingContext2D;
    width: number;
    height: number;
    cgiImage: HTMLImageElement;
    spec?: Three3DSceneSpec;
    elapsedSec: number;
    durationSec: number;
  }): boolean {
    const { targetCtx, width, height, cgiImage, spec, elapsedSec, durationSec } = params;
    const renderer = this.ensureRenderer(width, height);
    if (!renderer || !cgiImage.complete || cgiImage.naturalWidth <= 0) return false;

    const srcKey = `${cgiImage.src}|${width}x${height}`;
    if (!this.activeDepthCgi || this.activeDepthCgi.srcKey !== srcKey) {
      this.disposeDepthCgi(this.activeDepthCgi);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#070b12');
      const disposables: Array<{ dispose: () => void }> = [];

      const texture = new THREE.Texture(cgiImage);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      texture.needsUpdate = true;
      disposables.push(texture);

      const aspect = width / height;
      const imgAspect = cgiImage.naturalWidth / cgiImage.naturalHeight;
      const planeH = 6.8;
      const planeW = Math.max(planeH * aspect, planeH * imgAspect) * 1.18;

      const geo = new THREE.PlaneGeometry(planeW, planeH * 1.18, 64, 40);
      const uniforms = {
        uMap: { value: texture },
        uTime: { value: 0 },
        uDepthStrength: { value: 0.72 },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: `
          uniform sampler2D uMap;
          uniform float uTime;
          uniform float uDepthStrength;
          varying vec2 vUv;
          varying float vDepth;
          void main() {
            vUv = uv;
            vec3 tex = texture2D(uMap, uv).rgb;
            float luma = dot(tex, vec3(0.299, 0.587, 0.114));
            float centerWeight = 1.0 - smoothstep(0.08, 0.82, distance(uv, vec2(0.5, 0.46)));
            float bottomWeight = smoothstep(0.55, 0.0, uv.y) * 0.42;
            float depth = (luma * 0.55 + centerWeight * 0.65 + bottomWeight) * uDepthStrength;
            vec3 displaced = position;
            displaced.z += depth + sin(uv.x * 4.0 + uTime * 0.8) * 0.03;
            vDepth = depth;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D uMap;
          uniform float uTime;
          varying vec2 vUv;
          varying float vDepth;
          void main() {
            vec4 col = texture2D(uMap, vUv);
            // Subtle cinematic volumetric light sheen across foreground relief
            float sheen = smoothstep(0.35, 0.9, vDepth) * (0.04 + 0.03 * sin(uTime * 1.1 + vUv.x * 3.0));
            col.rgb += vec3(1.0, 0.93, 0.82) * sheen;
            gl_FragColor = col;
          }
        `,
      });
      const mesh = new THREE.Mesh(geo, mat);
      scene.add(mesh);
      disposables.push(geo, mat);

      const particles = createParticles(
        spec?.particleStyle || 'dust-motes',
        spec?.accentHex || '#38bdf8',
        spec?.keyLightHex || '#fbbf24',
        disposables
      );
      particles.mesh.position.set(0, -3.5, 1.2);
      scene.add(particles.mesh);

      const camera = new THREE.PerspectiveCamera(44, aspect, 0.1, 100);
      this.activeDepthCgi = {
        srcKey,
        scene,
        camera,
        texture,
        uniforms,
        particles,
        disposables,
      };
    }

    const st = this.activeDepthCgi;
    const progress = Math.max(0, Math.min(1, elapsedSec / Math.max(2, durationSec)));
    const smoothP = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;

    st.uniforms.uTime.value = elapsedSec;
    updateParticles(st.particles, elapsedSec);

    // Smooth 3D perspective camera choreography (true parallax across the depth-displaced CGI relief)
    const rig = spec?.cameraRig || 'dolly-in';
    let camX = Math.sin(smoothP * Math.PI - Math.PI * 0.5) * 0.55;
    let camY = Math.sin(elapsedSec * 0.55) * 0.14;
    let camZ = 6.9 - smoothP * 0.95;

    if (rig === 'orbit-hero') {
      camX = Math.sin(smoothP * Math.PI * 0.85 - 0.4) * 0.95;
      camY = 0.28 - smoothP * 0.32;
      camZ = 6.6 - Math.sin(smoothP * Math.PI) * 0.55;
    } else if (rig === 'crane-reveal') {
      camX = (smoothP - 0.5) * 0.45;
      camY = -0.45 + smoothP * 0.88;
      camZ = 6.8 - smoothP * 0.65;
    } else if (rig === 'low-angle-pan') {
      camX = -0.72 + smoothP * 1.44;
      camY = -0.25 + smoothP * 0.25;
      camZ = 6.45;
    }

    st.camera.aspect = width / height;
    st.camera.position.set(camX, camY, camZ);
    st.camera.lookAt(0, 0.05, 0.35);
    st.camera.updateProjectionMatrix();

    renderer.render(st.scene, st.camera);
    targetCtx.drawImage(renderer.domElement, 0, 0, width, height);
    return true;
  }

  /**
   * Renders a full real-time Three.js PBR 3D Animated World directly to the 2D studio canvas.
   */
  public renderThree3DWorldToCanvas(params: {
    targetCtx: CanvasRenderingContext2D;
    width: number;
    height: number;
    sceneId: string;
    spec: Three3DSceneSpec;
    elapsedSec: number;
    durationSec: number;
  }): boolean {
    const { targetCtx, width, height, sceneId, spec, elapsedSec, durationSec } = params;
    const renderer = this.ensureRenderer(width, height);
    if (!renderer) return false;

    const worldKey = `${sceneId}|${spec.archetype}|${spec.lightingMood}|${spec.accentHex}|${spec.keyLightHex}`;
    if (!this.activeWorld || this.activeWorld.key !== worldKey) {
      this.disposeWorld(this.activeWorld);
      this.activeWorld = this.buildWorld(
        worldKey,
        spec,
        width / height,
        renderer.capabilities.getMaxAnisotropy()
      );
    }

    const world = this.activeWorld;
    const progress = Math.max(0, Math.min(1, elapsedSec / Math.max(2, durationSec)));
    const smoothP = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;

    for (const stepFn of world.animatedParts) {
      stepFn(elapsedSec, smoothP);
    }
    if (world.particles) {
      updateParticles(world.particles, elapsedSec);
    }
    for (const fl of world.flickerLights) {
      fl.light.intensity = fl.baseIntensity * (0.86 + 0.16 * Math.sin(elapsedSec * 7.5 + fl.phase));
    }

    // Cinematic 3D camera rig motion
    const cam = world.camera;
    cam.aspect = width / height;
    const rig = spec.cameraRig || 'dolly-in';
    const lookY = spec.archetype === 'futuristic-city' ? 5.2 : spec.archetype === 'bio-science' ? 4.2 : 2.6;

    if (rig === 'orbit-hero') {
      const angle = -0.58 + smoothP * 1.16;
      const radius = 12.2 - smoothP * 1.6;
      cam.position.set(Math.sin(angle) * radius, 3.8 + Math.sin(smoothP * Math.PI) * 1.2, Math.cos(angle) * radius);
    } else if (rig === 'crane-reveal') {
      cam.position.set(-2.2 + smoothP * 4.4, 1.8 + smoothP * 5.2, 13.5 - smoothP * 2.4);
    } else if (rig === 'flythrough') {
      cam.position.set(Math.sin(smoothP * Math.PI) * 2.6, 3.6 + Math.cos(smoothP * Math.PI) * 0.8, 14.5 - smoothP * 7.2);
    } else if (rig === 'low-angle-pan') {
      cam.position.set(-5.8 + smoothP * 11.6, 2.0 + smoothP * 0.9, 10.6);
    } else {
      // dolly-in
      cam.position.set(Math.sin(smoothP * Math.PI) * 1.8, 3.4 + smoothP * 0.7, 13.8 - smoothP * 4.8);
    }
    cam.lookAt(0, lookY, spec.archetype === 'royal-palace' ? -2.2 : -1.2);
    cam.updateProjectionMatrix();

    renderer.render(world.scene, cam);
    targetCtx.drawImage(renderer.domElement, 0, 0, width, height);
    return true;
  }

  private disposeCharStage() {
    if (!this.activeCharStage) return;
    disposeArticulatedCharacterRig(this.activeCharStage.primaryRig);
    disposeArticulatedCharacterRig(this.activeCharStage.secondaryRig);
    this.disposeWorld(this.activeCharStage.world);
    this.activeCharStage = null;
  }

  /**
   * Renders 1 or 2 articulated PBR 3D characters (with exact attached faces feather-blended onto
   * sculpted 3D heads) actively performing story actions inside a real-time 3D world!
   */
  public render3DCharacterWorldToCanvas(params: {
    targetCtx: CanvasRenderingContext2D;
    width: number;
    height: number;
    sceneId: string;
    spec: Three3DSceneSpec;
    primaryFaceImage: HTMLImageElement | null;
    primaryAppearance?: Character3DAppearance;
    secondaryFaceImage?: HTMLImageElement | null;
    secondaryAppearance?: Character3DAppearance;
    storyAction: CharacterStoryAction;
    cameraShot: CharacterCameraShot;
    elapsedSec: number;
    durationSec: number;
  }): boolean {
    const {
      targetCtx,
      width,
      height,
      sceneId,
      spec,
      primaryFaceImage,
      primaryAppearance,
      secondaryFaceImage,
      secondaryAppearance,
      storyAction,
      cameraShot,
      elapsedSec,
      durationSec,
    } = params;

    const renderer = this.ensureRenderer(width, height);
    if (!renderer) return false;

    const hasPrimaryReady = Boolean(
      primaryFaceImage && primaryFaceImage.complete && primaryFaceImage.naturalWidth > 0
    );
    const hasSecondary = Boolean(secondaryAppearance);
    const hasSecondaryReady = Boolean(
      secondaryFaceImage && secondaryFaceImage.complete && secondaryFaceImage.naturalWidth > 0
    );

    const stageKey = [
      sceneId,
      spec.archetype,
      spec.lightingMood,
      hasPrimaryReady ? primaryFaceImage!.src.slice(0, 64) : 'no-p',
      primaryAppearance?.skinToneHex || '',
      primaryAppearance?.outfitColorHex || '',
      hasSecondary ? (hasSecondaryReady ? secondaryFaceImage!.src.slice(0, 64) : 'no-s') : 'solo',
      secondaryAppearance?.outfitColorHex || '',
    ].join('|');

    if (!this.activeCharStage || this.activeCharStage.key !== stageKey) {
      this.disposeCharStage();
      const world = this.buildWorld(
        stageKey,
        spec,
        width / height,
        renderer.capabilities.getMaxAnisotropy()
      );
      // Push world architecture slightly behind center-stage so the 3D character owns the foreground cleanly
      world.rootGroup.position.set(0, 0, -4.4);

      const primaryRig = buildArticulated3DCharacter(
        hasPrimaryReady ? primaryFaceImage : null,
        primaryAppearance,
        renderer.capabilities.getMaxAnisotropy()
      );
      if (hasSecondary) {
        primaryRig.root.position.set(-0.68, 0, 0.35);
        primaryRig.root.rotation.y = 0.42;
      } else {
        primaryRig.root.position.set(0, 0, 0.4);
      }
      world.scene.add(primaryRig.root);

      // Dedicated front portrait key + crisp rim backlight so the 3D face always reads brightly and clearly
      const charKey = new THREE.DirectionalLight('#fff5e6', 1.45);
      charKey.position.set(1.8, 3.2, 4.6);
      world.scene.add(charKey);
      const charRim = new THREE.DirectionalLight(spec.rimLightHex || '#60a5fa', 0.95);
      charRim.position.set(-2.4, 2.5, -2.5);
      world.scene.add(charRim);

      let secondaryRig: ArticulatedCharacterRig | undefined;
      if (hasSecondary) {
        secondaryRig = buildArticulated3DCharacter(
          hasSecondaryReady ? secondaryFaceImage! : null,
          secondaryAppearance,
          renderer.capabilities.getMaxAnisotropy()
        );
        secondaryRig.root.position.set(0.68, 0, 0.2);
        secondaryRig.root.rotation.y = -0.46;
        world.scene.add(secondaryRig.root);
      }

      this.activeCharStage = {
        key: stageKey,
        world,
        primaryRig,
        secondaryRig,
      };
    }

    const stage = this.activeCharStage;
    const progress = Math.max(0, Math.min(1, elapsedSec / Math.max(2, durationSec)));
    const smoothP = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;

    // Advance background 3D world animations
    for (const stepFn of stage.world.animatedParts) {
      stepFn(elapsedSec, smoothP);
    }
    if (stage.world.particles) {
      updateParticles(stage.world.particles, elapsedSec);
    }
    for (const fl of stage.world.flickerLights) {
      fl.light.intensity = fl.baseIntensity * (0.86 + 0.16 * Math.sin(elapsedSec * 7.5 + fl.phase));
    }

    // Animate 3D character(s) according to the story action
    animateArticulated3DCharacter(stage.primaryRig, storyAction, elapsedSec, smoothP, 0);
    if (stage.secondaryRig) {
      const listenerAction: CharacterStoryAction =
        storyAction === 'dialogue-two-shot'
          ? 'present-explain'
          : storyAction === 'celebrate'
            ? 'celebrate'
            : 'thoughtful-nod';
      animateArticulated3DCharacter(stage.secondaryRig, listenerAction, elapsedSec, smoothP, 1.9);
    }

    // Position camera specifically for character storytelling (clear face + expressive body)
    const cam = stage.world.camera;
    cam.aspect = width / height;
    const activeZ = stage.primaryRig.bodyPivot.position.z + stage.primaryRig.root.position.z;
    const isPortrait = height > width;

    if (cameraShot === 'close-up-dialogue') {
      const dist = isPortrait ? 2.5 : 2.15;
      cam.position.set(
        Math.sin(smoothP * Math.PI - Math.PI * 0.5) * 0.35,
        1.78 + Math.sin(elapsedSec * 0.6) * 0.04,
        activeZ + dist
      );
      cam.lookAt(0, 1.72, activeZ);
    } else if (cameraShot === 'full-body-walk') {
      const dist = isPortrait ? 4.85 : 4.1;
      cam.position.set(
        Math.sin(smoothP * Math.PI * 0.7 - 0.35) * 0.9,
        1.48 + smoothP * 0.15,
        activeZ + dist
      );
      cam.lookAt(0, 1.12, activeZ);
    } else if (cameraShot === 'orbit-showcase') {
      const angle = -0.68 + smoothP * 1.36;
      const dist = isPortrait ? 4.4 : 3.65;
      cam.position.set(Math.sin(angle) * dist, 1.72 + Math.sin(smoothP * Math.PI) * 0.25, activeZ + Math.cos(angle) * dist);
      cam.lookAt(0, 1.35, activeZ);
    } else if (cameraShot === 'two-shot' || stage.secondaryRig) {
      const dist = isPortrait ? 5.2 : 3.85;
      cam.position.set(Math.sin(smoothP * Math.PI - Math.PI * 0.5) * 0.55, 1.66, 0.25 + dist);
      cam.lookAt(0, 1.36, 0.2);
    } else {
      // medium-hero default
      const dist = isPortrait ? 3.5 : 2.95;
      cam.position.set(
        Math.sin(smoothP * Math.PI - Math.PI * 0.5) * 0.48,
        1.64 + smoothP * 0.08,
        activeZ + dist
      );
      cam.lookAt(0, 1.48, activeZ);
    }

    cam.updateProjectionMatrix();
    renderer.render(stage.world.scene, cam);
    targetCtx.drawImage(renderer.domElement, 0, 0, width, height);
    return true;
  }
}

export const three3DCinemaRenderer = new Three3DCinemaRenderer();
