import { HUMAN_BODY_PRESETS } from '../data/presets';
import { FaceLandmarks, HumanBodyId, HumanBodyPreset } from '../types/studio';
import {
  drawFeatheredAnimatedHead,
  parseHexToRgb,
  rgbStr,
  sampleUploadedFaceColorProfile,
  SpeechAnimationState,
} from './faceAnimator';

export interface VRPresenterPose {
  /** Horizontal presenter floor anchor X in canvas pixels */
  footCenterX: number;
  /** Vertical presenter floor Y (shifts up smoothly as presenter steps deeper into VR space) */
  floorY: number;
  /** 3D depth inside VR world: 0 = close foreground near viewer, 1 = deep inside VR content */
  zDepth: number;
  /** Perspective scale derived from zDepth */
  depthScale: number;
  /** Instantaneous walking speed 0..1 */
  walkSpeed: number;
  /** Accumulated gait stride phase in radians (pauses cleanly when standing still) */
  stridePhase: number;
  /** Which side the presenter is facing to explain VR content: +1 = facing right, -1 = facing left */
  facingDir: 1 | -1;
  /** 0..1 how strongly presenter is turned/gazing into the VR content vs. looking at camera */
  gazeAtContent: number;
  /** 0..1 explanatory hand gesture intensity synced to voice & VR choreography */
  gestureIntensity: number;
  /** Active VR spatial callout index (0, 1, or 2) the presenter is currently explaining */
  activeCalloutIndex: number;
  /** Subtle camera parallax offsets for the 360° VR backdrop */
  vrCameraParallaxX: number;
  vrCameraParallaxY: number;
  vrCameraZoom: number;
}

