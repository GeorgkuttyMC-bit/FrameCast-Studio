import { FaceLandmarks } from '../types/studio';

export interface SpeechAnimationState {
  timeSec: number;
  jawOpen: number; // 0..1 (open vowel F1)
  mouthWide: number; // 0..1 (lip spread F2: ee / ae)
  lipRound?: number; // 0..1 (lip round: oo / oh)
  energy: number; // 0..1 (overall RMS vocal energy)
  browRaise: number; // 0..1 (eyebrow emphasis lift)
  gazeOffsetX?: number; // -1..1 subtle eye/head look toward VR content node
  headYaw?: number; // -1..1 realistic 3D head turn toward/away from VR scene
  vrRimHex?: string; // ambient VR light rim color wrapping cheek/hair edge
  vrRimSide?: number; // -1 (left edge lit) | 1 (right edge lit)
  /** Subtle exposure/lighting multiplier to match the body & studio scene (default ~0.94) */
  sceneExposure?: number;
  isSpeaking: boolean;
  emotion: 'confident' | 'enthusiastic' | 'thoughtful' | 'urgent' | 'warm';
  showLandmarkOverlay?: boolean;
}

export interface HeadColorProfile {
  skinRgb: [number, number, number];
  luminance: number; // 0..255
  warmth: number; // R - B
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function computeBlinkFactor(timeSec: number): number {
  const cycle = 3.35;
  const phase = timeSec % cycle;
  const blinkStart = 2.55;
  const blinkDuration = 0.18;
  if (phase >= blinkStart && phase <= blinkStart + blinkDuration) {
    const u = (phase - blinkStart) / blinkDuration;
    return u < 0.38
      ? Math.sin((u / 0.38) * (Math.PI / 2))
      : Math.cos(((u - 0.38) / 0.62) * (Math.PI / 2));
  }
  const cycleIdx = Math.floor(timeSec / cycle);
  if (cycleIdx % 3 === 1) {
    const secondStart = 2.86;
    if (phase >= secondStart && phase <= secondStart + 0.15) {
      const u = (phase - secondStart) / 0.15;
      return Math.sin(u * Math.PI) * 0.88;
    }
  }
  return 0;
}

export function parseHexToRgb(
  hex: string,
  fallback: [number, number, number]
): [number, number, number] {
  const cleaned = (hex || '').replace('#', '').trim();
  if (cleaned.length === 6 && /^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return fallback;
}

export function rgbStr(rgb: [number, number, number], alpha = 1): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

// Reusable offscreen buffer for animated head compositing (zero GC churn per frame)
let headMaskCanvas: HTMLCanvasElement | null = null;

function getHeadMaskCanvas(w: number, h: number): HTMLCanvasElement {
  if (!headMaskCanvas) {
    headMaskCanvas = document.createElement('canvas');
  }
  if (headMaskCanvas.width !== w || headMaskCanvas.height !== h) {
    headMaskCanvas.width = w;
    headMaskCanvas.height = h;
  }
  return headMaskCanvas;
}

interface CachedPortraitMatte {
  alpha: Float32Array; // 0..1 soft matted alpha per pixel
  defringeR: Uint8Array; // nearest opaque foreground R for edge decontamination
  defringeG: Uint8Array;
  defringeB: Uint8Array;
  colorProfile: HeadColorProfile;
  width: number;
  height: number;
}

const portraitMatteCache = new Map<string, CachedPortraitMatte>();

/**
 * Computes and caches a studio-grade Border-Seeded Portrait Cutout Matte + Edge Color
 * Decontamination (defringing) for any uploaded portrait photo — cleanly removing walls,
 * skies, and shoulders while preserving hats, hair, glasses, ears, and beards with zero halo!
 */
function getCachedPortraitMatte(
  image: HTMLImageElement,
  landmarks: FaceLandmarks,
  sx: number,
  sy: number,
  cropW: number,
  cropH: number,
  bufW: number,
  bufH: number
): CachedPortraitMatte | null {
  const cacheKey = `${image.src.slice(0, 140)}::${image.naturalWidth}x${image.naturalHeight}::${bufW}x${bufH}::${Math.round(sx)},${Math.round(sy)},${Math.round(cropW)},${Math.round(cropH)}`;
  const existing = portraitMatteCache.get(cacheKey);
  if (existing) return existing;

  const tmp = document.createElement('canvas');
  tmp.width = bufW;
  tmp.height = bufH;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return null;

  tctx.imageSmoothingEnabled = true;
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(image, sx, sy, cropW, cropH, 0, 0, bufW, bufH);

  const iw = image.naturalWidth;
  const ih = image.naturalHeight;
  const mapX = (nx: number) => ((nx * iw - sx) / cropW) * bufW;
  const mapY = (ny: number) => ((ny * ih - sy) / cropH) * bufH;

  const faceLeft = mapX(landmarks.faceBox.x);
  const faceTop = mapY(landmarks.faceBox.y);
  const faceW = (landmarks.faceBox.width * iw * bufW) / cropW;
  const faceH = (landmarks.faceBox.height * ih * bufH) / cropH;
  const faceCx = faceLeft + faceW * 0.5;
  const faceCy = faceTop + faceH * 0.5;
  const chinPx = mapY(landmarks.chinY);
  const eyeMidY = mapY((landmarks.leftEye.y + landmarks.rightEye.y) * 0.5);

  const fallbackSkin = parseHexToRgb(landmarks.skinToneHex, [205, 162, 138]);
  const totalPx = bufW * bufH;
  const alpha = new Float32Array(totalPx);
  const defringeR = new Uint8Array(totalPx);
  const defringeG = new Uint8Array(totalPx);
  const defringeB = new Uint8Array(totalPx);

  let colorProfile: HeadColorProfile = {
    skinRgb: fallbackSkin,
    luminance: fallbackSkin[0] * 0.299 + fallbackSkin[1] * 0.587 + fallbackSkin[2] * 0.114,
    warmth: fallbackSkin[0] - fallbackSkin[2],
  };

  try {
    const imgData = tctx.getImageData(0, 0, bufW, bufH);
    const d = imgData.data;

    // 1. Sample actual skin lighting profile from cheeks & forehead inside the face box
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let skinCount = 0;
    const sampleY0 = Math.max(0, Math.floor(eyeMidY - faceH * 0.16));
    const sampleY1 = Math.min(bufH - 1, Math.floor(chinPx - faceH * 0.12));
    const sampleX0 = Math.max(0, Math.floor(faceCx - faceW * 0.28));
    const sampleX1 = Math.min(bufW - 1, Math.floor(faceCx + faceW * 0.28));
    for (let y = sampleY0; y <= sampleY1; y += 2) {
      for (let x = sampleX0; x <= sampleX1; x += 2) {
        const idx = (y * bufW + x) * 4;
        const r = d[idx];
        const g = d[idx + 1];
        const b = d[idx + 2];
        // Filter out dark glasses, pupils, and very dark beard pixels when estimating skin tone
        if (r > 72 && g > 48 && b > 34 && r >= g && r - b < 125) {
          sumR += r;
          sumG += g;
          sumB += b;
          skinCount++;
        }
      }
    }
    if (skinCount > 12) {
      const mr = Math.round(sumR / skinCount);
      const mg = Math.round(sumG / skinCount);
      const mb = Math.round(sumB / skinCount);
      colorProfile = {
        skinRgb: [mr, mg, mb],
        luminance: mr * 0.299 + mg * 0.587 + mb * 0.114,
        warmth: mr - mb,
      };
    }

    // 2. Collect border background color palette from left, right, and top corners
    const bgPalette: [number, number, number][] = [];
    const hintBg = parseHexToRgb(landmarks.backgroundToneHex, [160, 165, 170]);
    bgPalette.push(hintBg);

    const borderPoints: [number, number][] = [];
    for (let y = 2; y < bufH - 2; y += Math.max(4, Math.floor(bufH / 14))) {
      borderPoints.push([2, y], [bufW - 3, y]);
    }
    for (let x = 2; x < bufW - 2; x += Math.max(4, Math.floor(bufW / 12))) {
      // Sample top edge away from center hat/hair peak first
      if (Math.abs(x - faceCx) > faceW * 0.38) {
        borderPoints.push([x, 2]);
      }
    }
    for (const [bx, by] of borderPoints) {
      const idx = (by * bufW + bx) * 4;
      const r = d[idx];
      const g = d[idx + 1];
      const b = d[idx + 2];
      // Cluster distinct border colors so gradient studio walls are represented cleanly
      let matched = false;
      for (const c of bgPalette) {
        if (Math.hypot(r - c[0], g - c[1], b - c[2]) < 26) {
          matched = true;
          break;
        }
      }
      if (!matched && bgPalette.length < 8) {
        bgPalette.push([r, g, b]);
      }
    }

    const minDistToBg = (r: number, g: number, b: number): number => {
      let best = 999;
      for (let k = 0; k < bgPalette.length; k++) {
        const c = bgPalette[k];
        const dist = Math.hypot(r - c[0], g - c[1], b - c[2]);
        if (dist < best) best = dist;
      }
      return best;
    };

    // 3. Protected Face Interior Mask (never allow flood-fill to eat eyes, forehead, cheeks, nose, mouth, or chin)
    const isProtected = new Uint8Array(totalPx);
    const coreRx = faceW * 0.43;
    const coreRy = (chinPx - (eyeMidY - faceH * 0.34)) * 0.56;
    const coreCy = (chinPx + (eyeMidY - faceH * 0.34)) * 0.5;

    for (let y = 0; y < bufH; y++) {
      for (let x = 0; x < bufW; x++) {
        const nx = (x - faceCx) / Math.max(12, coreRx);
        const ny = (y - coreCy) / Math.max(12, coreRy);
        const jawTaper = ny > 0.2 ? 1 + (ny - 0.2) * 0.34 : 1;
        if (Math.hypot(nx * jawTaper, ny) < 0.94) {
          isProtected[y * bufW + x] = 1;
        }
      }
    }

    // 4. Fast Border-Seeded Flood-Fill removing connected background walls/halos all the way up to hat/hair/ears/beard!
    const bgMask = new Uint8Array(totalPx); // 1 = background
    const queue = new Int32Array(totalPx);
    let qHead = 0;
    let qTail = 0;

    const trySeed = (x: number, y: number) => {
      const pIdx = y * bufW + x;
      if (bgMask[pIdx] || isProtected[pIdx]) return;
      const idx = pIdx * 4;
      const dist = minDistToBg(d[idx], d[idx + 1], d[idx + 2]);
      if (dist < 64) {
        bgMask[pIdx] = 1;
        queue[qTail++] = pIdx;
      }
    };

    for (let x = 0; x < bufW; x++) {
      trySeed(x, 0);
      trySeed(x, 1);
      // Seed bottom corners outside the narrow neck column
      if (Math.abs(x - faceCx) > faceW * 0.34) {
        trySeed(x, bufH - 1);
        trySeed(x, bufH - 2);
      }
    }
    for (let y = 0; y < bufH; y++) {
      trySeed(0, y);
      trySeed(1, y);
      trySeed(bufW - 1, y);
      trySeed(bufW - 2, y);
    }

    const dirs = [-1, 1, -bufW, bufW];
    while (qHead < qTail) {
      const curr = queue[qHead++];
      const cx = curr % bufW;
      const cy = (curr - cx) / bufW;
      const cOff = curr * 4;
      const cr = d[cOff];
      const cg = d[cOff + 1];
      const cb = d[cOff + 2];

      for (let di = 0; di < 4; di++) {
        const next = curr + dirs[di];
        if (next < 0 || next >= totalPx) continue;
        const nx = next % bufW;
        const ny = (next - nx) / bufW;
        if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
        if (bgMask[next] || isProtected[next]) continue;

        const nOff = next * 4;
        const nr = d[nOff];
        const ng = d[nOff + 1];
        const nb = d[nOff + 2];

        const dParent = Math.hypot(nr - cr, ng - cg, nb - cb);
        const dBg = minDistToBg(nr, ng, nb);

        // Stop crisply at real silhouette boundaries (hair, hat brim, dark glasses, skin edge),
        // while sweeping smoothly through soft wall gradients and blurred bokeh backgrounds!
        if (dBg < 58 || (dParent < 22 && dBg < 96)) {
          bgMask[next] = 1;
          queue[qTail++] = next;
        }
      }
    }

    // 5. Anatomical Silhouette Cleanup:
    // Cleanly trim out the uploaded photo's original shirt/shoulders below the chin/throat
    // while keeping hair, ears, hats, and beard completely intact!
    const rawAlpha = new Float32Array(totalPx);
    const neckHalfW = faceW * 0.29;
    const throatEndY = chinPx + faceH * 0.16;

    for (let y = 0; y < bufH; y++) {
      for (let x = 0; x < bufW; x++) {
        const pIdx = y * bufW + x;
        let a = bgMask[pIdx] ? 0 : 1;

        if (a > 0) {
          // Soft outer safety margin so crop boundary never shows a hard box edge
          const edgeX = Math.min(x, bufW - 1 - x);
          const edgeY = Math.min(y, bufH - 1 - y);
          const borderFade = clamp(Math.min(edgeX, edgeY) / 7, 0, 1);
          a *= borderFade;

          // Below the chin line, carve away the original photo's clothing/shoulders smoothly
          if (y > chinPx - faceH * 0.04) {
            const dxNeck = Math.abs(x - faceCx);
            // Allow wider silhouette right around beard/long hair, taper cleanly into throat width below chin
            const progressBelowChin = clamp((y - chinPx) / Math.max(10, faceH * 0.2), 0, 1);
            const allowedHalfW = faceW * 0.48 * (1 - progressBelowChin) + neckHalfW * progressBelowChin;
            const sideTrim = 1 - smoothstep(allowedHalfW * 0.78, allowedHalfW * 1.12, dxNeck);
            a *= sideTrim;

            // Smooth bottom throat blend onto the photorealistic human collar
            const bottomFade = 1 - smoothstep(chinPx + faceH * 0.02, throatEndY, y);
            a *= bottomFade;
          }

          // Extra soft halo check right outside the head silhouette for faint semi-transparent wall fringes
          if (!isProtected[pIdx] && y < chinPx + faceH * 0.05) {
            const off = pIdx * 4;
            const dBg = minDistToBg(d[off], d[off + 1], d[off + 2]);
            if (dBg < 44) {
              const distFromCenter = Math.hypot((x - faceCx) / (faceW * 0.52), (y - faceCy) / (faceH * 0.62));
              if (distFromCenter > 0.92) {
                a *= smoothstep(20, 44, dBg);
              }
            }
          }
        }
        rawAlpha[pIdx] = a;
      }
    }

    // 6. Subtle 1px Edge Erosion on background boundary + 2-Pass Separable Feather Blur
    // Prevents bright 1-2px background halos from surviving right next to dark hair/hats!
    const eroded = new Float32Array(totalPx);
    for (let y = 1; y < bufH - 1; y++) {
      for (let x = 1; x < bufW - 1; x++) {
        const pIdx = y * bufW + x;
        const c = rawAlpha[pIdx];
        if (c <= 0.01) {
          eroded[pIdx] = 0;
          continue;
        }
        if (isProtected[pIdx]) {
          eroded[pIdx] = c;
          continue;
        }
        const minNbr = Math.min(
          c,
          rawAlpha[pIdx - 1],
          rawAlpha[pIdx + 1],
          rawAlpha[pIdx - bufW],
          rawAlpha[pIdx + bufW]
        );
        // Slightly tighten outer fringe without eating thin features
        eroded[pIdx] = minNbr < 0.15 ? c * 0.45 : c;
      }
    }

    // Horizontal feather pass (radius 1)
    const tmpBlur = new Float32Array(totalPx);
    for (let y = 0; y < bufH; y++) {
      const row = y * bufW;
      for (let x = 0; x < bufW; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(bufW - 1, x + 1);
        tmpBlur[row + x] = (eroded[row + xm] + eroded[row + x] * 2 + eroded[row + xp]) * 0.25;
      }
    }
    // Vertical feather pass (radius 1)
    for (let y = 0; y < bufH; y++) {
      const ym = Math.max(0, y - 1) * bufW;
      const yc = y * bufW;
      const yp = Math.min(bufH - 1, y + 1) * bufW;
      for (let x = 0; x < bufW; x++) {
        alpha[yc + x] = (tmpBlur[ym + x] + tmpBlur[yc + x] * 2 + tmpBlur[yp + x]) * 0.25;
      }
    }

    // 7. Edge Color Decontamination (Defringing):
    // For semi-transparent boundary pixels, sample the nearest solid foreground pixel color
    // so bright wall color never bleeds into the hair/hat/ear silhouette against a dark studio!
    for (let y = 0; y < bufH; y++) {
      for (let x = 0; x < bufW; x++) {
        const pIdx = y * bufW + x;
        const a = alpha[pIdx];
        const off = pIdx * 4;
        if (a > 0.01 && a < 0.94) {
          let bestR = d[off];
          let bestG = d[off + 1];
          let bestB = d[off + 2];
          let found = false;
          for (let rad = 1; rad <= 4 && !found; rad++) {
            const offsets: [number, number][] = [
              [-rad, 0],
              [rad, 0],
              [0, -rad],
              [0, rad],
              [-rad, -rad],
              [rad, -rad],
              [-rad, rad],
              [rad, rad],
            ];
            for (const [ox, oy] of offsets) {
              const nx = x + ox;
              const ny = y + oy;
              if (nx < 0 || nx >= bufW || ny < 0 || ny >= bufH) continue;
              const nIdx = ny * bufW + nx;
              if (alpha[nIdx] >= 0.94) {
                const nOff = nIdx * 4;
                bestR = d[nOff];
                bestG = d[nOff + 1];
                bestB = d[nOff + 2];
                found = true;
                break;
              }
            }
          }
          defringeR[pIdx] = bestR;
          defringeG[pIdx] = bestG;
          defringeB[pIdx] = bestB;
        } else {
          defringeR[pIdx] = d[off];
          defringeG[pIdx] = d[off + 1];
          defringeB[pIdx] = d[off + 2];
        }
      }
    }
  } catch {
    alpha.fill(1);
  }

  const matte: CachedPortraitMatte = {
    alpha,
    defringeR,
    defringeG,
    defringeB,
    colorProfile,
    width: bufW,
    height: bufH,
  };

  if (portraitMatteCache.size > 8) {
    const firstKey = portraitMatteCache.keys().next().value;
    if (firstKey) portraitMatteCache.delete(firstKey);
  }
  portraitMatteCache.set(cacheKey, matte);
  return matte;
}

/**
 * Helper used by fullBodyPresenter.ts to read the user's real sampled skin color & luminance
 * directly from their uploaded portrait photo so the photographic human body's neck, hands,
 * and studio exposure match the attached face seamlessly!
 */
export function sampleUploadedFaceColorProfile(
  image: HTMLImageElement,
  landmarks: FaceLandmarks
): HeadColorProfile {
  const fallbackRgb = parseHexToRgb(landmarks.skinToneHex, [205, 162, 138]);
  if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) {
    return {
      skinRgb: fallbackRgb,
      luminance: fallbackRgb[0] * 0.299 + fallbackRgb[1] * 0.587 + fallbackRgb[2] * 0.114,
      warmth: fallbackRgb[0] - fallbackRgb[2],
    };
  }
  const iw = image.naturalWidth;
  const ih = image.naturalHeight;
  const fcx = (landmarks.faceBox.x + landmarks.faceBox.width * 0.5) * iw;
  const fcy = (landmarks.faceBox.y + landmarks.faceBox.height * 0.45) * ih;
  const cropW = clamp(landmarks.faceBox.width * iw * 1.9, iw * 0.35, iw);
  const cropH = clamp(landmarks.faceBox.height * ih * 1.95, ih * 0.4, ih);
  const sx = clamp(fcx - cropW * 0.5, 0, iw - cropW);
  const sy = clamp(fcy - cropH * 0.58, 0, ih - cropH);
  const matte = getCachedPortraitMatte(image, landmarks, sx, sy, cropW, cropH, 220, 248);
  return (
    matte?.colorProfile || {
      skinRgb: fallbackRgb,
      luminance: fallbackRgb[0] * 0.299 + fallbackRgb[1] * 0.587 + fallbackRgb[2] * 0.114,
      warmth: fallbackRgb[0] - fallbackRgb[2],
    }
  );
}

/**
 * Core realistic talking-face renderer supporting multi-viseme audio formant articulation,
 * 28-column elastic chin/jaw mesh deformation, eyebrow emphasis, gaze glints,
 * and natural asymmetric eyelid blinking.
 */
function renderFaceCore(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  landmarks: FaceLandmarks,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  anim: SpeechAnimationState
) {
  const iw = image.naturalWidth;
  const ih = image.naturalHeight;

  const mapX = (nx: number) => dx + ((nx * iw - sx) / sw) * dw;
  const mapY = (ny: number) => dy + ((ny * ih - sy) / sh) * dh;
  const scaleX = dw / sw;
  const scaleY = dh / sh;

  const t = anim.timeSec;
  const jaw = clamp(anim.jawOpen, 0, 1);
  const wide = clamp(anim.mouthWide, 0, 1);
  const round = clamp(anim.lipRound ?? 0, 0, 1);
  const blink = computeBlinkFactor(t);
  const gazeX = clamp(anim.gazeOffsetX ?? 0, -1, 1);

  const skinRgb = parseHexToRgb(landmarks.skinToneHex, [214, 174, 150]);
  const lipRgb = parseHexToRgb(landmarks.lipToneHex, [178, 108, 105]);
  const shadowRgb = parseHexToRgb(landmarks.shadowToneHex, [112, 78, 66]);

  // 1. Base crisp portrait
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);

