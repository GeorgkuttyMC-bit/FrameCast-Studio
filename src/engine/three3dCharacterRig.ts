import * as THREE from 'three';
import {
  Character3DAppearance,
  CharacterStoryAction,
} from '../types/studio';

export interface ArticulatedCharacterRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  pelvis: THREE.Group;
  torsoPivot: THREE.Group;
  neckPivot: THREE.Group;
  headPivot: THREE.Group;
  jawAccent?: THREE.Mesh;
  leftShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightShoulder: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  leftKnee: THREE.Group;
  rightHip: THREE.Group;
  rightKnee: THREE.Group;
  contactShadow: THREE.Mesh;
  disposables: Array<{ dispose: () => void }>;
}

const DEFAULT_APPEARANCE: Character3DAppearance = {
  skinToneHex: '#b9835b',
  hairColorHex: '#1f1916',
  hairStyleType: 'short-cropped',
  hasBeard: false,
  hasGlasses: false,
  outfitColorHex: '#1e3a5f',
  secondaryOutfitHex: '#1f2937',
  outfitStyle: 'jacket',
  bodyBuild: 'average',
  faceCrop: { cx: 0.5, cy: 0.4, size: 0.6 },
};

/**
 * Generates a high-resolution, feather-blended equirectangular/front-projected face CanvasTexture
 * that blends the user's EXACT attached face photo seamlessly into the sampled 3D skin tone
 * so there are zero harsh crop borders on the sculpted 3D head mesh.
 */