export interface FullBodyStageOptions {
  side: 'left' | 'right';
  stageWidth: number;
  stageHeight: number;
  sceneElapsedSec: number;
  sceneDurationSec?: number;
  accentHex: string;
  presenterName: string;
  presenterImage: HTMLImageElement | null;
  bodyImage?: HTMLImageElement | null;
  bodyId?: HumanBodyId;
  landmarks: FaceLandmarks;
  speechAnim: SpeechAnimationState;
  vrPose?: VRPresenterPose;
  vrTargetPoint?: { x: number; y: number } | null;
  bodyScale?: number;
  bottomReservePx?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes a realistic multi-phase VR walkthrough choreography for the presenter:
 *  Phase 1 (0%–22%): Walks naturally from the side DEEPER INTO the VR content scene.
 *  Phase 2 (22%–72%): Moves organically inside the VR world beside floating spatial callouts,
 *                     turning slightly to look and gesture toward each point while explaining.
 *  Phase 3 (72%–100%): Steps forward closer toward the camera to deliver the takeaway directly.
 */
export function computeVRPresenterPose(
  side: 'left' | 'right',
  stageWidth: number,
  stageHeight: number,
  sceneElapsedSec: number,
  sceneDurationSec: number,
  energy: number,
  isSpeaking: boolean,
  bottomReservePx = 42
): VRPresenterPose {
  const dur = Math.max(4, sceneDurationSec);
  const p = clamp((sceneElapsedSec % dur) / dur, 0, 1);
  const aspect = stageWidth / Math.max(1, stageHeight);
  const isVertical = aspect < 0.92;
  const dir: 1 | -1 = side === 'left' ? 1 : -1;

  const startNormX = side === 'left' ? (isVertical ? 0.34 : 0.19) : isVertical ? 0.66 : 0.81;
  const deepNormX1 = side === 'left' ? (isVertical ? 0.44 : 0.31) : isVertical ? 0.56 : 0.69;
  const deepNormX2 = side === 'left' ? (isVertical ? 0.52 : 0.38) : isVertical ? 0.48 : 0.62;
  const closeNormX = side === 'left' ? (isVertical ? 0.44 : 0.27) : isVertical ? 0.56 : 0.73;

  const enterBlend = smoothstep(0.0, 0.22, p);
  const glideBlend = smoothstep(0.38, 0.58, p);
  const returnBlend = smoothstep(0.72, 0.92, p);

  let normX = startNormX + (deepNormX1 - startNormX) * enterBlend;
  normX += (deepNormX2 - deepNormX1) * glideBlend;
  normX += (closeNormX - deepNormX2) * returnBlend;
  normX += Math.sin(sceneElapsedSec * 0.52) * 0.009;

  const enterDepth = smoothstep(0.02, 0.24, p);
  const deeperMid = smoothstep(0.42, 0.6, p) * 0.1;
  const stepForward = smoothstep(0.7, 0.92, p);
  const zDepth = clamp(0.14 + enterDepth * 0.58 + deeperMid - stepForward * 0.66, 0.05, 0.9);

  const dt = 0.08;
  const pNext = clamp(((sceneElapsedSec + dt) % dur) / dur, 0, 1);
  const eNext = smoothstep(0.0, 0.22, pNext);
  const gNext = smoothstep(0.38, 0.58, pNext);
  const rNext = smoothstep(0.72, 0.92, pNext);
  const normXNext =
    startNormX +
    (deepNormX1 - startNormX) * eNext +
    (deepNormX2 - deepNormX1) * gNext +
    (closeNormX - deepNormX2) * rNext;
  const zNext = clamp(
    0.14 +
      smoothstep(0.02, 0.24, pNext) * 0.58 +
      smoothstep(0.42, 0.6, pNext) * 0.1 -
      smoothstep(0.7, 0.92, pNext) * 0.66,
    0.05,
    0.9
  );

  const rawVel = Math.hypot((normXNext - normX) * 4.2, (zNext - zDepth) * 1.3) / dt;
  const walkSpeed = clamp(rawVel * 1.18, 0, 1);

  const stridePhase =
    enterBlend * Math.PI * 3.0 +
    glideBlend * Math.PI * 2.0 +
    returnBlend * Math.PI * 3.0 +
    sceneElapsedSec * 0.25;

  const nearFloorY = stageHeight - bottomReservePx;
  const maxDepthRise = isVertical ? stageHeight * 0.055 : stageHeight * 0.11;
  const floorY = nearFloorY - zDepth * maxDepthRise;
  const depthScale = 1.04 - zDepth * 0.2;

  const activeCalloutIndex = p < 0.36 ? 0 : p < 0.72 ? 1 : 2;

  const explainWindow = smoothstep(0.1, 0.25, p) * (1 - smoothstep(0.72, 0.86, p));
  const periodicLookBack = 0.5 + 0.5 * Math.sin(sceneElapsedSec * 1.1);
  const gazeAtContent = clamp(explainWindow * (0.42 + periodicLookBack * 0.48), 0, 1);

  const baseExplainGesture = explainWindow * 0.5;
  const voiceGesture = isSpeaking ? 0.25 + energy * 0.75 : 0.1;
  const gestureIntensity = clamp(baseExplainGesture * 0.5 + voiceGesture * 0.7, 0, 1);

  const vrCameraParallaxX = -(normX - 0.5) * 0.075;
  const vrCameraParallaxY = (zDepth - 0.42) * 0.035;
  const vrCameraZoom = 1.07 + zDepth * 0.1;

  return {
    footCenterX: normX * stageWidth,
    floorY,
    zDepth,
    depthScale,
    walkSpeed,
    stridePhase,
    facingDir: dir,
    gazeAtContent,
    gestureIntensity,
    activeCalloutIndex,
    vrCameraParallaxX,
    vrCameraParallaxY,
    vrCameraZoom,
  };
}

interface ArticulatedHumanSprites {
  full: HTMLCanvasElement;
  upper: HTMLCanvasElement;
  leftLeg: HTMLCanvasElement;
  rightLeg: HTMLCanvasElement;
  width: number;
  height: number;
}

const articulatedSpriteCache = new Map<string, ArticulatedHumanSprites>();

/**
 * Extracts a high-resolution (620px) photorealistic AI full-body human studio photograph from
 * chroma-key green, performs edge green-spill decontamination, preserves the natural photographic
 * neck & collar cleanly up to the jawline, transfers the user's exact sampled face skin tone &
 * luminance onto the photographic neck and hands, applies unified studio color grading, and
 * splits cleanly into overlapping articulated upper-body + left-leg + right-leg sprites!
 */
function getArticulatedHumanSprites(
  bodyImg: HTMLImageElement,
  spec: HumanBodyPreset,
  targetSkinRgb: [number, number, number]
): ArticulatedHumanSprites | null {
  if (!bodyImg.complete || bodyImg.naturalWidth === 0 || bodyImg.naturalHeight === 0) {
    return null;
  }

  const skinKey = `${Math.round(targetSkinRgb[0] / 4)}_${Math.round(targetSkinRgb[1] / 4)}_${Math.round(targetSkinRgb[2] / 4)}`;
  const cacheKey = `${spec.id}::${bodyImg.src}::${skinKey}`;
  const existing = articulatedSpriteCache.get(cacheKey);
  if (existing) return existing;

  const spriteW = 620;
  const spriteH = Math.round((bodyImg.naturalHeight / bodyImg.naturalWidth) * spriteW);

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = spriteW;
  fullCanvas.height = spriteH;
  const fctx = fullCanvas.getContext('2d', { willReadFrequently: true });
  if (!fctx) return null;

  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(bodyImg, 0, 0, spriteW, spriteH);

  const upperCanvas = document.createElement('canvas');
  upperCanvas.width = spriteW;
  upperCanvas.height = spriteH;
  const uctx = upperCanvas.getContext('2d');

  const leftLegCanvas = document.createElement('canvas');
  leftLegCanvas.width = spriteW;
  leftLegCanvas.height = spriteH;
  const lctx = leftLegCanvas.getContext('2d');

  const rightLegCanvas = document.createElement('canvas');
  rightLegCanvas.width = spriteW;
  rightLegCanvas.height = spriteH;
  const rctx = rightLegCanvas.getContext('2d');

  if (!uctx || !lctx || !rctx) return null;

  try {
    const imgData = fctx.getImageData(0, 0, spriteW, spriteH);
    const d = imgData.data;

    // Reference luminance of the stock photographic skin (~188) so we preserve real hand shading & highlights
    const targetSkinLum =
      targetSkinRgb[0] * 0.299 + targetSkinRgb[1] * 0.587 + targetSkinRgb[2] * 0.114;
    const stockRefLum = 182;

    const neckCutPx = spec.neckCutY * spriteH;
    const headCxPx = spec.headCenterX * spriteW;

    for (let y = 0; y < spriteH; y++) {
      const ny = y / spriteH;
      for (let x = 0; x < spriteW; x++) {
        const idx = (y * spriteW + x) * 4;
        let r = d[idx];
        let g = d[idx + 1];
        let b = d[idx + 2];
        let alpha = 255;

        // 1. Studio Broadcast Chroma-Key Green Removal + Clean Edge Spill Decontamination
        const maxRB = Math.max(r, b);
        const greenExcess = g - maxRB;
        if (greenExcess > 16 && g > 64) {
          if (greenExcess >= 52) {
            alpha = 0;
          } else {
            const t = (greenExcess - 16) / (52 - 16);
            alpha = Math.round(255 * (1 - t * t));
          }
        }

        if (alpha === 0) {
          d[idx + 3] = 0;
          continue;
        }

        // Neutralize green bounce light along blazer edges, sleeves, and shoes
        if (g > maxRB + 2) {
          const spill = (g - maxRB) * 0.92;
          g = Math.max(0, Math.round(g - spill));
          r = Math.min(255, Math.round(r + spill * 0.12));
          b = Math.min(255, Math.round(b + spill * 0.16));
        }

        // 2. Clean Anatomical Collar-Up Stock Head Fade-Out
        // Preserves the real photographic lower neck cylinder right inside the shirt collar
        // while removing the stock head & hair completely above the jaw!
        if (y < neckCutPx + 18) {
          const dxFromNeck = Math.abs(x - headCxPx) / spriteW;
          const insideNeckColumn = y > neckCutPx - 26 && dxFromNeck < 0.062;
          if (!insideNeckColumn) {
            if (y <= neckCutPx - 14) {
              alpha = 0;
            } else {
              const fade = clamp((y - (neckCutPx - 14)) / 30, 0, 1);
              alpha = Math.round(alpha * fade * fade);
            }
          } else {
            // Smooth top of preserved photographic neck right behind the user's jawline
            const neckTopFade = clamp((y - (neckCutPx - 26)) / 22, 0, 1);
            alpha = Math.round(alpha * neckTopFade);
          }
        }

        // 3. Photorealistic Skin-Tone & Luminance Transfer on visible neck & hands!
        // Preserves real 3D hand/finger shadows and knuckle speculars while matching the attached face's exact skin tone!
        if (
          alpha > 32 &&
          ny > spec.neckCutY - 0.05 &&
          ny < 0.64 &&
          r > 88 &&
          g > 48 &&
          b > 32 &&
          r > g + 6 &&
          g > b + 3 &&
          r - b > 14 &&
          r - b < 118
        ) {
          const pxLum = r * 0.299 + g * 0.587 + b * 0.114;
          const shadeRatio = clamp(pxLum / stockRefLum, 0.52, 1.24);
          const matchedR = clamp(targetSkinRgb[0] * shadeRatio, 0, 255);
          const matchedG = clamp(targetSkinRgb[1] * shadeRatio, 0, 255);
          const matchedB = clamp(targetSkinRgb[2] * shadeRatio, 0, 255);

          // Blend 76% toward the user's true skin tone so neck & hands look unmistakably like the same person!
          const mix = targetSkinLum < 155 ? 0.8 : 0.72;
          r = Math.round(r * (1 - mix) + matchedR * mix);
          g = Math.round(g * (1 - mix) + matchedG * mix);
          b = Math.round(b * (1 - mix) + matchedB * mix);
        }

        // 4. Unified Filmic Studio Lighting Grade (slightly grounds bright daylight photo into dark VR stage)
        r = clamp(Math.round(r * 0.9), 0, 255);
        g = clamp(Math.round(g * 0.91), 0, 255);
        b = clamp(Math.round(b * 0.94), 0, 255);

        d[idx] = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
        d[idx + 3] = alpha;
      }
    }

    fctx.putImageData(imgData, 0, 0);

    // Split cleanly into 3 feathered overlapping anatomical layers: Upper Body + Left Leg + Right Leg
    const upperData = new ImageData(new Uint8ClampedArray(d), spriteW, spriteH);
    const leftData = new ImageData(new Uint8ClampedArray(d), spriteW, spriteH);
    const rightData = new ImageData(new Uint8ClampedArray(d), spriteW, spriteH);

    const hipPx = spec.hipY * spriteH;
    const featherY = 32;
    const midX = spriteW * 0.5;
    const featherX = 11;

    for (let y = 0; y < spriteH; y++) {
      const upperMask = 1 - smoothstep(hipPx - featherY * 0.4, hipPx + featherY * 0.8, y);
      const legMaskY = smoothstep(hipPx - featherY * 0.85, hipPx + featherY * 0.25, y);

      for (let x = 0; x < spriteW; x++) {
        const idx = (y * spriteW + x) * 4;
        const baseA = d[idx + 3];
        if (baseA === 0) continue;

        upperData.data[idx + 3] = Math.round(baseA * upperMask);

        const leftMaskX = 1 - smoothstep(midX - featherX, midX + featherX, x);
        const rightMaskX = smoothstep(midX - featherX, midX + featherX, x);

        leftData.data[idx + 3] = Math.round(baseA * legMaskY * leftMaskX);
        rightData.data[idx + 3] = Math.round(baseA * legMaskY * rightMaskX);
      }
    }

    uctx.putImageData(upperData, 0, 0);
    lctx.putImageData(leftData, 0, 0);
    rctx.putImageData(rightData, 0, 0);
  } catch {
    uctx.drawImage(fullCanvas, 0, 0);
  }

  const bundle: ArticulatedHumanSprites = {
    full: fullCanvas,
    upper: upperCanvas,
    leftLeg: leftLegCanvas,
    rightLeg: rightLegCanvas,
    width: spriteW,
    height: spriteH,
  };

  if (articulatedSpriteCache.size > 10) {
    const firstKey = articulatedSpriteCache.keys().next().value;
    if (firstKey) articulatedSpriteCache.delete(firstKey);
  }
  articulatedSpriteCache.set(cacheKey, bundle);
  return bundle;
}

/**
 * Draws an articulated walking leg with realistic hip-pivot swing, subtle knee lift,
 * and grounded natural proportions.
 */
function drawArticulatedLeg(
  ctx: CanvasRenderingContext2D,
  legCanvas: HTMLCanvasElement,
  drawX: number,
  drawY: number,
  drawW: number,
  drawH: number,
  hipPivotX: number,
  hipPivotY: number,
  swing: number,
  walkSpeed: number,
  idleShift: number,
  scale: number
) {
  const angle = swing * 0.072 * walkSpeed + idleShift * 0.008;
  const liftY = Math.max(0, swing) * 7.5 * walkSpeed * scale;
  const stepShiftX = swing * 10 * walkSpeed * scale;
  const legScaleX = 1 + swing * 0.022 * walkSpeed;
  const legScaleY = 1 - Math.max(0, swing) * 0.018 * walkSpeed;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(hipPivotX + stepShiftX, hipPivotY - liftY);
  ctx.rotate(angle);
  ctx.scale(legScaleX, legScaleY);
  ctx.drawImage(legCanvas, drawX - hipPivotX, drawY - hipPivotY, drawW, drawH);
  ctx.restore();
}

/**
 * Renders the photorealistic AI full-body human presenter inside the 3D VR content world
 * with true human 1:7.5 head-to-body proportions, border-matted halo-free face fusion,
 * matched neck/hand skin tone, crisp distortion-free torso motion, realistic bipedal gait,
 * and grounded studio contact shadows!
 */
export function drawFullBodyMovingPresenter(
  ctx: CanvasRenderingContext2D,
  opts: FullBodyStageOptions
) {
  const {
    side,
    stageWidth,
    stageHeight,
    sceneElapsedSec,
    sceneDurationSec = 12,
    accentHex,
    presenterImage,
    bodyImage,
    bodyId = 'exec-male',
    landmarks,
    speechAnim,
    vrPose,
    vrTargetPoint,
    bodyScale = 1,
    bottomReservePx = 42,
  } = opts;

  const spec = HUMAN_BODY_PRESETS.find((b) => b.id === bodyId) || HUMAN_BODY_PRESETS[0];
  const t = speechAnim.timeSec;
  const energy = clamp(speechAnim.energy, 0, 1);

  const pose =
    vrPose ||
    computeVRPresenterPose(
      side,
      stageWidth,
      stageHeight,
      sceneElapsedSec,
      sceneDurationSec,
      energy,
      speechAnim.isSpeaking,
      bottomReservePx
    );

  const {
    footCenterX,
    floorY,
    depthScale,
    walkSpeed,
    stridePhase,
    facingDir,
    gazeAtContent,
    gestureIntensity,
  } = pose;

  const effScale = bodyScale * depthScale;

  // Natural bipedal gait cycle (alternating left & right legs + soft vertical cadence)
  const leftSwing = Math.sin(stridePhase);
  const rightSwing = -leftSwing;
  const stepBounceY = Math.abs(Math.sin(stridePhase)) * 4.2 * walkSpeed * effScale;

  // Living human posture (subtle weight shift, breathing, smooth upper-body lean — ZERO jagged warping!)
  const breath = Math.sin(t * 1.65);
  const idleWeightShift = Math.sin(t * 0.68) * (1 - walkSpeed * 0.65);
  const torsoTiltRad =
    facingDir * (0.008 + gazeAtContent * 0.016 + energy * 0.012) +
    idleWeightShift * 0.012 +
    Math.cos(stridePhase) * 0.01 * walkSpeed;
  const upperLiftY = -(breath * 2.0 + energy * 3.2) * effScale;

  // Full-body draw dimensions scaled cleanly by 3D VR depth
  const drawH = 604 * effScale;
  const drawW = drawH * (2 / 3);
  const drawX = footCenterX - drawW * 0.5;
  const drawY = floorY - drawH * spec.feetY - stepBounceY;

  const mirrorBody = facingDir < 0;

  // Sample the user's real face skin RGB directly from their photo so neck & hands match seamlessly!
  const faceProfile = presenterImage
    ? sampleUploadedFaceColorProfile(presenterImage, landmarks)
    : {
        skinRgb: parseHexToRgb(landmarks.skinToneHex, [205, 162, 138]),
        luminance: 170,
        warmth: 45,
      };

  // 1. Photorealistic Studio Ambient-Occlusion Floor Shadows (underneath shoes — no cartoonish neon circles!)
  ctx.save();
  // Broad soft studio ambient occlusion shadow pool
  const broadShadow = ctx.createRadialGradient(
    footCenterX,
    floorY + 4,
    12 * effScale,
    footCenterX,
    floorY + 6,
    118 * effScale
  );
  broadShadow.addColorStop(0, 'rgba(0, 0, 0, 0.56)');
  broadShadow.addColorStop(0.55, 'rgba(0, 0, 0, 0.24)');
  broadShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = broadShadow;
  ctx.beginPath();
  ctx.ellipse(footCenterX, floorY + 5, 118 * effScale, 19 * effScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Crisp dual shoe contact shadows tracking each foot's alternating stride
  const leftFootX = footCenterX - 31 * effScale + leftSwing * 12 * walkSpeed * effScale;
  const rightFootX = footCenterX + 31 * effScale + rightSwing * 12 * walkSpeed * effScale;
  const leftShadowAlpha = 0.82 - Math.max(0, leftSwing) * 0.28 * walkSpeed;
  const rightShadowAlpha = 0.82 - Math.max(0, rightSwing) * 0.28 * walkSpeed;

  for (const [fx, alpha] of [
    [leftFootX, leftShadowAlpha],
    [rightFootX, rightShadowAlpha],
  ] as [number, number][]) {
    const sg = ctx.createRadialGradient(fx, floorY + 2, 3, fx, floorY + 2, 38 * effScale);
    sg.addColorStop(0, `rgba(0, 0, 0, ${alpha})`);
    sg.addColorStop(0.55, `rgba(0, 0, 0, ${alpha * 0.42})`);
    sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.ellipse(fx, floorY + 2, 38 * effScale, 8 * effScale, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const sprites = bodyImage
    ? getArticulatedHumanSprites(bodyImage, spec, faceProfile.skinRgb)
    : null;

  const hipYWorld = drawY + drawH * spec.hipY;

  // 2. Render Crisp High-Res Articulated Photographic Human Body (ZERO fabric distortion!)
  if (sprites) {
    // Subtle realistic reflection of shoes & ankles on glossy dark studio floor
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.translate(footCenterX, floorY * 2 + 1);
    ctx.scale(mirrorBody ? -1 : 1, -0.3);
    ctx.drawImage(
      sprites.full,
      0,
      sprites.height * 0.68,
      sprites.width,
      sprites.height * 0.32,
      -drawW * 0.5,
      drawY + drawH * 0.68,
      drawW,
      drawH * 0.32
    );
    ctx.restore();

    const bodyYawScaleX = 1 - gazeAtContent * 0.042;

    ctx.save();
    ctx.translate(footCenterX, 0);
    ctx.scale((mirrorBody ? -1 : 1) * bodyYawScaleX, 1);

    const localDrawX = -drawW * 0.5;
    const leftHipX = -drawW * 0.095;
    const rightHipX = drawW * 0.095;

    // 2A. Articulated Walking Legs (trailing leg behind leading leg for true depth)
    const drawLeft = () =>
      drawArticulatedLeg(
        ctx,
        sprites.leftLeg,
        localDrawX,
        drawY,
        drawW,
        drawH,
        leftHipX,
        hipYWorld,
        mirrorBody ? rightSwing : leftSwing,
        walkSpeed,
        idleWeightShift,
        effScale
      );
    const drawRight = () =>
      drawArticulatedLeg(
        ctx,
        sprites.rightLeg,
        localDrawX,
        drawY,
        drawW,
        drawH,
        rightHipX,
        hipYWorld,
        mirrorBody ? leftSwing : rightSwing,
        walkSpeed,
        -idleWeightShift,
        effScale
      );

    if ((mirrorBody ? rightSwing : leftSwing) > 0) {
      drawRight();
      drawLeft();
    } else {
      drawLeft();
      drawRight();
    }

    // 2B. Crisp Distortion-Free Upper Torso, Blazer & Gesturing Hands pivoted naturally at the waist!
    const localTilt = mirrorBody ? -torsoTiltRad : torsoTiltRad;
    const breathScaleX = 1 + breath * 0.008 + energy * 0.011;
    const breathScaleY = 1 + breath * 0.01 + energy * 0.012;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(0, hipYWorld + upperLiftY);
    ctx.rotate(localTilt);
    ctx.scale(breathScaleX, breathScaleY);
    ctx.drawImage(sprites.upper, localDrawX, drawY - hipYWorld, drawW, drawH);
    ctx.restore();

    ctx.restore();
  } else {
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.5)';
    ctx.beginPath();
    ctx.roundRect(
      footCenterX - 50 * effScale,
      floorY - 400 * effScale,
      100 * effScale,
      390 * effScale,
      34
    );
    ctx.fill();
    ctx.restore();
  }

  // Compute exact transformed world anchor of the collar/neck top after the waist-pivot torso tilt!
  const neckAnchorNormX = mirrorBody ? 1 - spec.headCenterX : spec.headCenterX;
  const neckRelX = (neckAnchorNormX - 0.5) * drawW;
  const chinRelY = (spec.neckCutY - 0.008 - spec.hipY) * drawH;

  const cosT = Math.cos(torsoTiltRad);
  const sinT = Math.sin(torsoTiltRad);
  const chinWorldX = footCenterX + (neckRelX * cosT - chinRelY * sinT);
  const chinWorldY = hipYWorld + upperLiftY + (neckRelX * sinT + chinRelY * cosT);

  // 3. Subtle Interactive VR Spatial Focus Tether ONLY while actively speaking & explaining a VR card
  if (speechAnim.isSpeaking && vrTargetPoint && gestureIntensity > 0.35 && gazeAtContent > 0.25) {
    const gestureNormX = mirrorBody ? 1 - spec.gestureHandX : spec.gestureHandX;
    const handRelX = (gestureNormX - 0.5) * drawW;
    const handRelY = (spec.gestureHandY - spec.hipY) * drawH;
    const handWorldX = footCenterX + (handRelX * cosT - handRelY * sinT);
    const handWorldY = hipYWorld + upperLiftY + (handRelX * sinT + handRelY * cosT);

    const beamAlpha = clamp(gestureIntensity * gazeAtContent * 0.48, 0, 0.38);
    ctx.save();
    const ctrlX = (handWorldX + vrTargetPoint.x) * 0.5;
    const ctrlY = Math.min(handWorldY, vrTargetPoint.y) - 28 * effScale;

    const beamGrad = ctx.createLinearGradient(
      handWorldX,
      handWorldY,
      vrTargetPoint.x,
      vrTargetPoint.y
    );
    beamGrad.addColorStop(0, `${accentHex}00`);
    beamGrad.addColorStop(0.25, `${accentHex}${Math.round(beamAlpha * 170).toString(16).padStart(2, '0')}`);
    beamGrad.addColorStop(1, `rgba(248, 250, 252, ${beamAlpha})`);

    ctx.strokeStyle = beamGrad;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([5, 6]);
    ctx.lineDashOffset = -t * 32;
    ctx.beginPath();
    ctx.moveTo(handWorldX, handWorldY);
    ctx.quadraticCurveTo(ctrlX, ctrlY, vrTargetPoint.x, vrTargetPoint.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 4. Photorealistic Anatomical Chin-to-Neck Shadow Bridge + True Human-Proportioned Animated Head!
  // Exact real human adult proportion: face width ~ 14.2% of sprite width (~1:2.95 shoulder ratio),
  // face height ~ 11.4% of sprite height (~1:7.6 standing height ratio — ZERO bobblehead!)
  const targetFaceW = drawW * (spec.headWidthRatio * 0.67);
  const targetFaceH = drawH * (spec.headHeightRatio * 0.72);

  // Subtle anatomical shadow cast by the user's jawline onto the skin-matched photographic neck below!
  const shadowRgb = parseHexToRgb(landmarks.shadowToneHex, [72, 48, 38]);
  ctx.save();
  const neckShadowGrad = ctx.createRadialGradient(
    chinWorldX,
    chinWorldY + targetFaceH * 0.04,
    targetFaceW * 0.06,
    chinWorldX,
    chinWorldY + targetFaceH * 0.1,
    targetFaceW * 0.38
  );
  neckShadowGrad.addColorStop(0, rgbStr(shadowRgb, 0.55));
  neckShadowGrad.addColorStop(0.55, rgbStr(shadowRgb, 0.25));
  neckShadowGrad.addColorStop(1, rgbStr(shadowRgb, 0));
  ctx.fillStyle = neckShadowGrad;
  ctx.beginPath();
  ctx.ellipse(
    chinWorldX,
    chinWorldY + targetFaceH * 0.08,
    targetFaceW * 0.36,
    targetFaceH * 0.16,
    0,
    0,
    Math.PI * 2
  );
  ctx.fill();
  ctx.restore();

  // Natural 3D head turn, eye gaze toward active VR content, & expressive nods synced to voice
  const gazeOffsetX = facingDir * gazeAtContent * 0.8;
  const headYaw = facingDir * gazeAtContent * 0.52 + Math.sin(t * 0.62) * 0.06;
  const headTiltRad =
    torsoTiltRad * 0.65 +
    Math.sin(t * 0.88) * 0.026 +
    Math.sin(t * 2.45) * 0.024 * energy +
    facingDir * gazeAtContent * 0.028;
  const headNodY =
    Math.cos(t * 1.3) * 1.6 * effScale +
    (speechAnim.isSpeaking ? Math.sin(t * 5.6) * energy * 3.0 * effScale : 0);

  if (presenterImage) {
    ctx.save();
    ctx.translate(chinWorldX, chinWorldY + headNodY);
    ctx.rotate(headTiltRad);
    ctx.translate(-chinWorldX, -chinWorldY);

    drawFeatheredAnimatedHead(
      ctx,
      presenterImage,
      landmarks,
      chinWorldX,
      chinWorldY + targetFaceH * 0.02,
      targetFaceW,
      targetFaceH,
      {
        ...speechAnim,
        gazeOffsetX,
        headYaw,
        vrRimHex: accentHex,
        vrRimSide: facingDir,
        sceneExposure: 0.91,
      }
    );
    ctx.restore();
  }
}
