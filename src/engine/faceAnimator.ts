import { FaceLandmarks } from '../types/studio';

export interface SpeechAnimationState {
  timeSec: number;
  jawOpen: number; // 0..1
  mouthWide: number; // 0..1
  energy: number; // 0..1
  browRaise: number; // 0..1
  isSpeaking: boolean;
  emotion: 'confident' | 'enthusiastic' | 'thoughtful' | 'urgent' | 'warm';
  showLandmarkOverlay?: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function computeBlinkFactor(timeSec: number): number {
  // Natural irregular blink cadence every ~3.4s with occasional double-blink
  const cycle = 3.45;
  const phase = timeSec % cycle;
  const blinkStart = 2.65;
  const blinkDuration = 0.19;
  if (phase >= blinkStart && phase <= blinkStart + blinkDuration) {
    const u = (phase - blinkStart) / blinkDuration;
    return Math.sin(u * Math.PI);
  }
  // Subtle second blink every 3rd cycle
  const cycleIdx = Math.floor(timeSec / cycle);
  if (cycleIdx % 3 === 1) {
    const secondStart = 2.94;
    if (phase >= secondStart && phase <= secondStart + 0.16) {
      const u = (phase - secondStart) / 0.16;
      return Math.sin(u * Math.PI) * 0.9;
    }
  }
  return 0;
}

function parseHexToRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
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

function rgbStr(rgb: [number, number, number], alpha = 1): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Draws an animated talking presenter portrait onto the target Canvas2D context
 * inside the destination rectangle (dx, dy, dw, dh) using Gemini Vision landmarks.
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

