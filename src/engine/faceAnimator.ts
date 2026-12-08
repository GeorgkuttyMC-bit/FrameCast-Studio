import { FaceLandmarks } from '../types/studio';

export interface SpeechAnimationState {
  timeSec: number;
  jawOpen: number; // 0..1 (open vowel F1)
  mouthWide: number; // 0..1 (lip spread F2: ee / ae)
  lipRound?: number; // 0..1 (lip round: oo / oh)
  energy: number; // 0..1 (overall RMS vocal energy)
  browRaise: number; // 0..1 (eyebrow emphasis lift)
  gazeOffsetX?: number; // -1..1 subtle eye/head look toward content stage
  isSpeaking: boolean;
  emotion: 'confident' | 'enthusiastic' | 'thoughtful' | 'urgent' | 'warm';
  showLandmarkOverlay?: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function computeBlinkFactor(timeSec: number): number {
  const cycle = 3.35;
  const phase = timeSec % cycle;
  const blinkStart = 2.55;
  const blinkDuration = 0.18;
  if (phase >= blinkStart && phase <= blinkStart + blinkDuration) {
    const u = (phase - blinkStart) / blinkDuration;
    // Fast close (first 38%), gentle open (remaining 62%)
    return u < 0.38 ? Math.sin((u / 0.38) * (Math.PI / 2)) : Math.cos(((u - 0.38) / 0.62) * (Math.PI / 2));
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

// Reusable offscreen buffer for feathered head extraction (zero GC churn per frame)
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

/**
 * Core realistic talking-face renderer supporting multi-viseme audio formant articulation,
 * 28-column elastic chin/jaw mesh deformation, cheek warmth, eyebrow emphasis, gaze glints,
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
  const energy = clamp(anim.energy, 0, 1);
  const blink = computeBlinkFactor(t);
  const gazeX = clamp(anim.gazeOffsetX ?? 0, -1, 1);

  const skinRgb = parseHexToRgb(landmarks.skinToneHex, [214, 174, 150]);
  const lipRgb = parseHexToRgb(landmarks.lipToneHex, [178, 108, 105]);
  const shadowRgb = parseHexToRgb(landmarks.shadowToneHex, [112, 78, 66]);

  // 1. Base crisp portrait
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
    // Shape mouth opening dynamically based on formant profile (wide EE vs rounded OO vs open AH)
    const widthFactor = clamp(0.41 + wide * 0.14 - round * 0.13, 0.27, 0.54);
    const cavityHalfW = mouthW * widthFactor;
    const cavityTopY = mouthCy - mouthW * 0.028;
    const cavityH = Math.max(1.8, dropPx * (1.02 + round * 0.14) + mouthW * 0.038);

    // 2A. Inner oral cavity with anatomical depth, upper teeth & warm tongue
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

    // Subtle upper teeth visible on open vowels & wide fricatives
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

    // Subtle tongue highlight at lower back of cavity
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

    // 2B. 28-column sub-pixel elastic chin & lower-lip warp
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
      const normDistX = (colCenterX - mouthCx) / regionHalfW; // -1..1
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

    // 2C. Upper-lip micro-lift & lower-lip natural sheen + corner dimple shading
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

    // Soft highlight glint on lower lip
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

    // Mouth corner micro-shadow & subtle cheek warmth when smiling/speaking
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

    // Subtle shifting studio eye catchlight (gives lifelike gaze awareness toward content)
    if (blink < 0.35) {
      const saccadeX = gazeX * ew * 0.12 + Math.sin(t * 0.9) * ew * 0.03;
      ctx.fillStyle = `rgba(255, 255, 255, ${0.28 * (1 - blink)})`;
      ctx.beginPath();
      ctx.arc(ex + saccadeX + ew * 0.08, ey - eh * 0.1, Math.max(1.1, ew * 0.048), 0, Math.PI * 2);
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

  // Subtle studio vignette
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
 * Renders the user's attached face & hair as a softly feathered, background-free animated head
 * with smart background-matte suppression so it fuses seamlessly onto the photorealistic AI human body!
 */
export function drawFeatheredAnimatedHead(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  landmarks: FaceLandmarks,
  headCenterX: number,
  headCenterY: number,
  headWidth: number,
  headHeight: number,
  anim: SpeechAnimationState
) {
  if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) {
    return;
  }

  const iw = image.naturalWidth;
  const ih = image.naturalHeight;

  // Crop snugly around face + hair crown + upper neck for clean human-scale mounting
  const fcx = (landmarks.faceBox.x + landmarks.faceBox.width * 0.5) * iw;
  const fcy = (landmarks.faceBox.y + landmarks.faceBox.height * 0.46) * ih;
  const cropW = clamp(landmarks.faceBox.width * iw * 1.56, iw * 0.32, iw);
  const cropH = clamp(landmarks.faceBox.height * ih * 1.48, ih * 0.36, ih);
  const sx = clamp(fcx - cropW * 0.5, 0, iw - cropW);
  const sy = clamp(fcy - cropH * 0.52, 0, ih - cropH);

  const bufW = Math.max(112, Math.round(headWidth * 1.65));
  const bufH = Math.max(128, Math.round(headHeight * 1.65));
  const buf = getHeadMaskCanvas(bufW, bufH);
  const bctx = buf.getContext('2d', { willReadFrequently: true });
  if (!bctx) return;

  bctx.clearRect(0, 0, bufW, bufH);
  renderFaceCore(bctx, image, landmarks, sx, sy, cropW, cropH, 0, 0, bufW, bufH, anim);

  // Intelligent background suppression outside the central facial ellipse + feathered alpha edge
  try {
    const imgData = bctx.getImageData(0, 0, bufW, bufH);
    const d = imgData.data;

    // Sample average background RGB from top-left and top-right margins of the head crop
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let samples = 0;
    const sampleCoords: [number, number][] = [
      [3, 3],
      [bufW - 4, 3],
      [3, Math.floor(bufH * 0.25)],
      [bufW - 4, Math.floor(bufH * 0.25)],
      [3, Math.floor(bufH * 0.55)],
      [bufW - 4, Math.floor(bufH * 0.55)],
    ];
    for (const [px, py] of sampleCoords) {
      const idx = (py * bufW + px) * 4;
      bgR += d[idx];
      bgG += d[idx + 1];
      bgB += d[idx + 2];
      samples++;
    }
    bgR /= samples;
    bgG /= samples;
    bgB /= samples;

    const hintBg = parseHexToRgb(landmarks.backgroundToneHex, [bgR, bgG, bgB]);
    const cx = bufW * 0.5;
    const cy = bufH * 0.49;
    const rx = bufW * 0.44;
    const ry = bufH * 0.47;

    for (let y = 0; y < bufH; y++) {
      const ny = (y - cy) / ry;
      for (let x = 0; x < bufW; x++) {
        const nx = (x - cx) / rx;
        // Slightly taper bottom chin/neck area inward to follow natural jaw/neck silhouette
        const jawTaper = ny > 0.35 ? 1 + (ny - 0.35) * 0.48 : 1;
        const dist = Math.hypot(nx * jawTaper, ny);
        const idx = (y * bufW + x) * 4;

        if (dist >= 1.0) {
          d[idx + 3] = 0;
          continue;
        }

        // Smooth outer oval feathering
        let alpha = dist < 0.72 ? 1 : 1 - (dist - 0.72) / 0.28;

        // Outside the protected core face/hair oval, dissolve pixels close to the photo's backdrop color
        if (dist > 0.52) {
          const r = d[idx];
          const g = d[idx + 1];
          const b = d[idx + 2];
          const dCorner = Math.hypot(r - bgR, g - bgG, b - bgB);
          const dHint = Math.hypot(r - hintBg[0], g - hintBg[1], b - hintBg[2]);
          const bgDist = Math.min(dCorner, dHint);
          if (bgDist < 54) {
            const bgFactor = clamp((bgDist - 18) / 36, 0, 1);
            const ringWeight = clamp((dist - 0.52) / 0.26, 0, 1);
            alpha *= 1 - ringWeight * (1 - bgFactor);
          }
        }

        // Soft chin/neck bottom blend onto the photorealistic human collar
        if (ny > 0.68) {
          const bottomFade = clamp(1 - (ny - 0.68) / 0.3, 0, 1);
          alpha *= bottomFade;
        }

        d[idx + 3] = Math.round(d[idx + 3] * clamp(alpha, 0, 1));
      }
    }
    bctx.putImageData(imgData, 0, 0);
  } catch {
    // Fallback to clean radial alpha mask if canvas pixel access is unavailable
    bctx.save();
    bctx.globalCompositeOperation = 'destination-in';
    const cx = bufW * 0.5;
    const cy = bufH * 0.49;
    bctx.translate(cx, cy);
    bctx.scale(1, bufH / bufW);
    const maskR = bufW * 0.44;
    const maskGrad = bctx.createRadialGradient(0, 0, maskR * 0.62, 0, 0, maskR);
    maskGrad.addColorStop(0, 'rgba(0,0,0,1)');
    maskGrad.addColorStop(0.76, 'rgba(0,0,0,0.95)');
    maskGrad.addColorStop(1, 'rgba(0,0,0,0)');
    bctx.fillStyle = maskGrad;
    bctx.beginPath();
    bctx.arc(0, 0, maskR, 0, Math.PI * 2);
    bctx.fill();
    bctx.restore();
  }

  // Draw feathered photorealistic animated head onto the main canvas
  ctx.save();
  ctx.drawImage(
    buf,
    headCenterX - headWidth * 0.72,
    headCenterY - headHeight * 0.72,
    headWidth * 1.44,
    headHeight * 1.44
  );
  ctx.restore();
}
