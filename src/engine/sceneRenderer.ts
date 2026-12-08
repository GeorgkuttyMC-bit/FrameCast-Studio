import {
  BRollTheme,
  CameraMotionType,
  FaceLandmarks,
  HumanBodyId,
  StoryboardScene,
} from '../types/studio';
import { drawAnimatedPresenter, SpeechAnimationState } from './faceAnimator';
import { drawFullBodyMovingPresenter } from './fullBodyPresenter';

export const VIDEO_WIDTH = 1280;
export const VIDEO_HEIGHT = 720;

interface MoodPalette {
  bgStart: string;
  bgEnd: string;
  surface: string;
  surfaceBorder: string;
  gridColor: string;
  textPrimary: string;
  textMuted: string;
}

const MOOD_PALETTES: Record<StoryboardScene['visual']['backgroundMood'], MoodPalette> = {
  midnight: {
    bgStart: '#080D1A',
    bgEnd: '#101B33',
    surface: 'rgba(30, 41, 59, 0.58)',
    surfaceBorder: 'rgba(148, 163, 184, 0.2)',
    gridColor: 'rgba(148, 163, 184, 0.055)',
    textPrimary: '#F8FAFC',
    textMuted: '#94A3B8',
  },
  slate: {
    bgStart: '#0B1220',
    bgEnd: '#1A2639',
    surface: 'rgba(51, 65, 85, 0.44)',
    surfaceBorder: 'rgba(203, 213, 225, 0.16)',
    gridColor: 'rgba(203, 213, 225, 0.05)',
    textPrimary: '#F8FAFC',
    textMuted: '#CBD5E1',
  },
  cobalt: {
    bgStart: '#071226',
    bgEnd: '#112548',
    surface: 'rgba(30, 58, 138, 0.34)',
    surfaceBorder: 'rgba(147, 197, 253, 0.22)',
    gridColor: 'rgba(147, 197, 253, 0.06)',
    textPrimary: '#F8FAFC',
    textMuted: '#BFDBFE',
  },
  emerald: {
    bgStart: '#061715',
    bgEnd: '#0D2A25',
    surface: 'rgba(17, 94, 89, 0.28)',
    surfaceBorder: 'rgba(110, 231, 183, 0.2)',
    gridColor: 'rgba(110, 231, 183, 0.05)',
    textPrimary: '#F8FAFC',
    textMuted: '#A7F3D0',
  },
  'warm-graphite': {
    bgStart: '#121110',
    bgEnd: '#201D1A',
    surface: 'rgba(68, 64, 60, 0.38)',
    surfaceBorder: 'rgba(214, 211, 209, 0.18)',
    gridColor: 'rgba(214, 211, 209, 0.05)',
    textPrimary: '#FAFAF9',
    textMuted: '#D6D3D1',
  },
};

