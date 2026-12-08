import { HUMAN_BODY_PRESETS } from '../data/presets';
import { FaceLandmarks, HumanBodyId, HumanBodyPreset } from '../types/studio';
import {
  drawFeatheredAnimatedHead,
  parseHexToRgb,
  rgbStr,
  SpeechAnimationState,
} from './faceAnimator';

export interface FullBodyStageOptions {
  side: 'left' | 'right';
  stageWidth: number;
  stageHeight: number;
  sceneElapsedSec: number;
  accentHex: string;
  presenterName: string;
  presenterImage: HTMLImageElement | null;
  bodyImage?: HTMLImageElement | null;
  bodyId?: HumanBodyId;
  landmarks: FaceLandmarks;
  speechAnim: SpeechAnimationState;
  anchorX?: number;
  floorY?: number;
  lateralTravel?: number;
  bodyScale?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

// Cache of chroma-keyed, green-spill-suppressed, skin-harmonized photorealistic human body sprites
const keyedBodyCache = new Map<string, HTMLCanvasElement>();

/**
 * Extracts a photorealistic AI-generated full-body human presenter photograph from its
 * uniform chroma-key green screen, suppresses edge green spill, cleanly feathers out the
 * stock head above the collar line, and subtly harmonizes neck/hand skin tone to match
 * the user's attached face photo!
 */
function getKeyedHumanBodySprite(
  bodyImg: HTMLImageElement,
  spec: HumanBodyPreset,
  targetSkinHex: string
): HTMLCanvasElement | null {
  if (!bodyImg.complete || bodyImg.naturalWidth === 0 || bodyImg.naturalHeight === 0) {
    return null;
  }

  const cacheKey = `${spec.id}::${bodyImg.src}::${targetSkinHex.toLowerCase()}`;
  const existing = keyedBodyCache.get(cacheKey);
  if (existing) return existing;

  const spriteW = 460;
  const spriteH = Math.round((bodyImg.naturalHeight / bodyImg.naturalWidth) * spriteW);
  const off = document.createElement('canvas');
  off.width = spriteW;
  off.height = spriteH;
  const octx = off.getContext('2d', { willReadFrequently: true });
  if (!octx) return null;

  octx.drawImage(bodyImg, 0, 0, spriteW, spriteH);

  try {
    const imgData = octx.getImageData(0, 0, spriteW, spriteH);
    const d = imgData.data;
    const targetSkin = parseHexToRgb(targetSkinHex, [214, 174, 150]);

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

        // 1. Broadcast Chroma-Key Green Removal + Spill Suppression
        const maxRB = Math.max(r, b);
        const greenExcess = g - maxRB;
        if (greenExcess > 18 && g > 68) {
          if (greenExcess >= 56) {
            alpha = 0;
          } else {
            const t = (greenExcess - 18) / (56 - 18);
            alpha = Math.round(255 * (1 - t * t));
          }
        }

        if (alpha === 0) {
          d[idx + 3] = 0;
          continue;
        }

        // Remove subtle green studio bounce light along hair/blazer/shoe contours
        if (g > maxRB + 3) {
          const spill = (g - maxRB) * 0.85;
          g = Math.max(0, Math.round(g - spill));
          // Slightly warm compensated dark edges so jacket borders stay rich navy/charcoal
          r = Math.min(255, Math.round(r + spill * 0.14));
          b = Math.min(255, Math.round(b + spill * 0.18));
        }

        // 2. Clean Collar-Up Stock Head Fade-Out
        // Keeps the real photographic collar, lapels, chest, gesturing hands, trousers & shoes,
        // while seamlessly removing the stock character's head/hair so the user's attached face & hair mount cleanly!
        if (y < neckCutPx + 14) {
          const dxFromNeck = Math.abs(x - headCxPx) / spriteW;
          // Preserve central lower-neck skin right inside the shirt collar V-zone
          const insideCollarNeck = y > neckCutPx - 12 && dxFromNeck < 0.068;
          if (!insideCollarNeck) {
            if (y <= neckCutPx - 14) {
              alpha = 0;
            } else {
              const fade = clamp((y - (neckCutPx - 14)) / 28, 0, 1);
              alpha = Math.round(alpha * fade * fade);
            }
          } else {
            const neckFade = clamp((y - (neckCutPx - 12)) / 18, 0, 1);
            alpha = Math.round(alpha * neckFade);
          }
        }

        // 3. Subtle Skin-Tone Harmonization on visible photographic neck & hands
        // Detects warm photographic skin tones and nudges ~38% toward the attached face's skinToneHex
        if (
          alpha > 40 &&
          ny > spec.neckCutY - 0.03 &&
          ny < 0.64 &&
          r > 92 &&
          g > 52 &&
          b > 34 &&
          r > g + 8 &&
          g > b + 4 &&
          r - b > 16 &&
          r - b < 115
        ) {
          const mix = 0.36;
          r = Math.round(r * (1 - mix) + targetSkin[0] * mix);
          g = Math.round(g * (1 - mix) + targetSkin[1] * mix);
          b = Math.round(b * (1 - mix) + targetSkin[2] * mix);
        }

        d[idx] = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
        d[idx + 3] = alpha;
      }
    }