function createBlendedHeadTexture(
  faceImage: HTMLImageElement | null,
  appearance: Character3DAppearance,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base fill: exact sampled skin tone from the person's photo
  ctx.fillStyle = appearance.skinToneHex || '#b9835b';
  ctx.fillRect(0, 0, size, size);

  if (faceImage && faceImage.complete && faceImage.naturalWidth > 0) {
    const iw = faceImage.naturalWidth;
    const ih = faceImage.naturalHeight;
    const crop = appearance.faceCrop || { cx: 0.5, cy: 0.4, size: 0.6 };

    // Extract square crop centered tightly on the real face
    const minDim = Math.min(iw, ih);
    const cropSize = Math.max(minDim * 0.28, Math.min(minDim, minDim * Math.max(0.32, Math.min(0.95, crop.size))));
    const sx = Math.max(0, Math.min(iw - cropSize, iw * crop.cx - cropSize * 0.5));
    const sy = Math.max(0, Math.min(ih - cropSize, ih * crop.cy - cropSize * 0.52));

    // Render face onto an offscreen canvas with soft elliptical alpha mask
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = size;
    maskCanvas.height = size;
    const mctx = maskCanvas.getContext('2d')!;

    mctx.drawImage(faceImage, sx, sy, cropSize, cropSize, size * 0.08, size * 0.06, size * 0.84, size * 0.88);

    // Subtle facial-feature sharpening contrast so eyes & expression pop on 3D geometry
    mctx.globalCompositeOperation = 'destination-in';
    const grad = mctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      size * 0.22,
      size * 0.5,
      size * 0.5,
      size * 0.46
    );
    grad.addColorStop(0.0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.68, 'rgba(0,0,0,0.96)');
    grad.addColorStop(0.88, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1.0, 'rgba(0,0,0,0)');
    mctx.fillStyle = grad;
    mctx.fillRect(0, 0, size, size);

    ctx.drawImage(maskCanvas, 0, 0);

    // Subtle warm cheek/skin edge tint matching lighting seamlessly
    const edgeRim = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.34, size * 0.5, size * 0.5, size * 0.52);
    edgeRim.addColorStop(0, 'rgba(0,0,0,0)');
    edgeRim.addColorStop(1, appearance.skinToneHex || '#b9835b');
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = edgeRim;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
  } else {
    // Stylized clean fallback face if image failed to load
    ctx.fillStyle = '#2d241e';
    ctx.beginPath();
    ctx.ellipse(size * 0.36, size * 0.44, 18, 12, 0, 0, Math.PI * 2);
    ctx.ellipse(size * 0.64, size * 0.44, 18, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6e3f35';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(size * 0.5, size * 0.64, 38, 0.2, Math.PI - 0.2);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a soft radial contact shadow CanvasTexture grounded under the shoes.
 */
function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  return tex;
}

/**
 * Applies frontal planar-spherical UVs to a sculpted head mesh so the front face texture maps
 * with near-zero distortion directly onto the face (+Z facing camera).
 */
function createSculptedHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.24, 40, 32);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Sculpt realistic human oval cranium proportions (narrower jaw, slightly taller skull)
    const jawTaper = y < 0 ? 1 - Math.min(0.24, Math.abs(y) * 0.95) : 1 + Math.min(0.06, y * 0.18);
    x *= 0.88 * jawTaper;
    y *= 1.12;
    z *= 0.96;
    if (z > 0.08 && y < -0.05) {
      // Subtle forward chin projection
      z += (-y - 0.05) * 0.14;
    }
    pos.setXYZ(i, x, y, z);

    // Map front-facing hemisphere cleanly onto texture center (0.08..0.92), back wraps smoothly to edge skin tone
    if (z >= -0.02) {
      const u = 0.5 + x / (0.24 * 0.96 * 2.15);
      const v = 0.5 + y / (0.24 * 1.12 * 2.15);
      uv.setXY(i, Math.max(0.02, Math.min(0.98, u)), Math.max(0.02, Math.min(0.98, v)));
    } else {
      uv.setXY(i, 0.02, 0.02);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates subtle woven fabric normal/roughness variation on a procedural CanvasTexture.
 */
function createFabricTexture(baseHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.045)';
    ctx.fillRect(0, y, 128, 2);
  }
  for (let x = 0; x < 128; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.035)';
    ctx.fillRect(x, 0, 2, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

/**
 * Builds a complete, articulated 18+ part PBR 3D character rig matching the attached person's
 * exact face, skin tone, hair style, facial hair, glasses, build, and outfit.
 * Bottom-center origin sits flush at y = 0 (grounded on floor).
 */
export function buildArticulated3DCharacter(
  faceImage: HTMLImageElement | null,
  rawAppearance: Character3DAppearance | undefined,
  maxAnisotropy: number
): ArticulatedCharacterRig {
  const app: Character3DAppearance = { ...DEFAULT_APPEARANCE, ...(rawAppearance || {}) };
  const disposables: Array<{ dispose: () => void }> = [];

  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  const buildScaleX = app.bodyBuild === 'broad' ? 1.13 : app.bodyBuild === 'slim' ? 0.89 : 1.0;

  // Materials (varied roughness & metalness for authentic PBR read)
  const skinMat = track(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(app.skinToneHex || '#b9835b'),
      roughness: 0.62,
      metalness: 0.02,
    })
  );

  const headTex = track(createBlendedHeadTexture(faceImage, app, maxAnisotropy));
  const faceMat = track(
    new THREE.MeshStandardMaterial({
      map: headTex,
      roughness: 0.56,
      metalness: 0.03,
    })
  );

  const hairMat = track(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(app.hairColorHex || '#1f1916'),
      roughness: 0.72,
      metalness: 0.08,
    })
  );

  const outfitTex = track(createFabricTexture(app.outfitColorHex || '#1e3a5f', maxAnisotropy));
  const outfitMat = track(
    new THREE.MeshStandardMaterial({
      map: outfitTex,
      roughness: 0.86,
      metalness: 0.02,
    })
  );

  const pantsTex = track(createFabricTexture(app.secondaryOutfitHex || '#1f2937', maxAnisotropy));
  const pantsMat = track(
    new THREE.MeshStandardMaterial({
      map: pantsTex,
      roughness: 0.9,
      metalness: 0.02,
    })
  );

  const accentClothMat = track(
    new THREE.MeshStandardMaterial({
      color: app.outfitStyle === 'suit' ? '#f8fafc' : new THREE.Color(app.outfitColorHex || '#1e3a5f').offsetHSL(0, -0.05, 0.22),
      roughness: 0.78,
      metalness: 0.02,
    })
  );

  const shoeMat = track(
    new THREE.MeshStandardMaterial({
      color: '#1b1d22',
      roughness: 0.34,
      metalness: 0.12,
    })
  );

  const metalMat = track(
    new THREE.MeshStandardMaterial({
      color: '#d4af37',
      roughness: 0.22,
      metalness: 0.92,
    })
  );

  // Root & grounded shadow
  const root = new THREE.Group();
  const shadowTex = track(createContactShadowTexture());
  const shadowGeo = track(new THREE.PlaneGeometry(1.55, 1.55));
  const shadowMat = track(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.7,
    })
  );
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.02;
  root.add(contactShadow);

  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  // Pelvis pivot sits at hip height (y = 0.92)
  const pelvis = new THREE.Group();
  pelvis.position.y = 0.94;
  bodyPivot.add(pelvis);

  const hipGeo = track(new THREE.CylinderGeometry(0.19 * buildScaleX, 0.2 * buildScaleX, 0.22, 18));
  const hipMesh = new THREE.Mesh(hipGeo, pantsMat);
  hipMesh.scale.z = 0.72;
  hipMesh.castShadow = true;
  hipMesh.receiveShadow = true;
  pelvis.add(hipMesh);

  // Belt & brushed metal buckle
  const beltGeo = track(new THREE.CylinderGeometry(0.2 * buildScaleX, 0.2 * buildScaleX, 0.06, 18));
  const beltMat = track(new THREE.MeshStandardMaterial({ color: '#141518', roughness: 0.42, metalness: 0.18 }));
  const beltMesh = new THREE.Mesh(beltGeo, beltMat);
  beltMesh.scale.z = 0.74;
  beltMesh.position.y = 0.11;
  pelvis.add(beltMesh);

  const buckleGeo = track(new THREE.BoxGeometry(0.08, 0.05, 0.03));
  const buckleMesh = new THREE.Mesh(buckleGeo, metalMat);
  buckleMesh.position.set(0, 0.11, 0.155);
  pelvis.add(buckleMesh);

  // Torso pivot
  const torsoPivot = new THREE.Group();
  torsoPivot.position.y = 0.12;
  pelvis.add(torsoPivot);

  const torsoHeight = app.outfitStyle === 'traditional' ? 0.68 : 0.56;
  const chestGeo = track(
    new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.185 * buildScaleX, 0),
        new THREE.Vector2(0.215 * buildScaleX, torsoHeight * 0.45),
        new THREE.Vector2(0.245 * buildScaleX, torsoHeight * 0.85),
        new THREE.Vector2(0.175 * buildScaleX, torsoHeight),
        new THREE.Vector2(0.09, torsoHeight + 0.02),
      ],
      20
    )
  );
  const chestMesh = new THREE.Mesh(chestGeo, outfitMat);
  chestMesh.scale.z = 0.66;
  chestMesh.castShadow = true;
  chestMesh.receiveShadow = true;
  torsoPivot.add(chestMesh);

  // Shirt inner panel / lapels for suit & jacket outfits
  if (app.outfitStyle === 'suit' || app.outfitStyle === 'jacket') {
    const innerGeo = track(new THREE.BoxGeometry(0.12 * buildScaleX, 0.36, 0.06));
    const innerMesh = new THREE.Mesh(innerGeo, accentClothMat);
    innerMesh.position.set(0, torsoHeight - 0.19, 0.13);
    torsoPivot.add(innerMesh);

    const lapelGeo = track(new THREE.BoxGeometry(0.065, 0.34, 0.04));
    const leftLapel = new THREE.Mesh(lapelGeo, outfitMat);
    leftLapel.position.set(-0.085 * buildScaleX, torsoHeight - 0.18, 0.145);
    leftLapel.rotation.z = 0.18;
    const rightLapel = new THREE.Mesh(lapelGeo, outfitMat);
    rightLapel.position.set(0.085 * buildScaleX, torsoHeight - 0.18, 0.145);
    rightLapel.rotation.z = -0.18;
    torsoPivot.add(leftLapel, rightLapel);
  } else {
    // Collar ring accent for casual / traditional / sporty
    const collarGeo = track(new THREE.TorusGeometry(0.1, 0.022, 10, 20));
    const collarMesh = new THREE.Mesh(collarGeo, accentClothMat);
    collarMesh.rotation.x = Math.PI / 2;
    collarMesh.position.y = torsoHeight - 0.005;
    torsoPivot.add(collarMesh);
  }

  // Buttons accent
  const btnGeo = track(new THREE.SphereGeometry(0.014, 10, 8));
  for (let b = 0; b < 3; b++) {
    const btn = new THREE.Mesh(btnGeo, metalMat);
    btn.position.set(0, 0.14 + b * 0.1, 0.165);
    torsoPivot.add(btn);
  }

  // Neck pivot
  const neckPivot = new THREE.Group();
  neckPivot.position.y = torsoHeight + 0.01;
  torsoPivot.add(neckPivot);

  const neckGeo = track(new THREE.CylinderGeometry(0.072, 0.086, 0.14, 16));
  const neckMesh = new THREE.Mesh(neckGeo, skinMat);
  neckMesh.position.y = 0.06;
  neckMesh.castShadow = true;
  neckPivot.add(neckMesh);

  // Head pivot
  const headPivot = new THREE.Group();
  headPivot.position.y = 0.25;
  neckPivot.add(headPivot);

  const headGeo = track(createSculptedHeadGeometry());
  const headMesh = new THREE.Mesh(headGeo, faceMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headPivot.add(headMesh);

  // 3D Sculpted Ears
  const earGeo = track(new THREE.SphereGeometry(0.042, 12, 10));
  const leftEar = new THREE.Mesh(earGeo, skinMat);
  leftEar.scale.set(0.55, 1.18, 0.72);
  leftEar.position.set(-0.215, 0.0, -0.02);
  const rightEar = new THREE.Mesh(earGeo, skinMat);
  rightEar.scale.set(0.55, 1.18, 0.72);
  rightEar.position.set(0.215, 0.0, -0.02);
  headPivot.add(leftEar, rightEar);

  // 3D Hair cap matching real hairStyleType
  if (app.hairStyleType !== 'bald') {
    const backCapGeo = track(
      new THREE.SphereGeometry(0.246, 28, 22, 0, Math.PI * 2, 0, Math.PI * 0.56)
    );
    const backCap = new THREE.Mesh(backCapGeo, hairMat);
    backCap.scale.set(0.91, 1.13, 0.99);
    backCap.position.set(0, 0.025, -0.035);
    backCap.rotation.x = -0.35;
    backCap.castShadow = true;
    headPivot.add(backCap);

    // Subtle hairline volume on top
    const topGeo = track(new THREE.SphereGeometry(0.18, 20, 14));
    const topHair = new THREE.Mesh(topGeo, hairMat);
    topHair.scale.set(1.06, 0.44, 0.98);
    topHair.position.set(0, 0.21, -0.01);
    headPivot.add(topHair);

    if (app.hairStyleType === 'long') {
      const longBackGeo = track(new THREE.CylinderGeometry(0.2, 0.23, 0.44, 18));
      const longBack = new THREE.Mesh(longBackGeo, hairMat);
      longBack.scale.z = 0.65;
      longBack.position.set(0, -0.1, -0.14);
      headPivot.add(longBack);
    } else if (app.hairStyleType === 'wavy-medium') {
      const waveGeo = track(new THREE.CylinderGeometry(0.22, 0.21, 0.24, 16));
      const waveBack = new THREE.Mesh(waveGeo, hairMat);
      waveBack.scale.z = 0.7;
      waveBack.position.set(0, -0.02, -0.12);
      headPivot.add(waveBack);
    } else if (app.hairStyleType === 'bun-updo') {
      const bunGeo = track(new THREE.SphereGeometry(0.11, 16, 14));
      const bun = new THREE.Mesh(bunGeo, hairMat);
      bun.position.set(0, 0.14, -0.22);
      headPivot.add(bun);
    }
  }

  // Subtle articulated lower-jaw speaking bob mesh (tinted to beard or skin)
  let jawAccent: THREE.Mesh | undefined;
  if (app.hasBeard) {
    const beardMat = track(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(app.beardColorHex || app.hairColorHex || '#1f1916'),
        roughness: 0.9,
        metalness: 0.02,
        transparent: true,
        opacity: 0.35,
      })
    );
    const jawGeo = track(new THREE.SphereGeometry(0.145, 16, 12, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.5));
    jawAccent = new THREE.Mesh(jawGeo, beardMat);
    jawAccent.scale.set(0.92, 0.85, 0.95);
    jawAccent.position.set(0, -0.11, 0.065);
    headPivot.add(jawAccent);
  }

  // Optional 3D thin-frame glasses
  if (app.hasGlasses) {
    const frameMat = track(new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.25, metalness: 0.85 }));
    const ringGeo = track(new THREE.TorusGeometry(0.055, 0.008, 8, 20));
    const lLens = new THREE.Mesh(ringGeo, frameMat);
    lLens.position.set(-0.078, 0.032, 0.218);
    const rLens = new THREE.Mesh(ringGeo, frameMat);
    rLens.position.set(0.078, 0.032, 0.218);
    const bridgeGeo = track(new THREE.BoxGeometry(0.048, 0.008, 0.008));
    const bridge = new THREE.Mesh(bridgeGeo, frameMat);
    bridge.position.set(0, 0.035, 0.22);
    headPivot.add(lLens, rLens, bridge);
  }

  // Arms (left & right shoulder -> upper arm -> elbow -> forearm -> sculpted hand)
  const buildArm = (side: -1 | 1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * (0.285 * buildScaleX), torsoHeight - 0.065, 0);
    torsoPivot.add(shoulder);

    const capGeo = track(new THREE.SphereGeometry(0.075, 14, 12));
    const cap = new THREE.Mesh(capGeo, outfitMat);
    cap.castShadow = true;
    shoulder.add(cap);

    const upperGeo = track(new THREE.CylinderGeometry(0.066, 0.058, 0.3, 14));
    const upper = new THREE.Mesh(upperGeo, outfitMat);
    upper.position.y = -0.15;
    upper.castShadow = true;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.y = -0.3;
    shoulder.add(elbow);

    const elbowBall = new THREE.Mesh(track(new THREE.SphereGeometry(0.056, 12, 10)), outfitMat);
    elbow.add(elbowBall);

    const foreGeo = track(new THREE.CylinderGeometry(0.054, 0.044, 0.27, 14));
    const fore = new THREE.Mesh(foreGeo, app.outfitStyle === 'casual' ? skinMat : outfitMat);
    fore.position.y = -0.135;
    fore.castShadow = true;
    elbow.add(fore);

    // Sculpted wrist + palm + thumb
    const palmGeo = track(new THREE.BoxGeometry(0.068, 0.09, 0.034));
    const palm = new THREE.Mesh(palmGeo, skinMat);
    palm.position.y = -0.31;
    palm.castShadow = true;
    elbow.add(palm);

    const thumbGeo = track(new THREE.CapsuleGeometry(0.014, 0.036, 4, 8));
    const thumb = new THREE.Mesh(thumbGeo, skinMat);
    thumb.position.set(-side * 0.042, -0.295, 0.016);
    thumb.rotation.z = side * 0.48;
    elbow.add(thumb);

    return { shoulder, elbow };
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);

  // Legs (left & right hip -> thigh -> knee -> shin -> sculpted shoe resting at y = 0)
  const buildLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.11 * buildScaleX, -0.06, 0);
    pelvis.add(hip);

    const thighGeo = track(new THREE.CylinderGeometry(0.088, 0.072, 0.42, 14));
    const thigh = new THREE.Mesh(thighGeo, pantsMat);
    thigh.position.y = -0.21;
    thigh.castShadow = true;
    thigh.receiveShadow = true;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hip.add(knee);

    const kneeBall = new THREE.Mesh(track(new THREE.SphereGeometry(0.07, 12, 10)), pantsMat);
    knee.add(kneeBall);

    const shinGeo = track(new THREE.CylinderGeometry(0.068, 0.056, 0.38, 14));
    const shin = new THREE.Mesh(shinGeo, pantsMat);
    shin.position.y = -0.19;
    shin.castShadow = true;
    shin.receiveShadow = true;
    knee.add(shin);

    // Sculpted shoe (sole + rounded toe cap) sitting flush on y = 0
    const shoeGroup = new THREE.Group();
    shoeGroup.position.set(0, -0.41, 0.048);
    const shoeMain = new THREE.Mesh(track(new THREE.BoxGeometry(0.115, 0.085, 0.24)), shoeMat);
    shoeMain.castShadow = true;
    const shoeToe = new THREE.Mesh(track(new THREE.SphereGeometry(0.058, 12, 10)), shoeMat);
    shoeToe.scale.set(0.98, 0.72, 1.15);
    shoeToe.position.set(0, -0.004, 0.11);
    const soleMat = track(new THREE.MeshStandardMaterial({ color: '#0f1115', roughness: 0.75, metalness: 0.05 }));
    const sole = new THREE.Mesh(track(new THREE.BoxGeometry(0.122, 0.022, 0.255)), soleMat);
    sole.position.set(0, -0.042, 0.01);
    shoeGroup.add(shoeMain, shoeToe, sole);
    knee.add(shoeGroup);

    return { hip, knee };
  };

  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  return {
    root,
    bodyPivot,
    pelvis,
    torsoPivot,
    neckPivot,
    headPivot,
    jawAccent,
    leftShoulder: leftArm.shoulder,
    leftElbow: leftArm.elbow,
    rightShoulder: rightArm.shoulder,
    rightElbow: rightArm.elbow,
    leftHip: leftLeg.hip,
    leftKnee: leftLeg.knee,
    rightHip: rightLeg.hip,
    rightKnee: rightLeg.knee,
    contactShadow,
    disposables,
  };
}

