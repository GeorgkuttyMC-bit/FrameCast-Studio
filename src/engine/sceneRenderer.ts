import {
  BRollTheme,
  CameraMotionType,
  CinemaColorGrade,
  CinemaOverlayStyle,
  StoryboardScene,
} from '../types/studio';

export interface RenderFrameParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  scene: StoryboardScene;
  totalScenes: number;
  projectTitle: string;
  sceneElapsedSec: number;
  sceneDurationSec: number;
  showSubtitles: boolean;
  bRollVideo?: HTMLVideoElement | null;
  bRollImage?: HTMLImageElement | null;
  secondaryImage?: HTMLImageElement | null;
  tertiaryImage?: HTMLImageElement | null;
}

const FONT_STACK =
  '"DM Sans", "Noto Sans Malayalam", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length >= maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        let clipped = rest;
        while (clipped.length > 4 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped.length < rest.length ? `${clipped}…` : clipped);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines;
}

function getActiveCaptionChunk(
  narration: string,
  progress: number,
  isNarrowFrame: boolean
): string {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const chunkSize = isNarrowFrame ? 7 : 11;
  const totalChunks = Math.max(1, Math.ceil(words.length / chunkSize));
  const idx = clamp(Math.floor(progress * totalChunks), 0, totalChunks - 1);
  return words.slice(idx * chunkSize, (idx + 1) * chunkSize).join(' ');
}

function drawCoverWithCameraMotion(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  width: number,
  height: number,
  progress: number,
  motion: CameraMotionType,
  isVideo: boolean,
  alpha = 1
) {
  if (srcW <= 0 || srcH <= 0 || alpha <= 0.001) return;

  const p = clamp(progress, 0, 1);
  const smoothP = easeInOutCubic(p);

  // Subtle stabilized cinema zoom & pan (smaller zoom on live video so footage remains crisp)
  const baseZoom = isVideo ? 1.03 : 1.09;
  const extraZoom = isVideo ? 0.045 : 0.09;

  let zoom = baseZoom + extraZoom * smoothP;
  let panX = 0;
  let panY = 0;

  switch (motion) {
    case 'dolly-in':
      zoom = baseZoom + extraZoom * 1.15 * smoothP;
      panX = (smoothP - 0.5) * 0.015;
      panY = -0.01 * smoothP;
      break;
    case 'pan-right':
      zoom = baseZoom + extraZoom * 0.65;
      panX = -0.042 + 0.084 * smoothP;
      panY = (smoothP - 0.5) * 0.01;
      break;
    case 'pan-left':
      zoom = baseZoom + extraZoom * 0.65;
      panX = 0.042 - 0.084 * smoothP;
      panY = (0.5 - smoothP) * 0.01;
      break;
    case 'crane-up':
      zoom = baseZoom + extraZoom * 0.85 * (1 - smoothP * 0.45);
      panX = (smoothP - 0.5) * 0.012;
      panY = 0.038 - 0.076 * smoothP;
      break;
    case 'orbit-zoom':
      zoom = baseZoom + extraZoom * (0.25 + 0.75 * smoothP);
      panX = Math.sin(p * Math.PI) * 0.028;
      panY = Math.cos(p * Math.PI) * 0.018;
      break;
  }

  const targetAspect = width / height;
  const srcAspect = srcW / srcH;

  let drawW = width;
  let drawH = height;
  if (srcAspect > targetAspect) {
    drawH = height * zoom;
    drawW = drawH * srcAspect;
  } else {
    drawW = width * zoom;
    drawH = drawW / srcAspect;
  }

  const maxOffsetX = Math.max(0, (drawW - width) * 0.48);
  const maxOffsetY = Math.max(0, (drawH - height) * 0.48);

  const dx = (width - drawW) / 2 - clamp(panX * width, -maxOffsetX, maxOffsetX);
  const dy = (height - drawH) / 2 - clamp(panY * height, -maxOffsetY, maxOffsetY);

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, dx, dy, drawW, drawH);
  ctx.restore();
}

function getComplementaryMotion(motion: CameraMotionType): CameraMotionType {
  switch (motion) {
    case 'dolly-in':
      return 'pan-right';
    case 'pan-right':
      return 'dolly-in';
    case 'pan-left':
      return 'crane-up';
    case 'crane-up':
      return 'pan-left';
    case 'orbit-zoom':
      return 'dolly-in';
  }
}