    octx.putImageData(imgData, 0, 0);
  } catch {
    // If pixel manipulation is unavailable, return unkeyed offscreen canvas safely
  }

  // Keep cache bounded
  if (keyedBodyCache.size > 12) {
    const firstKey = keyedBodyCache.keys().next().value;
    if (firstKey) keyedBodyCache.delete(firstKey);
  }
  keyedBodyCache.set(cacheKey, off);
  return off;
}

/**
 * Renders a photorealistic AI-generated full-body human studio presenter standing and moving
 * naturally along the left or right side of the broadcast floor, with the user's attached face
 * seamlessly fused onto the real human body and animated with multi-viseme lip-sync, blinks, and gaze!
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
    accentHex,
    presenterName,
    presenterImage,
    bodyImage,
    bodyId = 'exec-male',
    landmarks,
    speechAnim,
    anchorX,
    floorY: floorYOverride,
    lateralTravel: travelOverride,
    bodyScale = 1,
  } = opts;

  const spec =
    HUMAN_BODY_PRESETS.find((b) => b.id === bodyId) || HUMAN_BODY_PRESETS[0];

  const t = speechAnim.timeSec;
  const energy = clamp(speechAnim.energy, 0, 1);
  const dir = side === 'left' ? 1 : -1;

  // Smooth, realistic lateral stage movement along the presenter's side (walks gently, pauses to emphasize)
  const walkEnvelope =
    Math.sin(sceneElapsedSec * 0.44) * 0.66 + Math.sin(sceneElapsedSec * 0.88 + 1.0) * 0.34;
  const walkVel =
    Math.cos(sceneElapsedSec * 0.44) * 0.44 * 0.66 +
    Math.cos(sceneElapsedSec * 0.88 + 1.0) * 0.88 * 0.34;
  const isStepping = Math.min(1, Math.abs(walkVel) * 2.0);

  const baseAnchorX = anchorX ?? (side === 'left' ? 196 : stageWidth - 196);
  const lateralTravel = travelOverride ?? 62;
  const footCenterX = baseAnchorX + walkEnvelope * lateralTravel;
  const floorY = floorYOverride ?? stageHeight - 40;

  // Subtle living human cadence (step bounce, breathing expansion, speaking emphasis sway)
  const stridePhase = sceneElapsedSec * 3.6;
  const stepBounceY = Math.abs(Math.sin(stridePhase)) * 4.5 * isStepping;
  const breath = Math.sin(t * 1.65);
  const speakLeanX =
    dir * (3.5 + energy * 7.5) + Math.sin(t * 0.92) * 3.8 + Math.sin(stridePhase) * 3.2 * isStepping;

  // Compute full-body photorealistic draw dimensions (natural ~595px full height at scale 1.0)
  const drawH = 612 * bodyScale;
  const drawW = drawH * (2 / 3);
  const drawX = footCenterX - drawW * 0.5;
  const drawY = floorY - drawH * spec.feetY - stepBounceY;

  // 1. Grounded Studio Floor Contact Shadow + Soft Glossy Reflection beneath shoes
  ctx.save();
  const shadowGrad = ctx.createRadialGradient(
    footCenterX,
    floorY + 3,
    12 * bodyScale,
    footCenterX,
    floorY + 5,
    108 * bodyScale
  );
  shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  shadowGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.32)');
  shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = shadowGrad;
  ctx.beginPath();
  ctx.ellipse(footCenterX, floorY + 4, 108 * bodyScale, 17 * bodyScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Subtle studio rim pool on floor near shoes matching B-Roll accent
  const rimFloor = ctx.createRadialGradient(
    footCenterX + dir * 24 * bodyScale,
    floorY + 3,
    4,
    footCenterX + dir * 24 * bodyScale,
    floorY + 3,
    85 * bodyScale
  );
  rimFloor.addColorStop(0, `${accentHex}24`);
  rimFloor.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rimFloor;
  ctx.fillRect(footCenterX - 110 * bodyScale, floorY - 12, 220 * bodyScale, 32);
  ctx.restore();

  const sprite = bodyImage
    ? getKeyedHumanBodySprite(bodyImage, spec, landmarks.skinToneHex)
    : null;

  // 2. Render Photorealistic AI Human Body with 24-Strip Organic Breathing & Walking Kinematics
  if (sprite) {
    // Subtle glossy reflection of shoes/trousers on the broadcast floor
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.translate(0, floorY * 2 + 2);
    ctx.scale(1, -0.35);
    ctx.drawImage(
      sprite,
      0,
      sprite.height * 0.65,
      sprite.width,
      sprite.height * 0.35,
      drawX,
      drawY + drawH * 0.65,
      drawW,
      drawH * 0.35
    );
    ctx.restore();

    // Draw the photorealistic human body in 24 smooth horizontal strips for lifelike elastic motion:
    // Feet stay grounded while hips sway subtly, chest expands on inhale, and shoulders lean slightly when speaking!
    const strips = 24;
    const srcStripH = sprite.height / strips;
    const dstStripH = drawH / strips;

    for (let i = 0; i < strips; i++) {
      const u = (i + 0.5) / strips; // 0 = top of frame, 1 = bottom of shoes
      // Weight from feet (0) up to shoulders (1)
      const upperWeight = clamp((spec.feetY - u) / Math.max(0.2, spec.feetY - spec.neckCutY), 0, 1);
      const smoothUpper = upperWeight * upperWeight * (3 - 2 * upperWeight);

      // Natural walking stride shift on lower legs + expressive lean on upper torso
      const legWave =
        u > 0.56 && u < 0.94
          ? Math.sin(stridePhase + (u - 0.56) * 5.2) * 4.5 * isStepping * bodyScale
          : 0;
      const stripDx = speakLeanX * smoothUpper * bodyScale + legWave;

      // Subtle breathing chest lift & gentle torso width expansion
      const chestBell = Math.exp(-Math.pow((u - 0.36) / 0.16, 2));
      const stripScaleX = 1 + chestBell * (breath * 0.012 + energy * 0.014);
      const stripDy = -smoothUpper * (breath * 2.2 + energy * 2.4) * bodyScale;

      const swW = drawW * stripScaleX;
      const sxDraw = drawX + (drawW - swW) * 0.5 + stripDx;
      const syDraw = drawY + i * dstStripH + stripDy;

      ctx.drawImage(
        sprite,
        0,
        i * srcStripH,
        sprite.width,
        srcStripH + 1,
        sxDraw,
        syDraw,
        swW,
        dstStripH + 0.85
      );
    }
  } else {
    // Subtle dark silhouette placeholder only during the ~100ms initial body asset load
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.beginPath();
    ctx.roundRect(footCenterX - 58 * bodyScale, floorY - 430 * bodyScale, 116 * bodyScale, 420 * bodyScale, 40);
    ctx.fill();
    ctx.restore();
  }

  // 3. Seamlessly Fuse the User's Attached Animated Face & Hair onto the Photorealistic Human Neck!
  const headDisplaceX = speakLeanX * bodyScale;
  const headDisplaceY = -(breath * 2.2 + energy * 2.4) * bodyScale;

  const headCenterX = drawX + drawW * spec.headCenterX + headDisplaceX;
  const headCenterY = drawY + drawH * spec.headCenterY + headDisplaceY;
  const headW = drawW * spec.headWidthRatio;
  const headH = drawH * spec.headHeightRatio;

  // Natural chin-to-neck shadow grounding the attached head onto the photographic human collar
  const skinRgb = parseHexToRgb(landmarks.skinToneHex, [214, 174, 150]);
  const shadowRgb = parseHexToRgb(landmarks.shadowToneHex, [110, 76, 62]);
  ctx.save();
  const neckBridgeY = headCenterY + headH * 0.44;
  const neckGrad = ctx.createLinearGradient(
    headCenterX,
    neckBridgeY - headH * 0.12,
    headCenterX,
    neckBridgeY + headH * 0.24
  );
  neckGrad.addColorStop(0, rgbStr(shadowRgb, 0.72));
  neckGrad.addColorStop(0.55, rgbStr(skinRgb, 0.88));
  neckGrad.addColorStop(1, rgbStr(skinRgb, 0));
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.ellipse(headCenterX, neckBridgeY + headH * 0.05, headW * 0.25, headH * 0.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Periodic natural gaze glance toward the AI B-Roll screen, then back to camera
  const glanceCycle = Math.sin(t * 0.55);
  const gazeOffsetX = glanceCycle > 0.45 ? dir * (glanceCycle - 0.45) * 1.45 : 0;
  const headTiltRad =
    Math.sin(t * 0.88) * 0.03 +
    Math.sin(t * 2.5) * 0.026 * energy +
    gazeOffsetX * 0.032;
  const headNodY =
    Math.cos(t * 1.3) * 1.8 * bodyScale +
    (speechAnim.isSpeaking ? Math.sin(t * 5.8) * energy * 3.2 * bodyScale : 0);

  if (presenterImage) {
    ctx.save();
    ctx.translate(headCenterX, headCenterY + headH * 0.34 + headNodY);
    ctx.rotate(headTiltRad);
    ctx.translate(-headCenterX, -(headCenterY + headH * 0.34));

    drawFeatheredAnimatedHead(ctx, presenterImage, landmarks, headCenterX, headCenterY, headW, headH, {
      ...speechAnim,
      gazeOffsetX,
    });
    ctx.restore();
  }

  // 4. Minimal Broadcast Nameplate + Micro Audio Bars anchored cleanly at feet
  ctx.save();
  const plateW = 164;
  const plateH = 30;
  const plateX = clamp(footCenterX - plateW * 0.5, 22, stageWidth - plateW - 22);
  const plateY = clamp(floorY + 8, stageHeight - 44, stageHeight - 34);

  ctx.fillStyle = 'rgba(11, 15, 23, 0.74)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plateX, plateY, plateW, plateH, 8);
  ctx.fill();
  ctx.stroke();

  ctx.font = '600 12px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(presenterName.slice(0, 18), plateX + 12, plateY + 19);

  for (let b = 0; b < 4; b++) {
    const h = speechAnim.isSpeaking
      ? 3 + Math.abs(Math.sin(t * 12 + b * 1.4)) * (11 * energy + 3)
      : 3;
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.roundRect(plateX + plateW - 34 + b * 6, plateY + 21 - h, 3.5, h, 1.5);
    ctx.fill();
  }
  ctx.restore();
}