  // Compute cover-fit crop centered cleanly around the detected face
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
    // Keep face slightly above vertical center (rule of thirds broadcast framing)
    const idealFaceY = (landmarks.leftEye.y + landmarks.mouthCenter.y) * 0.5 * ih;
    sy = clamp(idealFaceY - sh * 0.39, 0, ih - sh);
  }

  // Map normalized image landmark (nx, ny) -> local canvas coordinates inside (dx, dy, dw, dh)
  const mapX = (nx: number) => dx + ((nx * iw - sx) / sw) * dw;
  const mapY = (ny: number) => dy + ((ny * ih - sy) / sh) * dh;
  const scaleX = dw / sw;
  const scaleY = dh / sh;

  const t = anim.timeSec;
  const jaw = clamp(anim.jawOpen, 0, 1);
  const wide = clamp(anim.mouthWide, 0, 1);
  const energy = clamp(anim.energy, 0, 1);
  const blink = computeBlinkFactor(t);

  // Subtle broadcast camera & organic head breathing / emphasis motion
  const emotionBoost = anim.emotion === 'enthusiastic' || anim.emotion === 'urgent' ? 1.35 : 1.0;
  const breathScale = 1.028 + Math.sin(t * 1.45) * 0.0045 + energy * 0.008;
  const headTiltRad =
    (Math.sin(t * 0.85) * 0.011 + Math.sin(t * 2.1) * 0.008 * energy) * emotionBoost;
  const headSwayX = Math.sin(t * 0.65) * dw * 0.006;
  const headNodY =
    Math.cos(t * 1.1) * dh * 0.004 + (anim.isSpeaking ? Math.sin(t * 5.2) * energy * dh * 0.0055 : 0);

  const skinRgb = parseHexToRgb(landmarks.skinToneHex, [214, 174, 150]);
  const lipRgb = parseHexToRgb(landmarks.lipToneHex, [178, 108, 105]);
  const shadowRgb = parseHexToRgb(landmarks.shadowToneHex, [112, 78, 66]);

  ctx.save();

  // Clip to rounded studio portrait frame
  if (borderRadius > 0) {
    ctx.beginPath();
    ctx.roundRect(dx, dy, dw, dh, borderRadius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(dx, dy, dw, dh);
    ctx.clip();
  }

  // Apply organic head transform around the neck/shoulders pivot
  const pivotX = dx + dw * 0.5;
  const pivotY = dy + dh * 0.78;
  ctx.translate(pivotX + headSwayX, pivotY + headNodY);
  ctx.rotate(headTiltRad);
  ctx.scale(breathScale, breathScale);
  ctx.translate(-pivotX, -pivotY);

  // 1. Draw base crisp portrait
  ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);

  // 2. Real-time Audio-Driven Jaw & Lower-Lip Articulation via Feathered Vertical Mesh Strips
  const mouthCx = mapX(landmarks.mouthCenter.x);
  const mouthCy = mapY(landmarks.mouthCenter.y);
  const mouthW = Math.max(dw * 0.08, landmarks.mouthWidth * iw * scaleX);
  const chinY = mapY(landmarks.chinY);
  const jawHeight = Math.max(dh * 0.075, chinY - mouthCy + dh * 0.025);

  // Maximum jaw drop proportional to face size
  const maxDropPx = clamp(jawHeight * 0.32, 6, dh * 0.052);
  const dropPx = jaw * maxDropPx;

  if (dropPx > 0.6) {
    // Draw anatomical inner mouth cavity smoothly behind the displaced lower lip
    const cavityHalfW = mouthW * (0.42 + wide * 0.1);
    const cavityTopY = mouthCy - mouthW * 0.03;
    const cavityH = Math.max(2, dropPx * 0.98 + mouthW * 0.05);

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(mouthCx, cavityTopY + cavityH * 0.44, cavityHalfW, cavityH * 0.56, 0, 0, Math.PI * 2);
    ctx.clip();

    // Rich dark inner oral gradient
    const mouthGrad = ctx.createRadialGradient(
      mouthCx,
      cavityTopY + cavityH * 0.28,
      cavityHalfW * 0.1,
      mouthCx,
      cavityTopY + cavityH * 0.5,
      cavityHalfW * 1.15
    );
    mouthGrad.addColorStop(0, '#361217');
    mouthGrad.addColorStop(0.6, '#210a0d');
    mouthGrad.addColorStop(1, '#120507');
    ctx.fillStyle = mouthGrad;
    ctx.fillRect(mouthCx - cavityHalfW - 2, cavityTopY - 2, cavityHalfW * 2 + 4, cavityH + 4);

    // Subtle upper teeth highlight visible during open vowel articulation
    if (jaw > 0.24) {
      const teethAlpha = clamp((jaw - 0.22) * 1.15, 0, 0.72);
      const teethH = Math.min(cavityH * 0.34, mouthW * 0.11);
      const teethGrad = ctx.createLinearGradient(0, cavityTopY, 0, cavityTopY + teethH);
      teethGrad.addColorStop(0, `rgba(246, 243, 238, ${teethAlpha * 0.92})`);
      teethGrad.addColorStop(1, `rgba(220, 212, 204, ${teethAlpha * 0.55})`);
      ctx.fillStyle = teethGrad;
      ctx.beginPath();
      ctx.ellipse(
        mouthCx,
        cavityTopY + teethH * 0.48,
        cavityHalfW * 0.74,
        teethH * 0.62,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    // Subtle tongue warmth near bottom of open mouth
    if (jaw > 0.38) {
      ctx.fillStyle = `rgba(148, 72, 76, ${clamp((jaw - 0.35) * 0.6, 0, 0.38)})`;
      ctx.beginPath();
      ctx.ellipse(
        mouthCx,
        cavityTopY + cavityH * 0.85,
        cavityHalfW * 0.52,
        cavityH * 0.28,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.restore();

    // Displace the lower lip & chin region downward in smooth horizontal mesh columns
    // so the presenter's actual photo chin/beard/lip texture moves organically!
    const regionHalfW = mouthW * 1.15;
    const regionLeft = clamp(mouthCx - regionHalfW, dx, dx + dw);
    const regionRight = clamp(mouthCx + regionHalfW, dx, dx + dw);
    const regionTop = mouthCy + 1;
    const regionBottom = clamp(chinY + jawHeight * 0.42, regionTop + 8, dy + dh);
    const regionH = regionBottom - regionTop;

    const cols = 18;
    const colW = (regionRight - regionLeft) / cols;

    for (let c = 0; c < cols; c++) {
      const cxDest = regionLeft + c * colW;
      const colCenterX = cxDest + colW * 0.5;
      const normDistX = (colCenterX - mouthCx) / regionHalfW; // -1..1
      // Smooth cosine bell falloff from center of chin to outer jaw edges
      const weightX = Math.pow(Math.cos(clamp(normDistX, -1, 1) * (Math.PI / 2)), 1.35);
      const colDrop = dropPx * weightX;

      if (colDrop < 0.25) continue;

      const srcColX = sx + ((cxDest - dx) / dw) * sw;
      const srcColW = (colW / dw) * sw;
      const srcTopY = sy + ((regionTop - dy) / dh) * sh;
      const srcRegionH = (regionH / dh) * sh;

      // Slightly compress lower neck band so displaced chin blends seamlessly into neck
      const destH = Math.max(4, regionH - colDrop * 0.28);

      ctx.drawImage(
        image,
        srcColX,
        srcTopY,
        srcColW + 0.5,
        srcRegionH,
        cxDest,
        regionTop + colDrop,
        colW + 0.6,
        destH
      );
    }

    // Soft upper & lower lip contour shading for natural blending
    ctx.save();
    ctx.strokeStyle = rgbStr(lipRgb, 0.28 * jaw);
    ctx.lineWidth = Math.max(1.2, mouthW * 0.025);
    ctx.beginPath();
    ctx.moveTo(mouthCx - cavityHalfW * 0.95, mouthCy + 0.5);
    ctx.quadraticCurveTo(mouthCx, mouthCy - mouthW * 0.04 * jaw, mouthCx + cavityHalfW * 0.95, mouthCy + 0.5);
    ctx.stroke();

    // Subtle mouth-corner dimple shadow when speaking
    ctx.fillStyle = rgbStr(shadowRgb, 0.22 * jaw);
    ctx.beginPath();
    ctx.arc(mouthCx - cavityHalfW * 0.92, mouthCy + dropPx * 0.16, mouthW * 0.055, 0, Math.PI * 2);
    ctx.arc(mouthCx + cavityHalfW * 0.92, mouthCy + dropPx * 0.16, mouthW * 0.055, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 3. Subtle Eyebrow Expressive Lift on Vocal Emphasis
  if (anim.browRaise > 0.08) {
    const liftPx = clamp(anim.browRaise * dh * 0.0085, 0, 5);
    const brows = [landmarks.leftEyebrow, landmarks.rightEyebrow];
    for (const brow of brows) {
      const bx = mapX(brow.x);
      const by = mapY(brow.y);
      const bw = Math.max(16, brow.width * iw * scaleX * 1.15);
      const bh = Math.max(8, bw * 0.28);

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

  // 4. Natural Feathered Eyelid Blinking over Gemini Vision Eye Landmarks
  if (blink > 0.03) {
    const eyes = [landmarks.leftEye, landmarks.rightEye];
    for (const eye of eyes) {
      const ex = mapX(eye.x);
      const ey = mapY(eye.y);
      const ew = Math.max(14, eye.width * iw * scaleX * 1.12);
      const eh = Math.max(6, eye.height * iw * scaleY * 1.38);

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ex, ey, ew * 0.55, eh * 0.62, 0, 0, Math.PI * 2);
      ctx.clip();

      const lidHeight = eh * 1.25 * blink;
      const lidGrad = ctx.createLinearGradient(0, ey - eh * 0.65, 0, ey - eh * 0.65 + lidHeight);
      lidGrad.addColorStop(0, rgbStr(skinRgb, 0.96));
      lidGrad.addColorStop(0.72, rgbStr(skinRgb, 0.93));
      lidGrad.addColorStop(1, rgbStr(shadowRgb, 0.72));

      ctx.fillStyle = lidGrad;
      ctx.fillRect(ex - ew * 0.6, ey - eh * 0.7, ew * 1.2, lidHeight);

      // Soft curved lash line along bottom edge of descending eyelid
      ctx.strokeStyle = `rgba(38, 26, 22, ${0.58 * blink})`;
      ctx.lineWidth = Math.max(1.2, eh * 0.14);
      ctx.beginPath();
      const lashY = ey - eh * 0.62 + lidHeight;
      ctx.moveTo(ex - ew * 0.48, lashY - eh * 0.08);
      ctx.quadraticCurveTo(ex, lashY + eh * 0.14, ex + ew * 0.48, lashY - eh * 0.08);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5. Subtle Dynamic Studio Key-Light Sheen & Vignette for Broadcast Polish
  const vig = ctx.createRadialGradient(
    dx + dw * 0.5,
    dy + dh * 0.42,
    Math.min(dw, dh) * 0.34,
    dx + dw * 0.5,
    dy + dh * 0.5,
    Math.max(dw, dh) * 0.72
  );
  vig.addColorStop(0, 'rgba(255,255,255,0)');
  vig.addColorStop(1, 'rgba(10,15,26,0.24)');
  ctx.fillStyle = vig;
  ctx.fillRect(dx, dy, dw, dh);

  // 6. Optional Gemini Vision Landmark Diagnostic Overlay
  if (anim.showLandmarkOverlay) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.lineWidth = 1.5;

    // Face bounding box
    const fx = mapX(landmarks.faceBox.x);
    const fy = mapY(landmarks.faceBox.y);
    const fw = landmarks.faceBox.width * iw * scaleX;
    const fh = landmarks.faceBox.height * ih * scaleY;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(fx, fy, fw, fh);
    ctx.setLineDash([]);

    // Eyes
    for (const eye of [landmarks.leftEye, landmarks.rightEye]) {
      const ex = mapX(eye.x);
      const ey = mapY(eye.y);
      ctx.beginPath();
      ctx.ellipse(
        ex,
        ey,
        (eye.width * iw * scaleX) * 0.5,
        (eye.height * ih * scaleY) * 0.5,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }

    // Mouth articulation anchor
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.95)';
    ctx.beginPath();
    ctx.ellipse(
      mouthCx,
      mouthCy + dropPx * 0.45,
      mouthW * 0.52,
      Math.max(6, dropPx * 0.65 + 6),
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();

    // Chin anchor dot
    ctx.beginPath();
    ctx.arc(mouthCx, chinY + dropPx * 0.75, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}