function getTertiaryMotion(motion: CameraMotionType): CameraMotionType {
  switch (motion) {
    case 'dolly-in':
      return 'pan-left';
    case 'pan-right':
      return 'crane-up';
    case 'pan-left':
      return 'dolly-in';
    case 'crane-up':
      return 'orbit-zoom';
    case 'orbit-zoom':
      return 'pan-right';
  }
}

function drawAtmosphericBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  theme: BRollTheme,
  timeSec: number,
  isLoading: boolean
) {
  const palettes: Record<BRollTheme, [string, string, string]> = {
    'energy-nature': ['#0c201a', '#163a2e', '#1f4e3d'],
    'space-science': ['#080d1a', '#101d38', '#1b2b4a'],
    'urban-future': ['#0d1421', '#1b273d', '#293852'],
    'tech-network': ['#0b1320', '#13243b', '#1d3654'],
    'business-workspace': ['#14181f', '#222a36', '#303b4a'],
    'studio-abstract': ['#12141b', '#1f2330', '#2d3345'],
  };
  const [c0, c1, c2] = palettes[theme] || palettes['studio-abstract'];

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, c0);
  grad.addColorStop(0.52, c1);
  grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Soft natural cinema light drift (no synthetic wireframe or grid lines)
  const driftX = width * (0.35 + Math.sin(timeSec * 0.25) * 0.14);
  const driftY = height * (0.38 + Math.cos(timeSec * 0.2) * 0.1);
  const glow = ctx.createRadialGradient(
    driftX,
    driftY,
    10,
    driftX,
    driftY,
    Math.max(width, height) * 0.65
  );
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
  glow.addColorStop(0.55, 'rgba(255, 255, 255, 0.03)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  if (isLoading) {
    ctx.save();
    ctx.font = `500 ${Math.round(Math.min(width, height) * 0.022)}px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Loading realistic HD cinema footage…', width / 2, height * 0.5);
    ctx.restore();
  }
}

function applyFilmicColorGrade(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  grade: CinemaColorGrade
) {
  ctx.save();

  if (grade === 'cinematic-teal') {
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, 'rgba(10, 42, 58, 0.14)');
    wash.addColorStop(0.55, 'rgba(18, 32, 46, 0.05)');
    wash.addColorStop(1, 'rgba(214, 145, 76, 0.10)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
  } else if (grade === 'warm-documentary') {
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, 'rgba(218, 152, 82, 0.12)');
    wash.addColorStop(0.6, 'rgba(120, 82, 48, 0.05)');
    wash.addColorStop(1, 'rgba(28, 22, 18, 0.14)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
  } else if (grade === 'natural-emerald') {
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, 'rgba(16, 72, 54, 0.11)');
    wash.addColorStop(1, 'rgba(18, 34, 28, 0.12)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
  } else if (grade === 'nocturne-gold') {
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, 'rgba(12, 18, 38, 0.22)');
    wash.addColorStop(0.65, 'rgba(26, 22, 34, 0.10)');
    wash.addColorStop(1, 'rgba(217, 154, 56, 0.13)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
  } else {
    // editorial-clean: ultra-light neutral contrast balance
    ctx.fillStyle = 'rgba(12, 18, 28, 0.05)';
    ctx.fillRect(0, 0, width, height);
  }

  // Soft natural cinema optical vignette (keeps edges grounded without darkening subject)
  const cx = width * 0.5;
  const cy = height * 0.48;
  const vignette = ctx.createRadialGradient(
    cx,
    cy,
    Math.min(width, height) * 0.34,
    cx,
    cy,
    Math.max(width, height) * 0.78
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(0.72, 'rgba(0, 0, 0, 0.08)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.36)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);

  ctx.restore();
}

function drawCinemaOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scene: StoryboardScene,
  projectTitle: string,
  elapsedSec: number,
  durationSec: number,
  showSubtitles: boolean
) {
  const style: CinemaOverlayStyle = scene.visual.overlayStyle || 'lower-third';
  if (style === 'clean-cinema') return;

  const isPortrait = height > width;
  const minDim = Math.min(width, height);
  const padX = Math.round(width * (isPortrait ? 0.065 : 0.048));
  const accent = scene.visual.accentHex || '#38bdf8';

  if (style === 'title-card') {
    // Opening cinema title card gracefully fades out by ~4.0s so realistic footage breathes
    const fadeIn = clamp((elapsedSec - 0.15) / 0.55, 0, 1);
    const holdUntil = Math.min(3.6, Math.max(2.2, durationSec * 0.48));
    const fadeOut = 1 - clamp((elapsedSec - holdUntil) / 0.75, 0, 1);
    const alpha = easeInOutCubic(fadeIn) * easeInOutCubic(fadeOut);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Gentle centered cinema scrim
    const scrim = ctx.createRadialGradient(
      width / 2,
      height / 2,
      minDim * 0.05,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.58
    );
    scrim.addColorStop(0, 'rgba(6, 10, 18, 0.58)');
    scrim.addColorStop(1, 'rgba(6, 10, 18, 0.18)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, width, height);

    const kickerSize = Math.round(minDim * 0.022);
    const titleSize = Math.round(minDim * (isPortrait ? 0.058 : 0.064));
    const subSize = Math.round(minDim * 0.026);
    const maxW = width * 0.78;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Thin editorial accent bar above title
    const barW = Math.round(minDim * 0.08);
    ctx.fillStyle = accent;
    ctx.fillRect(width / 2 - barW / 2, height * 0.38, barW, 3);

    ctx.font = `600 ${kickerSize}px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillText(
      (scene.visual.kicker || projectTitle).toUpperCase(),
      width / 2,
      height * 0.425
    );

    ctx.font = `700 ${titleSize}px ${FONT_STACK}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 18;
    const titleLines = wrapTextLines(ctx, scene.visual.headline || projectTitle, maxW, 2);
    const lineH = titleSize * 1.18;
    const startY = height * 0.51 - ((titleLines.length - 1) * lineH) / 2;
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, startY + idx * lineH);
    });

    if (scene.visual.subheadline) {
      ctx.shadowBlur = 10;
      ctx.font = `400 ${subSize}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(241, 245, 249, 0.88)';
      const subLines = wrapTextLines(ctx, scene.visual.subheadline, maxW * 0.88, 2);
      const subStartY = startY + titleLines.length * lineH + minDim * 0.02;
      subLines.forEach((line, idx) => {
        ctx.fillText(line, width / 2, subStartY + idx * subSize * 1.32);
      });
    }

    ctx.restore();
    return;
  }

  if (style === 'metric-callout') {
    const metric = scene.visual.metrics?.[0];
    const fadeIn = clamp((elapsedSec - 0.4) / 0.5, 0, 1);
    const fadeOut = 1 - clamp((elapsedSec - Math.max(durationSec - 0.8, 3.2)) / 0.6, 0, 1);
    const alpha = easeInOutCubic(fadeIn) * easeInOutCubic(fadeOut);
    if (alpha <= 0.01) return;

    const topY = Math.round(height * (isPortrait ? 0.075 : 0.068));
    const cardW = Math.round(Math.min(width * (isPortrait ? 0.84 : 0.36), 440));
    const hasMetric = Boolean(metric && metric.value);
    const cardH = Math.round(minDim * (hasMetric ? 0.165 : 0.125));
    const slideOffset = (1 - easeInOutCubic(fadeIn)) * -18;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(slideOffset, 0);

    drawRoundedRect(ctx, padX, topY, cardW, cardH, 12);
    ctx.fillStyle = 'rgba(9, 14, 24, 0.66)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Accent left edge
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, padX, topY + 12, 4, cardH - 24, 2);
    ctx.fill();

    const innerX = padX + 20;
    const innerMaxW = cardW - 34;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    if (hasMetric && metric) {
      const valSize = Math.round(minDim * 0.052);
      const lblSize = Math.round(minDim * 0.022);
      ctx.font = `700 ${valSize}px ${FONT_STACK}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(metric.value, innerX, topY + cardH * 0.16, innerMaxW);

      ctx.font = `600 ${lblSize}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
      ctx.fillText(metric.label, innerX, topY + cardH * 0.56, innerMaxW);

      ctx.font = `500 ${Math.round(minDim * 0.017)}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
      ctx.fillText(scene.visual.headline || scene.title, innerX, topY + cardH * 0.75, innerMaxW);
    } else {
      ctx.font = `600 ${Math.round(minDim * 0.018)}px ${FONT_STACK}`;
      ctx.fillStyle = accent;
      ctx.fillText(
        (scene.visual.kicker || `Chapter ${scene.sceneNumber}`).toUpperCase(),
        innerX,
        topY + cardH * 0.2,
        innerMaxW
      );
      ctx.font = `700 ${Math.round(minDim * 0.032)}px ${FONT_STACK}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(scene.visual.headline || scene.title, innerX, topY + cardH * 0.48, innerMaxW);
    }

    ctx.restore();
    return;
  }

  // Default: 'lower-third' — sleek documentary chapter title in lower-left, fades gently out so footage shines
  const fadeIn = clamp((elapsedSec - 0.35) / 0.5, 0, 1);
  const holdEnd = Math.min(4.8, Math.max(2.6, durationSec * 0.54));
  const fadeOut = 1 - clamp((elapsedSec - holdEnd) / 0.65, 0, 1);
  const alpha = easeInOutCubic(fadeIn) * easeInOutCubic(fadeOut);
  if (alpha <= 0.01) return;

  const kickerSize = Math.round(minDim * 0.018);
  const headSize = Math.round(minDim * (isPortrait ? 0.038 : 0.036));
  const subSize = Math.round(minDim * 0.021);

  const bottomOffset = showSubtitles
    ? Math.round(height * (isPortrait ? 0.175 : 0.185))
    : Math.round(height * 0.085);

  const maxBlockW = Math.round(width * (isPortrait ? 0.84 : 0.56));
  const slideY = (1 - easeInOutCubic(fadeIn)) * 12;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(0, slideY);

  ctx.font = `700 ${headSize}px ${FONT_STACK}`;
  const headLines = wrapTextLines(ctx, scene.visual.headline || scene.title, maxBlockW - 26, 2);
  const blockH =
    kickerSize * 1.4 +
    headLines.length * headSize * 1.2 +
    (scene.visual.subheadline ? subSize * 1.55 : 0) +
    12;

  const baseY = height - bottomOffset - blockH;

  // Soft legibility shadow gradient behind lower-third text (no clunky solid box)
  const legibility = ctx.createLinearGradient(0, baseY - 24, 0, baseY + blockH + 26);
  legibility.addColorStop(0, 'rgba(0, 0, 0, 0)');
  legibility.addColorStop(0.45, 'rgba(4, 8, 16, 0.42)');
  legibility.addColorStop(1, 'rgba(4, 8, 16, 0)');
  ctx.fillStyle = legibility;
  ctx.fillRect(0, baseY - 24, width, blockH + 50);

  // Clean vertical cinema accent bar
  ctx.fillStyle = accent;
  drawRoundedRect(ctx, padX, baseY + 4, 4, blockH - 12, 2);
  ctx.fill();

  const textX = padX + 18;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 10;

  ctx.font = `600 ${kickerSize}px ${FONT_STACK}`;
  ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
  ctx.fillText(
    (scene.visual.kicker || `Scene ${scene.sceneNumber}`).toUpperCase(),
    textX,
    baseY + 2
  );

  ctx.font = `700 ${headSize}px ${FONT_STACK}`;
  ctx.fillStyle = '#FFFFFF';
  let cursorY = baseY + kickerSize * 1.5;
  headLines.forEach((line) => {
    ctx.fillText(line, textX, cursorY);
    cursorY += headSize * 1.2;
  });

  if (scene.visual.subheadline) {
    ctx.font = `400 ${subSize}px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.88)';
    const subLines = wrapTextLines(ctx, scene.visual.subheadline, maxBlockW - 26, 1);
    if (subLines[0]) {
      ctx.fillText(subLines[0], textX, cursorY + 4);
    }
  }

  ctx.restore();
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  narration: string,
  progress: number
) {
  const isNarrow = height >= width;
  const chunk = getActiveCaptionChunk(narration, progress, isNarrow);
  if (!chunk) return;

  const minDim = Math.min(width, height);
  const fontSize = Math.round(minDim * (isNarrow ? 0.032 : 0.029));

  ctx.save();
  ctx.font = `500 ${fontSize}px ${FONT_STACK}`;
  const maxTextW = width * (isNarrow ? 0.84 : 0.72);
  const lines = wrapTextLines(ctx, chunk, maxTextW, 2);
  if (lines.length === 0) {
    ctx.restore();
    return;
  }

  const lineH = Math.round(fontSize * 1.32);
  const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const padX = Math.round(fontSize * 0.9);
  const padY = Math.round(fontSize * 0.42);
  const boxW = Math.min(width * 0.92, maxLineW + padX * 2);
  const boxH = lines.length * lineH + padY * 2;
  const boxX = (width - boxW) / 2;
  const boxY = height - boxH - Math.round(height * (isNarrow ? 0.055 : 0.045));

  drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 10);
  ctx.fillStyle = 'rgba(7, 11, 18, 0.74)';
  ctx.fill();

  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, idx) => {
    ctx.fillText(line, width / 2, boxY + padY + lineH * (idx + 0.5));
  });
  ctx.restore();
}

/**
 * Pure full-screen realistic cinema video renderer.
 * Composites real HD video / multi-shot 1600px photography with smooth crossfades,
 * stabilized camera motion, filmic color grading, subtle editorial overlays, and captions.
 */
export function renderStudioFrame(params: RenderFrameParams): void {
  const {
    ctx,
    width,
    height,
    scene,
    projectTitle,
    sceneElapsedSec,
    sceneDurationSec,
    showSubtitles,
    bRollVideo,
    bRollImage,
    secondaryImage,
    tertiaryImage,
  } = params;

  const safeDur = Math.max(2, sceneDurationSec || scene.estimatedDurationSec || 7);
  const progress = clamp(sceneElapsedSec / safeDur, 0, 1);
  const motion: CameraMotionType = scene.visual.cameraMotion || 'dolly-in';
  const grade: CinemaColorGrade = scene.visual.colorGrade || 'cinematic-teal';

  const hasLiveVideo =
    Boolean(bRollVideo) &&
    (bRollVideo?.readyState ?? 0) >= 2 &&
    (bRollVideo?.videoWidth ?? 0) > 0 &&
    (bRollVideo?.videoHeight ?? 0) > 0;

  const hasPrimaryImage =
    Boolean(bRollImage) &&
    Boolean(bRollImage?.complete) &&
    (bRollImage?.naturalWidth ?? 0) > 0 &&
    (bRollImage?.naturalHeight ?? 0) > 0;

  const hasSecondaryImage =
    Boolean(secondaryImage) &&
    Boolean(secondaryImage?.complete) &&
    (secondaryImage?.naturalWidth ?? 0) > 0 &&
    (secondaryImage?.naturalHeight ?? 0) > 0;

  const hasTertiaryImage =
    Boolean(tertiaryImage) &&
    Boolean(tertiaryImage?.complete) &&
    (tertiaryImage?.naturalWidth ?? 0) > 0 &&
    (tertiaryImage?.naturalHeight ?? 0) > 0;

  // 1. Base backdrop (only visible briefly while media is loading)
  if (!hasLiveVideo && !hasPrimaryImage) {
    drawAtmosphericBackdrop(
      ctx,
      width,
      height,
      scene.visual.bRollTheme || 'studio-abstract',
      sceneElapsedSec,
      Boolean(scene.visual.bRollMedia?.loading)
    );
  } else {
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, width, height);
  }

  // 2. Multi-Shot Realistic Documentary Montage (3-shot sequence -> 2-shot cut -> single shot)
  const useThreeShotSequence = hasSecondaryImage && hasTertiaryImage && safeDur >= 5.5;
  const useTwoShotCut = !useThreeShotSequence && hasSecondaryImage && safeDur >= 3.8;

  if (useThreeShotSequence && secondaryImage && tertiaryImage) {
    // Shot A (0 -> 0.36) -> crossfade -> Shot B (0.36 -> 0.69) -> crossfade -> Shot C (0.69 -> 1.0)
    const cut1 = 0.34;
    const cut2 = 0.67;
    const blendSpan = 0.10;

    const alphaB = easeInOutCubic(clamp((progress - cut1) / blendSpan, 0, 1));
    const alphaC = easeInOutCubic(clamp((progress - cut2) / blendSpan, 0, 1));

    if (alphaB < 0.999) {
      if (hasLiveVideo && bRollVideo) {
        drawCoverWithCameraMotion(
          ctx,
          bRollVideo,
          bRollVideo.videoWidth,
          bRollVideo.videoHeight,
          width,
          height,
          progress,
          motion,
          true,
          1
        );
      } else if (hasPrimaryImage && bRollImage) {
        drawCoverWithCameraMotion(
          ctx,
          bRollImage,
          bRollImage.naturalWidth,
          bRollImage.naturalHeight,
          width,
          height,
          clamp(progress / (cut1 + blendSpan), 0, 1),
          motion,
          false,
          1
        );
      }
    }

    if (alphaB > 0.001 && alphaC < 0.999) {
      const shotBProgress = clamp((progress - cut1) / (cut2 + blendSpan - cut1), 0, 1);
      drawCoverWithCameraMotion(
        ctx,
        secondaryImage,
        secondaryImage.naturalWidth,
        secondaryImage.naturalHeight,
        width,
        height,
        shotBProgress,
        getComplementaryMotion(motion),
        false,
        alphaB
      );
    }

    if (alphaC > 0.001) {
      const shotCProgress = clamp((progress - cut2) / (1 - cut2), 0, 1);
      drawCoverWithCameraMotion(
        ctx,
        tertiaryImage,
        tertiaryImage.naturalWidth,
        tertiaryImage.naturalHeight,
        width,
        height,
        shotCProgress,
        getTertiaryMotion(motion),
        false,
        alphaC
      );
    }
  } else {
    const cutStart = 0.5;
    const cutBlend = useTwoShotCut ? clamp((progress - cutStart) / 0.14, 0, 1) : 0;
    const shotBAlpha = easeInOutCubic(cutBlend);

    if (shotBAlpha < 0.999) {
      if (hasLiveVideo && bRollVideo) {
        drawCoverWithCameraMotion(
          ctx,
          bRollVideo,
          bRollVideo.videoWidth,
          bRollVideo.videoHeight,
          width,
          height,
          progress,
          motion,
          true,
          1
        );
      } else if (hasPrimaryImage && bRollImage) {
        drawCoverWithCameraMotion(
          ctx,
          bRollImage,
          bRollImage.naturalWidth,
          bRollImage.naturalHeight,
          width,
          height,
          useTwoShotCut ? clamp(progress / 0.68, 0, 1) : progress,
          motion,
          false,
          1
        );
      }
    }

    if (useTwoShotCut && secondaryImage && shotBAlpha > 0.001) {
      const shotBProgress = clamp((progress - cutStart) / (1 - cutStart), 0, 1);
      drawCoverWithCameraMotion(
        ctx,
        secondaryImage,
        secondaryImage.naturalWidth,
        secondaryImage.naturalHeight,
        width,
        height,
        shotBProgress,
        getComplementaryMotion(motion),
        false,
        shotBAlpha
      );
    }
  }

  // 4. Unified Filmic Color Grade & Subtle Optical Vignette
  applyFilmicColorGrade(ctx, width, height, grade);

  // 5. Minimal Editorial Overlay (Lower-Third / Metric Callout / Opening Title / Clean Cinema)
  drawCinemaOverlay(
    ctx,
    width,
    height,
    scene,
    projectTitle,
    sceneElapsedSec,
    safeDur,
    showSubtitles
  );

  // 6. Synchronized Captions
  if (showSubtitles && scene.narration) {
    drawSubtitles(ctx, width, height, scene.narration, progress);
  }

  // 7. Smooth cinema fade-in & fade-out at scene boundaries
  const fadeInAlpha = 1 - clamp(sceneElapsedSec / 0.42, 0, 1);
  const fadeOutAlpha = 1 - clamp((safeDur - sceneElapsedSec) / 0.38, 0, 1);
  const edgeFade = Math.max(fadeInAlpha, fadeOutAlpha);
  if (edgeFade > 0.01) {
    ctx.save();
    ctx.fillStyle = `rgba(4, 7, 12, ${clamp(edgeFade * 0.85, 0, 0.85)})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}