/**
 * Deterministic procedural story animation evaluator (frame-perfect for both live playback AND MP4 export).
 */
export function animateArticulated3DCharacter(
  rig: ArticulatedCharacterRig,
  action: CharacterStoryAction,
  elapsedSec: number,
  progress: number,
  roleOffset = 0
): void {
  const t = elapsedSec + roleOffset;
  const breath = Math.sin(t * 2.1) * 0.018;
  const talkPulse = Math.max(0, Math.sin(t * 8.4) * 0.5 + Math.sin(t * 13.7) * 0.3);

  // Reset base pose smoothly before layering action kinematics
  rig.bodyPivot.position.set(0, 0, 0);
  rig.bodyPivot.rotation.set(0, 0, 0);
  rig.pelvis.position.set(0, 0.94, 0);
  rig.pelvis.rotation.set(0, 0, 0);
  rig.torsoPivot.rotation.set(0, 0, 0);
  rig.neckPivot.rotation.set(0, 0, 0);
  rig.headPivot.rotation.set(0, 0, 0);
  rig.leftShoulder.rotation.set(0, 0, 0.14);
  rig.leftElbow.rotation.set(-0.22, 0, 0);
  rig.rightShoulder.rotation.set(0, 0, -0.14);
  rig.rightElbow.rotation.set(-0.22, 0, 0);
  rig.leftHip.rotation.set(0, 0, 0);
  rig.leftKnee.rotation.set(0, 0, 0);
  rig.rightHip.rotation.set(0, 0, 0);
  rig.rightKnee.rotation.set(0, 0, 0);

  // Natural speaking jaw micro-bob
  if (rig.jawAccent) {
    rig.jawAccent.position.y = -0.11 - talkPulse * 0.012;
  }

  switch (action) {
    case 'walk-and-talk':
    case 'hero-stride': {
      const speed = action === 'hero-stride' ? 3.2 : 4.2;
      const stride = Math.sin(t * speed);
      const strideCos = Math.cos(t * speed);
      const zTravel = action === 'hero-stride' ? -2.2 + progress * 3.1 : -1.4 + progress * 2.6;
      rig.bodyPivot.position.z = zTravel;
      rig.pelvis.position.y = 0.94 + Math.abs(stride) * 0.055;
      rig.pelvis.rotation.y = stride * 0.08;
      rig.torsoPivot.rotation.y = -stride * 0.11;
      rig.torsoPivot.rotation.x = 0.045 + breath;

      rig.leftHip.rotation.x = stride * 0.44;
      rig.leftKnee.rotation.x = Math.max(0, -strideCos) * 0.56;
      rig.rightHip.rotation.x = -stride * 0.44;
      rig.rightKnee.rotation.x = Math.max(0, strideCos) * 0.56;

      if (action === 'walk-and-talk') {
        rig.leftShoulder.rotation.x = -stride * 0.34;
        rig.leftElbow.rotation.x = -0.35;
        // Expressive speaking right hand gesture while walking
        rig.rightShoulder.rotation.x = -0.68 + Math.sin(t * 2.9) * 0.16;
        rig.rightShoulder.rotation.z = -0.22 - Math.sin(t * 2.4) * 0.08;
        rig.rightElbow.rotation.x = -0.95 + Math.cos(t * 3.8) * 0.18;
      } else {
        rig.leftShoulder.rotation.x = -stride * 0.38;
        rig.rightShoulder.rotation.x = stride * 0.38;
        rig.leftElbow.rotation.x = -0.28;
        rig.rightElbow.rotation.x = -0.28;
      }
      rig.headPivot.rotation.y = Math.sin(t * 1.1) * 0.12;
      rig.headPivot.rotation.x = -0.02 + Math.sin(t * 3.2) * 0.035;
      rig.contactShadow.position.z = zTravel;
      break;
    }

    case 'wave-greet': {
      rig.pelvis.position.y = 0.94 + breath * 0.5;
      rig.pelvis.rotation.z = Math.sin(t * 1.4) * 0.03;
      rig.torsoPivot.rotation.y = Math.sin(t * 1.1) * 0.08;
      // Right arm raised high waving warmly
      rig.rightShoulder.rotation.set(-0.22, 0.2, -2.15 + Math.sin(t * 5.2) * 0.16);
      rig.rightElbow.rotation.set(-0.35, 0, -0.58 + Math.sin(t * 6.5) * 0.38);
      rig.leftShoulder.rotation.set(-0.18, 0, 0.24);
      rig.leftElbow.rotation.set(-0.45, 0, 0);
      rig.headPivot.rotation.set(-0.04 + Math.sin(t * 2.2) * 0.03, Math.sin(t * 1.3) * 0.1, 0.06);
      break;
    }

    case 'point-reveal': {
      const pointArc = Math.sin(Math.min(1, progress * 1.4) * Math.PI * 0.5);
      rig.pelvis.position.y = 0.94 + breath * 0.4;
      rig.torsoPivot.rotation.y = -0.28 * pointArc;
      rig.rightShoulder.rotation.set(-1.38 * pointArc, -0.35 * pointArc, -0.45 * pointArc);
      rig.rightElbow.rotation.set(-0.18, 0, 0);
      rig.leftShoulder.rotation.set(-0.42, 0, 0.24);
      rig.leftElbow.rotation.set(-0.85, 0, 0);
      // Glance toward what they point at, then back to viewer
      rig.headPivot.rotation.y = Math.sin(progress * Math.PI * 2) * 0.28;
      rig.headPivot.rotation.x = -0.05 + Math.sin(t * 2.1) * 0.03;
      break;
    }

    case 'thoughtful-nod': {
      rig.pelvis.position.y = 0.94 + breath * 0.35;
      rig.torsoPivot.rotation.x = 0.05 + breath * 0.6;
      // Right hand thoughtfully raised near chin
      rig.rightShoulder.rotation.set(-1.05, 0.25, -0.26);
      rig.rightElbow.rotation.set(-1.55, 0, 0.28);
      rig.leftShoulder.rotation.set(-0.32, 0.15, 0.22);
      rig.leftElbow.rotation.set(-1.12, 0, -0.18);
      rig.headPivot.rotation.set(0.05 + Math.sin(t * 2.6) * 0.09, Math.sin(t * 0.9) * 0.18, 0.04);
      break;
    }

    case 'celebrate': {
      const bounce = Math.abs(Math.sin(t * 5.2));
      rig.pelvis.position.y = 0.94 + bounce * 0.1;
      rig.torsoPivot.rotation.x = -0.06;
      rig.torsoPivot.rotation.y = Math.sin(t * 2.6) * 0.16;
      rig.leftShoulder.rotation.set(-0.25, 0, 2.35 + Math.sin(t * 5.2) * 0.18);
      rig.leftElbow.rotation.set(-0.35, 0, 0.22);
      rig.rightShoulder.rotation.set(-0.25, 0, -2.35 - Math.sin(t * 5.2) * 0.18);
      rig.rightElbow.rotation.set(-0.35, 0, -0.22);
      rig.leftHip.rotation.x = -bounce * 0.12;
      rig.leftKnee.rotation.x = bounce * 0.22;
      rig.rightHip.rotation.x = -bounce * 0.12;
      rig.rightKnee.rotation.x = bounce * 0.22;
      rig.headPivot.rotation.set(-0.12, Math.sin(t * 2.6) * 0.14, 0);
      break;
    }

    case 'dialogue-two-shot':
    case 'present-explain':
    default: {
      const gestureL = Math.sin(t * 2.6);
      const gestureR = Math.cos(t * 2.2);
      rig.pelvis.position.y = 0.94 + breath * 0.5;
      rig.torsoPivot.rotation.y = Math.sin(t * 1.1) * 0.1;
      rig.torsoPivot.rotation.x = 0.025 + breath;

      rig.rightShoulder.rotation.set(-0.55 - Math.max(0, gestureR) * 0.42, -0.15, -0.26 - gestureR * 0.1);
      rig.rightElbow.rotation.set(-0.92 + gestureR * 0.22, 0, -0.1);

      rig.leftShoulder.rotation.set(-0.46 - Math.max(0, gestureL) * 0.36, 0.15, 0.24 + gestureL * 0.1);
      rig.leftElbow.rotation.set(-0.88 + gestureL * 0.22, 0, 0.1);

      rig.headPivot.rotation.set(
        -0.02 + talkPulse * 0.055 + Math.sin(t * 1.9) * 0.03,
        Math.sin(t * 1.25) * 0.14,
        Math.sin(t * 0.85) * 0.04
      );
      break;
    }
  }
}

export function disposeArticulatedCharacterRig(rig: ArticulatedCharacterRig | null | undefined): void {
  if (!rig) return;
  for (const d of rig.disposables) {
    try {
      d.dispose();
    } catch {
      // ignore disposal errors
    }
  }
}