  // 2. Multi-Viseme Audio-Driven Jaw, Lip & Cheek Articulation (28 elastic columns)
  const mouthCx = mapX(landmarks.mouthCenter.x);
  const mouthCy = mapY(landmarks.mouthCenter.y);
  const mouthW = Math.max(dw * 0.08, landmarks.mouthWidth * iw * scaleX);
  const chinY = mapY(landmarks.chinY);
  const jawHeight = Math.max(dh * 0.075, chinY - mouthCy + dh * 0.03);

  const maxDropPx = clamp(jawHeight * 0.36, 7, dh * 0.062);
  const dropPx = jaw * maxDropPx;

  if (dropPx > 0.5 || wide > 0.15) {
    const widthFactor = clamp(0.41 + wide * 0.14 - round * 0.13, 0.27, 0.54);
    const cavityHalfW = mouthW * widthFactor;
    const cavityTopY = mouthCy - mouthW * 0.028;
    const cavityH = Math.max(1.8, dropPx * (1.02 + round * 0.14) + mouthW * 0.038);

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(
      mouthCx,
      cavityTopY + cavityH * 0.45,
      cavityHalfW,
      cavityH * 0.58,
      0,
      0,
      Math.PI * 2
    );
    ctx.clip();

    const mouthGrad = ctx.createRadialGradient(
      mouthCx,
      cavityTopY + cavityH * 0.26,
      cavityHalfW * 0.08,
      mouthCx,
      cavityTopY + cavityH * 0.5,
      cavityHalfW * 1.2
    );
    mouthGrad.addColorStop(0, '#3a1419');
    mouthGrad.addColorStop(0.58, '#220a0d');
    mouthGrad.addColorStop(1, '#110406');
    ctx.fillStyle = mouthGrad;
    ctx.fillRect(mouthCx - cavityHalfW - 3, cavityTopY - 3, cavityHalfW * 2 + 6, cavityH + 6);

    if (jaw > 0.18 || wide > 0.45) {
      const teethAlpha = clamp(Math.max((jaw - 0.16) * 1.15, (wide - 0.4) * 0.9), 0, 0.78);
      const teethH = Math.min(cavityH * 0.38, mouthW * 0.115);
      const teethGrad = ctx.createLinearGradient(0, cavityTopY, 0, cavityTopY + teethH);
      teethGrad.addColorStop(0, `rgba(220, 212, 206, ${teethAlpha * 0.65})`);
      teethGrad.addColorStop(0.35, `rgba(248, 245, 240, ${teethAlpha * 0.94})`);
      teethGrad.addColorStop(1, `rgba(232, 224, 216, ${teethAlpha * 0.62})`);
      ctx.fillStyle = teethGrad;
      ctx.beginPath();
      ctx.ellipse(
        mouthCx,
        cavityTopY + teethH * 0.46,
        cavityHalfW * 0.78,
        teethH * 0.66,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    if (jaw > 0.32) {
      ctx.fillStyle = `rgba(156, 76, 80, ${clamp((jaw - 0.3) * 0.65, 0, 0.42)})`;
      ctx.beginPath();
      ctx.ellipse(
        mouthCx,
        cavityTopY + cavityH * 0.86,
        cavityHalfW * 0.56,
        cavityH * 0.3,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.restore();

    const regionHalfW = mouthW * 1.24;
    const regionLeft = clamp(mouthCx - regionHalfW, dx, dx + dw);
    const regionRight = clamp(mouthCx + regionHalfW, dx, dx + dw);
    const regionTop = mouthCy + 0.5;
    const regionBottom = clamp(chinY + jawHeight * 0.46, regionTop + 8, dy + dh);
    const regionH = regionBottom - regionTop;

    const cols = 28;
    const colW = (regionRight - regionLeft) / cols;

    for (let c = 0; c < cols; c++) {
      const cxDest = regionLeft + c * colW;
      const colCenterX = cxDest + colW * 0.5;
      const normDistX = (colCenterX - mouthCx) / regionHalfW;
      const weightX = Math.pow(Math.cos(clamp(normDistX, -1, 1) * (Math.PI / 2)), 1.45);
      const colDrop = dropPx * weightX;

      if (colDrop < 0.2) continue;

      const srcColX = sx + ((cxDest - dx) / dw) * sw;
      const srcColW = (colW / dw) * sw;
      const srcTopY = sy + ((regionTop - dy) / dh) * sh;
      const srcRegionH = (regionH / dh) * sh;
      const destH = Math.max(4, regionH - colDrop * 0.26);

      ctx.drawImage(
        image,
        srcColX,
        srcTopY,
        srcColW + 0.45,
        srcRegionH,
        cxDest,
        regionTop + colDrop,
        colW + 0.55,
        destH
      );
    }

    ctx.save();
    ctx.strokeStyle = rgbStr(lipRgb, 0.34 * Math.max(jaw, wide * 0.5));
    ctx.lineWidth = Math.max(1.2, mouthW * 0.026);
    ctx.beginPath();
    ctx.moveTo(mouthCx - cavityHalfW * 0.96, mouthCy + 0.5);
    ctx.quadraticCurveTo(
      mouthCx,
      mouthCy - mouthW * 0.045 * jaw,
      mouthCx + cavityHalfW * 0.96,
      mouthCy + 0.5
    );
    ctx.stroke();

    ctx.strokeStyle = `rgba(255, 245, 242, ${0.18 * jaw})`;
    ctx.lineWidth = Math.max(1.1, mouthW * 0.02);
    ctx.beginPath();
    ctx.moveTo(mouthCx - cavityHalfW * 0.42, mouthCy + dropPx + mouthW * 0.06);
    ctx.quadraticCurveTo(
      mouthCx,
      mouthCy + dropPx + mouthW * 0.09,
      mouthCx + cavityHalfW * 0.42,
      mouthCy + dropPx + mouthW * 0.06
    );
    ctx.stroke();

    ctx.fillStyle = rgbStr(shadowRgb, 0.2 * jaw);
    ctx.beginPath();
    ctx.arc(mouthCx - cavityHalfW * 0.95, mouthCy + dropPx * 0.14, mouthW * 0.052, 0, Math.PI * 2);
    ctx.arc(mouthCx + cavityHalfW * 0.95, mouthCy + dropPx * 0.14, mouthW * 0.052, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 3. Expressive Eyebrow Lift & Micro-Expression
  const browAmount = clamp(anim.browRaise + (anim.emotion === 'enthusiastic' ? 0.14 : 0), 0, 1);
  if (browAmount > 0.06) {
    const liftPx = clamp(browAmount * dh * 0.011, 0, 6);
    for (const brow of [landmarks.leftEyebrow, landmarks.rightEyebrow]) {
      const bx = mapX(brow.x);
      const by = mapY(brow.y);
      const bw = Math.max(14, brow.width * iw * scaleX * 1.18);
      const bh = Math.max(7, bw * 0.3);

      const srcX = sx + ((bx - bw * 0.5 - dx) / dw) * sw;
      const srcY = sy + ((by - bh * 0.5 - dy) / dh) * sh;
      const srcW = (bw / dw) * sw;
      const srcH = (bh / dh) * sh;

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(bx, by - liftPx, bw * 0.5, bh * 0.5, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(image, srcX, srcY, srcW, srcH, bx - bw * 0.5, by - bh * 0.5 - liftPx, bw, bh);
      ctx.restore();
    }
  }

  // 4. Subtle Eye Catchlight & Natural Asymmetric Blinking
  for (const eye of [landmarks.leftEye, landmarks.rightEye]) {
    const ex = mapX(eye.x);
    const ey = mapY(eye.y);
    const ew = Math.max(12, eye.width * iw * scaleX * 1.14);
    const eh = Math.max(5, eye.height * ih * scaleY * 1.4);

    if (blink < 0.35) {
      const saccadeX = gazeX * ew * 0.12 + Math.sin(t * 0.9) * ew * 0.03;
      ctx.fillStyle = `rgba(255, 255, 255, ${0.26 * (1 - blink)})`;
      ctx.beginPath();
      ctx.arc(ex + saccadeX + ew * 0.08, ey - eh * 0.1, Math.max(1.1, ew * 0.045), 0, Math.PI * 2);
      ctx.fill();
    }

    if (blink > 0.025) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ex, ey, ew * 0.56, eh * 0.64, 0, 0, Math.PI * 2);
      ctx.clip();

      const lidHeight = eh * 1.28 * blink;
      const lidGrad = ctx.createLinearGradient(0, ey - eh * 0.66, 0, ey - eh * 0.66 + lidHeight);
      lidGrad.addColorStop(0, rgbStr(skinRgb, 0.97));
      lidGrad.addColorStop(0.72, rgbStr(skinRgb, 0.94));
      lidGrad.addColorStop(1, rgbStr(shadowRgb, 0.76));

      ctx.fillStyle = lidGrad;
      ctx.fillRect(ex - ew * 0.62, ey - eh * 0.72, ew * 1.24, lidHeight);

      ctx.strokeStyle = `rgba(34, 22, 18, ${0.62 * blink})`;
      ctx.lineWidth = Math.max(1.2, eh * 0.15);
      ctx.beginPath();
      const lashY = ey - eh * 0.62 + lidHeight;
      ctx.moveTo(ex - ew * 0.48, lashY - eh * 0.08);
      ctx.quadraticCurveTo(ex, lashY + eh * 0.15, ex + ew * 0.48, lashY - eh * 0.08);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5. Optional Gemini Vision Landmark Diagnostic Overlay
  if (anim.showLandmarkOverlay) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.lineWidth = 1.5;

    const fx = mapX(landmarks.faceBox.x);
    const fy = mapY(landmarks.faceBox.y);
    const fw = landmarks.faceBox.width * iw * scaleX;
    const fh = landmarks.faceBox.height * ih * scaleY;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(fx, fy, fw, fh);
    ctx.setLineDash([]);

    for (const eye of [landmarks.leftEye, landmarks.rightEye]) {
      const ex = mapX(eye.x);
      const ey = mapY(eye.y);
      ctx.beginPath();
      ctx.ellipse(
        ex,
        ey,
        eye.width * iw * scaleX * 0.5,
        eye.height * ih * scaleY * 0.5,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(52, 211, 153, 0.95)';
    ctx.beginPath();
    ctx.ellipse(
      mouthCx,
      mouthCy + dropPx * 0.45,
      mouthW * 0.52,
      Math.max(5, dropPx * 0.65 + 5),
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(mouthCx, chinY + dropPx * 0.75, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/**
 * Draws the animated talking presenter portrait inside a rectangular/rounded portrait box.
 */
export function drawAnimatedPresenter(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  landmarks: FaceLandmarks,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  anim: SpeechAnimationState,
  borderRadius = 16
) {
  if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) {
    return;
  }

  const iw = image.naturalWidth;
  const ih = image.naturalHeight;
  const targetAspect = dw / dh;
  const imgAspect = iw / ih;

  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;

  if (imgAspect > targetAspect) {
    sw = ih * targetAspect;
    const faceCenterX = landmarks.mouthCenter.x * iw;
    sx = clamp(faceCenterX - sw / 2, 0, iw - sw);
  } else {
    sh = iw / targetAspect;
    const idealFaceY = (landmarks.leftEye.y + landmarks.mouthCenter.y) * 0.5 * ih;
    sy = clamp(idealFaceY - sh * 0.39, 0, ih - sh);
  }

  const t = anim.timeSec;
  const energy = clamp(anim.energy, 0, 1);
  const emotionBoost = anim.emotion === 'enthusiastic' || anim.emotion === 'urgent' ? 1.35 : 1.0;
  const breathScale = 1.032 + Math.sin(t * 1.45) * 0.005 + energy * 0.009;
  const headTiltRad =
    (Math.sin(t * 0.85) * 0.014 + Math.sin(t * 2.3) * 0.011 * energy) * emotionBoost;
  const headSwayX = Math.sin(t * 0.68) * dw * 0.007;
  const headNodY =
    Math.cos(t * 1.15) * dh * 0.0045 +
    (anim.isSpeaking ? Math.sin(t * 5.6) * energy * dh * 0.007 : 0);

  ctx.save();
  if (borderRadius > 0) {
    ctx.beginPath();
    ctx.roundRect(dx, dy, dw, dh, borderRadius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(dx, dy, dw, dh);
    ctx.clip();
  }

  const pivotX = dx + dw * 0.5;
  const pivotY = dy + dh * 0.78;
  ctx.translate(pivotX + headSwayX, pivotY + headNodY);
  ctx.rotate(headTiltRad);
  ctx.scale(breathScale, breathScale);
  ctx.translate(-pivotX, -pivotY);

  renderFaceCore(ctx, image, landmarks, sx, sy, sw, sh, dx, dy, dw, dh, anim);

  const vig = ctx.createRadialGradient(
    dx + dw * 0.5,
    dy + dh * 0.42,
    Math.min(dw, dh) * 0.34,
    dx + dw * 0.5,
    dy + dh * 0.5,
    Math.max(dw, dh) * 0.72
  );
  vig.addColorStop(0, 'rgba(255,255,255,0)');
  vig.addColorStop(1, 'rgba(10,15,26,0.22)');
  ctx.fillStyle = vig;
  ctx.fillRect(dx, dy, dw, dh);

  ctx.restore();
}

/**
 * Renders the user's attached face & hair/hat as an anatomically proportioned, border-matted,
 * edge-defringed, chin-anchored animated head that fuses photorealistically onto the full-body
 * human presenter with zero background halo and matched studio lighting!
 *
 * `chinAnchorX`, `chinAnchorY`: exact pixel position where the presenter's chin rests above the neck.
 * `targetFaceW`: exact anatomical face width (ear-to-ear) scaled cleanly to the body's shoulder width!
 */
export function drawFeatheredAnimatedHead(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  landmarks: FaceLandmarks,
  chinAnchorX: number,
  chinAnchorY: number,
  targetFaceW: number,
  targetFaceH: number,
  anim: SpeechAnimationState
) {
  if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) {
    return;
  }

  const iw = image.naturalWidth;
  const ih = image.naturalHeight;

  // Generous crop around the entire head + hair/hat crown + ears so hats/tall hair are NEVER clipped!
  const fcx = (landmarks.faceBox.x + landmarks.faceBox.width * 0.5) * iw;
  const fcy = (landmarks.faceBox.y + landmarks.faceBox.height * 0.45) * ih;
  const cropW = clamp(landmarks.faceBox.width * iw * 1.9, iw * 0.35, iw);
  const cropH = clamp(landmarks.faceBox.height * ih * 1.95, ih * 0.4, ih);
  const sx = clamp(fcx - cropW * 0.5, 0, iw - cropW);
  const sy = clamp(fcy - cropH * 0.58, 0, ih - cropH);

  // Fixed high-res offscreen buffer so the cached portrait matte stays 100% cache-hit across every frame!
  const bufW = 220;
  const bufH = 248;
  const matte = getCachedPortraitMatte(image, landmarks, sx, sy, cropW, cropH, bufW, bufH);

  const buf = getHeadMaskCanvas(bufW, bufH);
  const bctx = buf.getContext('2d', { willReadFrequently: true });
  if (!bctx) return;

  bctx.clearRect(0, 0, bufW, bufH);
  renderFaceCore(bctx, image, landmarks, sx, sy, cropW, cropH, 0, 0, bufW, bufH, anim);

  // Apply the cached studio-grade border-matted alpha + edge defringing + unified scene exposure
  if (matte) {
    try {
      const imgData = bctx.getImageData(0, 0, bufW, bufH);
      const d = imgData.data;
      const { alpha, defringeR, defringeG, defringeB } = matte;
      const exp = clamp(anim.sceneExposure ?? 0.93, 0.72, 1.15);

      for (let i = 0; i < alpha.length; i++) {
        const a = alpha[i];
        const off = i * 4;
        if (a <= 0.004) {
          d[off + 3] = 0;
          continue;
        }
        let r = d[off];
        let g = d[off + 1];
        let b = d[off + 2];

        // Defringe semi-transparent boundary pixels to eliminate any light background halo!
        if (a < 0.92) {
          const mix = clamp((0.92 - a) * 1.1, 0, 0.85);
          r = r * (1 - mix) + defringeR[i] * mix;
          g = g * (1 - mix) + defringeG[i] * mix;
          b = b * (1 - mix) + defringeB[i] * mix;
        }

        // Subtle unified studio exposure & filmic curve so face integrates into the studio scene lighting
        d[off] = clamp(Math.round(r * exp), 0, 255);
        d[off + 1] = clamp(Math.round(g * exp), 0, 255);
        d[off + 2] = clamp(Math.round(b * exp), 0, 255);
        d[off + 3] = Math.round(d[off + 3] * a);
      }
      bctx.putImageData(imgData, 0, 0);
    } catch {
      // Safe fallback
    }
  }

  // Subtle 3D studio key-light / shadow-side modeling + VR rim-light wrap inside the matted silhouette
  const rimDir = anim.vrRimSide ?? 1;
  bctx.save();
  bctx.globalCompositeOperation = 'source-atop';

  // Gentle studio directional shading across the head (slightly darker on side away from key light)
  const modelGrad = bctx.createLinearGradient(
    rimDir > 0 ? 0 : bufW,
    bufH * 0.3,
    rimDir > 0 ? bufW : 0,
    bufH * 0.65
  );
  modelGrad.addColorStop(0, 'rgba(6, 12, 24, 0.22)');
  modelGrad.addColorStop(0.45, 'rgba(6, 12, 24, 0.03)');
  modelGrad.addColorStop(1, 'rgba(255, 255, 255, 0.03)');
  bctx.fillStyle = modelGrad;
  bctx.fillRect(0, 0, bufW, bufH);

  // Subtle ambient VR rim light along edge facing the holographic content
  if (anim.vrRimHex) {
    const rimRgb = parseHexToRgb(anim.vrRimHex, [59, 130, 246]);
    const rimGrad = bctx.createLinearGradient(
      rimDir > 0 ? bufW * 0.62 : bufW * 0.38,
      bufH * 0.2,
      rimDir > 0 ? bufW * 0.95 : bufW * 0.05,
      bufH * 0.72
    );
    rimGrad.addColorStop(0, rgbStr(rimRgb, 0));
    rimGrad.addColorStop(0.7, rgbStr(rimRgb, 0.05));
    rimGrad.addColorStop(1, rgbStr(rimRgb, 0.22));
    bctx.fillStyle = rimGrad;
    bctx.fillRect(0, 0, bufW, bufH);
  }
  bctx.restore();

  // EXACT ANATOMICAL SCALING & CHIN ANCHORING:
  // Measure how large the actual faceBox is inside the buffer, and scale the buffer so the face
  // renders at the exact realistic human face width/height on the shoulders, with chin locked cleanly!
  const faceWInBuf = (landmarks.faceBox.width * iw * bufW) / cropW;
  const faceHInBuf = (landmarks.faceBox.height * ih * bufH) / cropH;
  const faceCxInBuf = ((fcx - sx) / cropW) * bufW;
  const chinYInBuf = ((landmarks.chinY * ih - sy) / cropH) * bufH;

  // Use isotropic average scale so the user's face is NEVER stretched or squished!
  const scaleW = targetFaceW / Math.max(20, faceWInBuf);
  const scaleH = targetFaceH / Math.max(20, faceHInBuf);
  const isoScale = scaleW * 0.58 + scaleH * 0.42;

  const drawBufW = bufW * isoScale;
  const drawBufH = bufH * isoScale;
  const chinOffsetX = faceCxInBuf * isoScale;
  const chinOffsetY = chinYInBuf * isoScale;

  const yaw = clamp(anim.headYaw ?? 0, -1, 1);
  const yawScaleX = 1 - Math.abs(yaw) * 0.055;
  const yawShiftX = yaw * targetFaceW * 0.045;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(chinAnchorX + yawShiftX, chinAnchorY);
  ctx.scale(yawScaleX, 1);
  ctx.drawImage(buf, -chinOffsetX, -chinOffsetY, drawBufW, drawBufH);
  ctx.restore();
}