function safeAccent(hex?: string): string {
  if (hex && /^#[0-9a-fA-F]{6}$/.test(hex.trim())) return hex.trim();
  return '#3B82F6';
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3
): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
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
        const rest = words.slice(i).join(' ');
        let clipped = rest;
        while (clipped.length > 4 && ctx.measureText(`${clipped}...`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped === rest ? rest : `${clipped}...`);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines;
}

/**
 * Draws a video or image cover-fit inside (x, y, w, h) with smooth cinematic camera motion
 * (dolly-in, pan-right, pan-left, crane-up, or orbit-zoom).
 */
function drawCoverMediaWithCameraMotion(
  ctx: CanvasRenderingContext2D,
  media: HTMLVideoElement | HTMLImageElement,
  mediaW: number,
  mediaH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  elapsedSec: number,
  durationSec: number,
  motion: CameraMotionType = 'dolly-in'
) {
  if (mediaW <= 0 || mediaH <= 0) return;
  const p = Math.min(1, Math.max(0, elapsedSec / Math.max(4, durationSec)));

  let zoom = 1.08;
  let offsetX = 0;
  let offsetY = 0;

  if (motion === 'dolly-in') {
    zoom = 1.04 + p * 0.14;
  } else if (motion === 'pan-right') {
    zoom = 1.14;
    offsetX = -0.055 + p * 0.11;
  } else if (motion === 'pan-left') {
    zoom = 1.14;
    offsetX = 0.055 - p * 0.11;
  } else if (motion === 'crane-up') {
    zoom = 1.14;
    offsetY = 0.05 - p * 0.1;
  } else {
    zoom = 1.08 + Math.sin(elapsedSec * 0.45) * 0.05;
    offsetX = Math.cos(elapsedSec * 0.35) * 0.03;
  }

  const targetAspect = w / h;
  const srcAspect = mediaW / mediaH;
  let drawW = w * zoom;
  let drawH = h * zoom;

  if (srcAspect > targetAspect) {
    drawH = h * zoom;
    drawW = drawH * srcAspect;
  } else {
    drawW = w * zoom;
    drawH = drawW / srcAspect;
  }

  const cx = x + w * 0.5 + offsetX * w;
  const cy = y + h * 0.5 + offsetY * h;
  ctx.drawImage(media, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
}

/**
 * 60 FPS AI-Directed Procedural Motion Video Engine (pure visual cinema, zero text walls!)
 * Used seamlessly while a B-roll video buffers or as a dedicated generative motion canvas.
 */
function drawProceduralCinemaVideo(
  ctx: CanvasRenderingContext2D,
  theme: BRollTheme,
  accent: string,
  x: number,
  y: number,
  w: number,
  h: number,
  t: number
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Base atmospheric gradient
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  if (theme === 'energy-nature') {
    grad.addColorStop(0, '#071D1E');
    grad.addColorStop(0.55, '#0F3632');
    grad.addColorStop(1, '#1E2A22');
  } else if (theme === 'urban-future') {
    grad.addColorStop(0, '#091021');
    grad.addColorStop(0.6, '#172542');
    grad.addColorStop(1, '#261D36');
  } else if (theme === 'space-science') {
    grad.addColorStop(0, '#050814');
    grad.addColorStop(0.55, '#0C1633');
    grad.addColorStop(1, '#131E3A');
  } else {
    grad.addColorStop(0, '#081226');
    grad.addColorStop(0.5, '#0F2242');
    grad.addColorStop(1, '#09172E');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // Volumetric sweeping studio light rays
  for (let r = 0; r < 3; r++) {
    const rx = x + w * (0.2 + r * 0.32 + Math.sin(t * 0.35 + r * 2) * 0.12);
    const ry = y + h * (0.28 + Math.cos(t * 0.28 + r) * 0.14);
    const rad = Math.max(w, h) * 0.42;
    const lg = ctx.createRadialGradient(rx, ry, 10, rx, ry, rad);
    lg.addColorStop(0, `${accent}36`);
    lg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(x, y, w, h);
  }

  if (theme === 'urban-future') {
    // Parallax twilight architectural skyline + sweeping light traffic ribbons
    const horizonY = y + h * 0.72;
    for (let layer = 0; layer < 2; layer++) {
      const speed = layer === 0 ? 12 : 24;
      const count = 14;
      const bw = w / count + 14;
      ctx.fillStyle = layer === 0 ? 'rgba(15, 23, 42, 0.72)' : 'rgba(9, 14, 28, 0.9)';
      for (let i = -1; i <= count + 1; i++) {
        const bx = x + ((i * (bw - 6) - (t * speed) % (bw - 6)) % (w + bw * 2)) - bw * 0.5;
        const bh = (80 + ((i * 73 + layer * 41) % 165)) * (layer === 0 ? 1.05 : 0.78);
        ctx.fillRect(bx, horizonY - bh, bw - 10, bh + h * 0.3);

        // Glowing architectural window bands
        ctx.fillStyle = layer === 0 ? `${accent}33` : 'rgba(248, 250, 252, 0.18)';
        for (let wy = horizonY - bh + 14; wy < horizonY - 14; wy += 18) {
          ctx.fillRect(bx + 8, wy, bw - 26, 3);
        }
        ctx.fillStyle = layer === 0 ? 'rgba(15, 23, 42, 0.72)' : 'rgba(9, 14, 28, 0.9)';
      }
    }

    // Highway light streaks
    for (let s = 0; s < 6; s++) {
      const sy = horizonY + 24 + s * 22;
      const sx = x + ((t * (140 + s * 35) + s * 180) % (w + 260)) - 220;
      const streakGrad = ctx.createLinearGradient(sx, sy, sx + 180, sy);
      streakGrad.addColorStop(0, 'rgba(255,255,255,0)');
      streakGrad.addColorStop(0.6, `${accent}AA`);
      streakGrad.addColorStop(1, 'rgba(255,255,255,0.9)');
      ctx.strokeStyle = streakGrad;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + 180, sy);
      ctx.stroke();
    }
  } else if (theme === 'energy-nature') {
    // Flowing renewable energy wave ribbons + luminous solar horizon
    const sunX = x + w * (0.68 + Math.sin(t * 0.2) * 0.05);
    const sunY = y + h * 0.34;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 220);
    sunGlow.addColorStop(0, 'rgba(253, 224, 71, 0.55)');
    sunGlow.addColorStop(0.4, `${accent}44`);
    sunGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunGlow;
    ctx.beginPath();
    ctx.arc(sunX, sunY, 220, 0, Math.PI * 2);
    ctx.fill();

    for (let wave = 0; wave < 5; wave++) {
      ctx.beginPath();
      const baseY = y + h * (0.48 + wave * 0.1);
      ctx.moveTo(x, y + h);
      for (let px = 0; px <= w; px += 24) {
        const wy =
          baseY +
          Math.sin(px * 0.008 + t * (1.1 + wave * 0.25) + wave) * (22 + wave * 6) +
          Math.cos(px * 0.015 - t * 0.7) * 10;
        ctx.lineTo(x + px, wy);
      }
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
      ctx.fillStyle = `rgba(16, 185, 129, ${0.08 + wave * 0.04})`;
      ctx.fill();
      ctx.strokeStyle = `${accent}66`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  } else if (theme === 'space-science') {
    // Animated starfield + glowing orbital horizon arc + sweeping satellite pulses
    for (let i = 0; i < 60; i++) {
      const sx = x + ((i * 197 + t * (8 + (i % 5) * 4)) % w);
      const sy = y + ((i * 113) % h);
      const alpha = 0.25 + 0.55 * Math.abs(Math.sin(t * 1.4 + i));
      ctx.fillStyle = `rgba(248, 250, 252, ${alpha})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (i % 3) * 0.7 + 0.9, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing planet limb
    const limbR = w * 0.95;
    const limbGrad = ctx.createRadialGradient(
      x + w * 0.5,
      y + h + limbR * 0.78,
      limbR * 0.85,
      x + w * 0.5,
      y + h + limbR * 0.78,
      limbR * 1.05
    );
    limbGrad.addColorStop(0, '#050B18');
    limbGrad.addColorStop(0.86, `${accent}77`);
    limbGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = limbGrad;
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h + limbR * 0.78, limbR * 1.05, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Tech-network / studio-abstract: Animated 3D neural constellation + flowing data particles
    const nodes: { nx: number; ny: number }[] = [];
    for (let i = 0; i < 18; i++) {
      const nx = x + w * (0.1 + ((i * 0.19) % 0.82)) + Math.sin(t * 0.65 + i * 1.3) * 38;
      const ny = y + h * (0.14 + ((i * 0.27) % 0.72)) + Math.cos(t * 0.55 + i * 1.7) * 28;
      nodes.push({ nx, ny });
    }

    ctx.lineWidth = 1.2;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = Math.hypot(nodes[i].nx - nodes[j].nx, nodes[i].ny - nodes[j].ny);
        if (d < 210) {
          ctx.strokeStyle = `${accent}${Math.round((1 - d / 210) * 90)
            .toString(16)
            .padStart(2, '0')}`;
          ctx.beginPath();
          ctx.moveTo(nodes[i].nx, nodes[i].ny);
          ctx.lineTo(nodes[j].nx, nodes[j].ny);
          ctx.stroke();

          // Traveling light packet
          if ((i + j) % 4 === 0) {
            const p = (t * 0.55 + i * 0.2) % 1;
            const px = nodes[i].nx + (nodes[j].nx - nodes[i].nx) * p;
            const py = nodes[i].ny + (nodes[j].ny - nodes[i].ny) * p;
            ctx.fillStyle = '#F8FAFC';
            ctx.beginPath();
            ctx.arc(px, py, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    for (const n of nodes) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(n.nx, n.ny, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.arc(n.nx, n.ny, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

/**
 * Renders the Content Side purely as AI-Directed B-Roll Video (real free CC0 video clip ->
 * Ken Burns animated photography -> 60 FPS procedural motion cinema), with ONLY a crisp
 * minimal broadcast chapter lower-third tag (no bulky text slides!).
 */
function drawAIBRollVideoScreen(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  accent: string,
  x: number,
  y: number,
  w: number,
  h: number,
  sceneElapsedSec: number,
  sceneDurationSec: number,
  bRollVideo?: HTMLVideoElement | null,
  bRollImage?: HTMLImageElement | null,
  borderRadius = 18
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, borderRadius);
  ctx.clip();

  const motion = scene.visual.cameraMotion || 'dolly-in';
  const theme = scene.visual.bRollTheme || 'tech-network';

  // Tier 1: Real playing free B-Roll Video clip
  if (bRollVideo && bRollVideo.readyState >= 2 && bRollVideo.videoWidth > 0) {
    drawCoverMediaWithCameraMotion(
      ctx,
      bRollVideo,
      bRollVideo.videoWidth,
      bRollVideo.videoHeight,
      x,
      y,
      w,
      h,
      sceneElapsedSec,
      sceneDurationSec,
      motion
    );
  } else if (bRollImage && bRollImage.complete && bRollImage.naturalWidth > 0) {
    // Tier 2: High-Res Free Photo animated with 2.5D Ken Burns Camera Motion
    drawCoverMediaWithCameraMotion(
      ctx,
      bRollImage,
      bRollImage.naturalWidth,
      bRollImage.naturalHeight,
      x,
      y,
      w,
      h,
      sceneElapsedSec,
      sceneDurationSec,
      motion
    );
  } else {
    // Tier 3: Instant 60 FPS Procedural AI-Directed Motion Video
    drawProceduralCinemaVideo(ctx, theme, accent, x, y, w, h, sceneElapsedSec);
  }

  // Subtle film-grade broadcast contrast scrim along bottom edge for clean chapter label
  const scrim = ctx.createLinearGradient(x, y + h - 135, x, y + h);
  scrim.addColorStop(0, 'rgba(8, 13, 26, 0)');
  scrim.addColorStop(1, 'rgba(8, 13, 26, 0.82)');
  ctx.fillStyle = scrim;
  ctx.fillRect(x, y + h - 135, w, 135);

  // Subtle studio glass sheen
  const sheen = ctx.createLinearGradient(x, y, x + w * 0.45, y + h * 0.45);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(x, y, w, h);

  // Minimal broadcast chapter lower-third (strictly 1 quiet title line + subtle accent bar)
  const labelPadX = 24;
  const labelY = y + h - 24;
  ctx.fillStyle = accent;
  ctx.fillRect(x + labelPadX, labelY - 24, 3, 24);

  ctx.font = '600 18px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText((scene.visual.headline || scene.title).slice(0, 44), x + labelPadX + 14, labelY - 6);

  ctx.restore();

  // Crisp LED Studio Display Bezel Border
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, borderRadius);
  ctx.stroke();
  ctx.restore();
}

function drawBroadcastStudioStage(
  ctx: CanvasRenderingContext2D,
  palette: MoodPalette,
  accent: string,
  screenX: number,
  screenW: number,
  W: number,
  H: number,
  floorTopY: number
) {
  // Architectural studio wall backdrop
  const wallGrad = ctx.createLinearGradient(0, 0, 0, H);
  wallGrad.addColorStop(0, palette.bgStart);
  wallGrad.addColorStop(0.76, palette.bgEnd);
  wallGrad.addColorStop(1, '#060912');
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle architectural vertical wall ribs
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  for (let gx = 48; gx < W; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, floorTopY + 2);
    ctx.stroke();
  }

  // Glossy Broadcast Studio Floor
  const floorGrad = ctx.createLinearGradient(0, floorTopY, 0, H);
  floorGrad.addColorStop(0, '#131C30');
  floorGrad.addColorStop(0.28, '#0B111E');
  floorGrad.addColorStop(1, '#050810');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorTopY, W, H - floorTopY);

  // Subtle LED screen ambient reflection pool on studio floor
  const reflectGrad = ctx.createRadialGradient(
    screenX + screenW * 0.5,
    floorTopY + 12,
    30,
    screenX + screenW * 0.5,
    floorTopY + 28,
    Math.max(120, screenW * 0.55)
  );
  reflectGrad.addColorStop(0, `${accent}26`);
  reflectGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = reflectGrad;
  ctx.fillRect(0, floorTopY, W, H - floorTopY);

  // Studio floor horizon light strip
  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fillRect(0, floorTopY, W, 1.5);
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
  narration: string,
  progress: number,
  centerX: number,
  maxWidth: number,
  W: number,
  H: number,
  bottomMargin = 22
) {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return;

  const isNarrow = W < 900;
  const chunkSize = isNarrow ? 7 : 10;
  const totalChunks = Math.max(1, Math.ceil(words.length / chunkSize));
  const chunkIdx = Math.min(
    totalChunks - 1,
    Math.floor(Math.max(0, Math.min(0.999, progress)) * totalChunks)
  );
  const visibleWords = words.slice(chunkIdx * chunkSize, (chunkIdx + 1) * chunkSize).join(' ');

  ctx.save();
  const fontSize = isNarrow ? 21 : 19;
  ctx.font = `500 ${fontSize}px "DM Sans", "Noto Sans Malayalam", sans-serif`;
  const lines = wrapTextLines(ctx, visibleWords, maxWidth, 3);

  const lineH = fontSize + 8;
  const boxH = lines.length * lineH + 22;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 150);
  const boxW = Math.min(maxWidth + 40, widest + 42);

  const boxX = Math.max(20, Math.min(W - boxW - 20, centerX - boxW * 0.5));
  const boxY = H - boxH - bottomMargin;

  ctx.fillStyle = 'rgba(8, 12, 22, 0.86)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 10);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  lines.forEach((line, i) => {
    ctx.fillText(line, boxX + boxW * 0.5, boxY + fontSize + 10 + i * lineH);
  });
  ctx.restore();
}

export interface RenderFrameOptions {
  scene: StoryboardScene;
  totalScenes: number;
  projectTitle: string;
  presenterName: string;
  presenterImage: HTMLImageElement | null;
  bodyImage?: HTMLImageElement | null;
  bodyId?: HumanBodyId;
  landmarks: FaceLandmarks;
  sceneElapsedSec: number;
  sceneDurationSec: number;
  speechAnim: SpeechAnimationState;
  showSubtitles: boolean;
  bRollVideo?: HTMLVideoElement | null;
  bRollImage?: HTMLImageElement | null;
}

export function renderCompositeFrame(ctx: CanvasRenderingContext2D, opts: RenderFrameOptions) {
  const {
    scene,
    totalScenes,
    projectTitle,
    presenterName,
    presenterImage,
    bodyImage,
    bodyId,
    landmarks,
    sceneElapsedSec,
    sceneDurationSec,
    speechAnim,
    showSubtitles,
    bRollVideo,
    bRollImage,
  } = opts;

  const W = ctx.canvas.width || VIDEO_WIDTH;
  const H = ctx.canvas.height || VIDEO_HEIGHT;
  const aspect = W / H;
  const isVertical = aspect < 0.92; // 9:16 and 4:5
  const isSquare = aspect >= 0.92 && aspect <= 1.15; // 1:1

  const palette = MOOD_PALETTES[scene.visual.backgroundMood] || MOOD_PALETTES.midnight;
  const accent = safeAccent(scene.visual.accentHex);
  const progress = sceneDurationSec > 0 ? Math.min(1, sceneElapsedSec / sceneDurationSec) : 0;

  const isFullBodyLeft = scene.framing === 'full-body-left';
  const isFullBodyRight = scene.framing === 'full-body-right';

  const drawHeader = () => {
    ctx.save();
    ctx.font = '600 14px "DM Sans", "Noto Sans Malayalam", sans-serif';
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(projectTitle.slice(0, isVertical ? 36 : 62), 32, 36);
    const counterText = `0${scene.sceneNumber} / 0${totalScenes}`;
    ctx.font = '500 13px "JetBrains Mono", monospace';
    ctx.fillText(counterText, W - 32 - ctx.measureText(counterText).width, 36);
    ctx.restore();
  };

  if (isFullBodyLeft || isFullBodyRight) {
    if (isVertical) {
      // VERTICAL / PORTRAIT STAGE (9:16 Reels/Shorts & 4:5 Social):
      // Sweeping AI B-Roll LED Cinema Wall across upper stage + Full-Body Presenter walking along lower left/right stage!
      const pad = 28;
      const screenX = pad;
      const screenY = 60;
      const screenW = W - pad * 2;
      const screenH = Math.round(H * (aspect < 0.65 ? 0.44 : 0.46));
      const floorTopY = Math.round(H * 0.84);

      drawBroadcastStudioStage(ctx, palette, accent, screenX, screenW, W, H, floorTopY);
      drawHeader();

      drawAIBRollVideoScreen(
        ctx,
        scene,
        accent,
        screenX,
        screenY,
        screenW,
        screenH,
        sceneElapsedSec,
        sceneDurationSec,
        bRollVideo,
        bRollImage,
        18
      );

      const bodyScale = aspect < 0.65 ? 0.94 : 0.84;
      const anchorX = isFullBodyLeft ? Math.round(W * 0.34) : Math.round(W * 0.66);
      const floorY = H - (showSubtitles ? 114 : 46);

      drawFullBodyMovingPresenter(ctx, {
        side: isFullBodyLeft ? 'left' : 'right',
        stageWidth: W,
        stageHeight: H,
        sceneElapsedSec,
        accentHex: accent,
        presenterName,
        presenterImage,
        bodyImage,
        bodyId,
        landmarks,
        speechAnim,
        anchorX,
        floorY,
        lateralTravel: Math.round(W * 0.14),
        bodyScale,
      });

      if (showSubtitles) {
        drawSubtitles(ctx, scene.narration, progress, W * 0.5, W - 76, W, H, 18);
      }
    } else if (isSquare) {
      // SQUARE STAGE (1:1): Sweeping B-Roll wall + full-body presenter walking along the side
      const pad = 32;
      const screenW = Math.round(W * 0.64);
      const screenH = Math.round(H * 0.68);
      const screenX = isFullBodyLeft ? W - screenW - pad : pad;
      const screenY = 72;
      const floorTopY = Math.round(H * 0.82);

      drawBroadcastStudioStage(ctx, palette, accent, screenX, screenW, W, H, floorTopY);
      drawHeader();

      drawAIBRollVideoScreen(
        ctx,
        scene,
        accent,
        screenX,
        screenY,
        screenW,
        screenH,
        sceneElapsedSec,
        sceneDurationSec,
        bRollVideo,
        bRollImage,
        18
      );

      drawFullBodyMovingPresenter(ctx, {
        side: isFullBodyLeft ? 'left' : 'right',
        stageWidth: W,
        stageHeight: H,
        sceneElapsedSec,
        accentHex: accent,
        presenterName,
        presenterImage,
        bodyImage,
        bodyId,
        landmarks,
        speechAnim,
        anchorX: isFullBodyLeft ? 186 : W - 186,
        floorY: H - 56,
        lateralTravel: 54,
        bodyScale: 1.15,
      });

      if (showSubtitles) {
        drawSubtitles(ctx, scene.narration, progress, screenX + screenW * 0.5, screenW - 44, W, H, 24);
      }
    } else {
      // LANDSCAPE 16:9 FLAGSHIP STUDIO STAGE:
      const screenW = Math.round(W * 0.678);
      const screenH = Math.round(H * 0.683);
      const screenX = isFullBodyLeft ? W - screenW - 36 : 36;
      const screenY = 66;
      const floorTopY = Math.round(H * 0.816);

      drawBroadcastStudioStage(ctx, palette, accent, screenX, screenW, W, H, floorTopY);
      drawHeader();

      drawAIBRollVideoScreen(
        ctx,
        scene,
        accent,
        screenX,
        screenY,
        screenW,
        screenH,
        sceneElapsedSec,
        sceneDurationSec,
        bRollVideo,
        bRollImage,
        18
      );

      drawFullBodyMovingPresenter(ctx, {
        side: isFullBodyLeft ? 'left' : 'right',
        stageWidth: W,
        stageHeight: H,
        sceneElapsedSec,
        accentHex: accent,
        presenterName,
        presenterImage,
        bodyImage,
        bodyId,
        landmarks,
        speechAnim,
      });

      if (showSubtitles) {
        drawSubtitles(ctx, scene.narration, progress, screenX + screenW * 0.5, screenW - 64, W, H, 22);
      }
    }
  } else if (scene.framing === 'split') {
    const floorTopY = Math.round(H * 0.82);
    drawBroadcastStudioStage(ctx, palette, accent, Math.round(W * 0.35), Math.round(W * 0.6), W, H, floorTopY);
    drawHeader();

    if (isVertical) {
      // Vertical Split: Top AI B-Roll Video + Bottom Animated Presenter Portrait
      const pad = 28;
      const topH = Math.round(H * 0.45);
      drawAIBRollVideoScreen(
        ctx,
        scene,
        accent,
        pad,
        60,
        W - pad * 2,
        topH,
        sceneElapsedSec,
        sceneDurationSec,
        bRollVideo,
        bRollImage,
        16
      );

      const py = 60 + topH + 20;
      const ph = H - py - (showSubtitles ? 116 : 36);
      const pw = Math.min(W - pad * 2, Math.round(ph * 0.96));
      const px = (W - pw) * 0.5;
      if (presenterImage) {
        drawAnimatedPresenter(ctx, presenterImage, landmarks, px, py, pw, ph, speechAnim, 18);
      }
      ctx.strokeStyle = speechAnim.isSpeaking ? `${accent}AA` : 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 18);
      ctx.stroke();

      if (showSubtitles) {
        drawSubtitles(ctx, scene.narration, progress, W * 0.5, W - 76, W, H, 18);
      }
    } else {
      // Landscape / Square Split: Left Portrait + Right AI B-Roll Video
      const px = 36;
      const py = 64;
      const pw = Math.round(W * (isSquare ? 0.36 : 0.31));
      const ph = H - 148;
      if (presenterImage) {
        drawAnimatedPresenter(ctx, presenterImage, landmarks, px, py, pw, ph, speechAnim, 16);
      }
      ctx.strokeStyle = speechAnim.isSpeaking ? `${accent}AA` : 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 16);
      ctx.stroke();

      const vx = px + pw + 24;
      const vw = W - vx - 36;
      drawAIBRollVideoScreen(
        ctx,
        scene,
        accent,
        vx,
        py,
        vw,
        ph,
        sceneElapsedSec,
        sceneDurationSec,
        bRollVideo,
        bRollImage,
        16
      );

      if (showSubtitles) {
        drawSubtitles(ctx, scene.narration, progress, W * 0.5, W - 180, W, H, 22);
      }
    }
  } else if (scene.framing === 'pip') {
    // Full-Bleed AI B-Roll Video + Floating Animated Presenter Portrait
    drawAIBRollVideoScreen(
      ctx,
      scene,
      accent,
      0,
      0,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      bRollVideo,
      bRollImage,
      0
    );

    const pipW = isVertical ? Math.round(W * 0.33) : 248;
    const pipH = isVertical ? Math.round(pipW * 1.2) : 296;
    const pipX = W - pipW - 28;
    const pipY = H - pipH - (isVertical && showSubtitles ? 124 : 32);

    if (presenterImage) {
      drawAnimatedPresenter(ctx, presenterImage, landmarks, pipX, pipY, pipW, pipH, speechAnim, 18);
    }
    ctx.strokeStyle = speechAnim.isSpeaking ? accent : 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(pipX, pipY, pipW, pipH, 18);
    ctx.stroke();

    if (showSubtitles) {
      const subCenter = isVertical ? W * 0.5 : (W - pipW - 40) * 0.5;
      const subMax = isVertical ? W - 76 : W - pipW - 140;
      drawSubtitles(ctx, scene.narration, progress, subCenter, subMax, W, H, 22);
    }
  } else {
    // Full-Stage Cinematic Presenter over Subtle AI B-Roll Video Background
    drawAIBRollVideoScreen(
      ctx,
      scene,
      accent,
      0,
      0,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      bRollVideo,
      bRollImage,
      0
    );
    ctx.fillStyle = 'rgba(8, 13, 26, 0.52)';
    ctx.fillRect(0, 0, W, H);

    const pw = isVertical ? Math.round(W * 0.86) : Math.min(560, Math.round(W * 0.62));
    const ph = H - (showSubtitles ? 156 : 108);
    const px = (W - pw) * 0.5;
    const py = 54;
    if (presenterImage) {
      drawAnimatedPresenter(ctx, presenterImage, landmarks, px, py, pw, ph, speechAnim, 20);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 20);
    ctx.stroke();

    if (showSubtitles) {
      drawSubtitles(ctx, scene.narration, progress, W * 0.5, W - 96, W, H, 22);
    }
  }

  // Bottom hairline timeline progress bar
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, H - 4, W, 4);
  ctx.fillStyle = accent;
  ctx.fillRect(0, H - 4, W * progress, 4);
}
