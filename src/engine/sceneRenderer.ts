import {
  BRollTheme,
  CameraMotionType,
  FaceLandmarks,
  HumanBodyId,
  StoryboardScene,
} from '../types/studio';
import { drawAnimatedPresenter, SpeechAnimationState } from './faceAnimator';
import {
  computeVRPresenterPose,
  drawFullBodyMovingPresenter,
  VRPresenterPose,
} from './fullBodyPresenter';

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
    surface: 'rgba(15, 23, 42, 0.56)',
    surfaceBorder: 'rgba(148, 163, 184, 0.24)',
    gridColor: 'rgba(148, 163, 184, 0.08)',
    textPrimary: '#F8FAFC',
    textMuted: '#94A3B8',
  },
  slate: {
    bgStart: '#0B1220',
    bgEnd: '#1A2639',
    surface: 'rgba(30, 41, 59, 0.52)',
    surfaceBorder: 'rgba(203, 213, 225, 0.22)',
    gridColor: 'rgba(203, 213, 225, 0.08)',
    textPrimary: '#F8FAFC',
    textMuted: '#CBD5E1',
  },
  cobalt: {
    bgStart: '#071226',
    bgEnd: '#112548',
    surface: 'rgba(15, 34, 72, 0.54)',
    surfaceBorder: 'rgba(147, 197, 253, 0.26)',
    gridColor: 'rgba(147, 197, 253, 0.09)',
    textPrimary: '#F8FAFC',
    textMuted: '#BFDBFE',
  },
  emerald: {
    bgStart: '#061715',
    bgEnd: '#0D2A25',
    surface: 'rgba(9, 44, 40, 0.54)',
    surfaceBorder: 'rgba(110, 231, 183, 0.24)',
    gridColor: 'rgba(110, 231, 183, 0.08)',
    textPrimary: '#F8FAFC',
    textMuted: '#A7F3D0',
  },
  'warm-graphite': {
    bgStart: '#121110',
    bgEnd: '#201D1A',
    surface: 'rgba(38, 34, 30, 0.56)',
    surfaceBorder: 'rgba(214, 211, 209, 0.22)',
    gridColor: 'rgba(214, 211, 209, 0.07)',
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
 * plus optional 3D VR parallax offset/zoom driven by the presenter's walkthrough movement!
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
  motion: CameraMotionType = 'dolly-in',
  extraParallaxX = 0,
  extraParallaxY = 0,
  extraZoom = 1
) {
  if (mediaW <= 0 || mediaH <= 0) return;
  const p = Math.min(1, Math.max(0, elapsedSec / Math.max(4, durationSec)));

  let zoom = 1.08;
  let offsetX = 0;
  let offsetY = 0;

  if (motion === 'dolly-in') {
    zoom = 1.06 + p * 0.12;
  } else if (motion === 'pan-right') {
    zoom = 1.15;
    offsetX = -0.045 + p * 0.09;
  } else if (motion === 'pan-left') {
    zoom = 1.15;
    offsetX = 0.045 - p * 0.09;
  } else if (motion === 'crane-up') {
    zoom = 1.14;
    offsetY = 0.04 - p * 0.08;
  } else {
    zoom = 1.1 + Math.sin(elapsedSec * 0.45) * 0.04;
    offsetX = Math.cos(elapsedSec * 0.35) * 0.025;
  }

  zoom *= extraZoom;
  offsetX += extraParallaxX;
  offsetY += extraParallaxY;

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
 * Used seamlessly while a B-roll video buffers or as a dedicated generative 360° VR motion world.
 */
function drawProceduralCinemaVideo(
  ctx: CanvasRenderingContext2D,
  theme: BRollTheme,
  accent: string,
  x: number,
  y: number,
  w: number,
  h: number,
  t: number,
  parallaxX = 0
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const pxShift = parallaxX * w * 0.9;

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
    const rx = x + pxShift * 0.6 + w * (0.2 + r * 0.32 + Math.sin(t * 0.35 + r * 2) * 0.12);
    const ry = y + h * (0.26 + Math.cos(t * 0.28 + r) * 0.12);
    const rad = Math.max(w, h) * 0.44;
    const lg = ctx.createRadialGradient(rx, ry, 10, rx, ry, rad);
    lg.addColorStop(0, `${accent}36`);
    lg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(x, y, w, h);
  }

  if (theme === 'urban-future') {
    const horizonY = y + h * 0.72;
    for (let layer = 0; layer < 2; layer++) {
      const speed = layer === 0 ? 12 : 24;
      const count = 14;
      const bw = w / count + 14;
      ctx.fillStyle = layer === 0 ? 'rgba(15, 23, 42, 0.72)' : 'rgba(9, 14, 28, 0.9)';
      for (let i = -2; i <= count + 2; i++) {
        const bx =
          x +
          pxShift * (layer === 0 ? 0.45 : 0.9) +
          ((i * (bw - 6) - (t * speed) % (bw - 6)) % (w + bw * 2)) -
          bw * 0.5;
        const bh = (80 + ((Math.abs(i) * 73 + layer * 41) % 165)) * (layer === 0 ? 1.05 : 0.78);
        ctx.fillRect(bx, horizonY - bh, bw - 10, bh + h * 0.3);

        ctx.fillStyle = layer === 0 ? `${accent}33` : 'rgba(248, 250, 252, 0.18)';
        for (let wy = horizonY - bh + 14; wy < horizonY - 14; wy += 18) {
          ctx.fillRect(bx + 8, wy, bw - 26, 3);
        }
        ctx.fillStyle = layer === 0 ? 'rgba(15, 23, 42, 0.72)' : 'rgba(9, 14, 28, 0.9)';
      }
    }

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
    const sunX = x + pxShift * 0.4 + w * (0.68 + Math.sin(t * 0.2) * 0.05);
    const sunY = y + h * 0.32;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 240);
    sunGlow.addColorStop(0, 'rgba(253, 224, 71, 0.55)');
    sunGlow.addColorStop(0.4, `${accent}44`);
    sunGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunGlow;
    ctx.beginPath();
    ctx.arc(sunX, sunY, 240, 0, Math.PI * 2);
    ctx.fill();

    for (let wave = 0; wave < 5; wave++) {
      ctx.beginPath();
      const baseY = y + h * (0.46 + wave * 0.1);
      ctx.moveTo(x, y + h);
      for (let px = 0; px <= w; px += 24) {
        const wy =
          baseY +
          Math.sin((px - pxShift * (0.25 + wave * 0.12)) * 0.008 + t * (1.1 + wave * 0.25) + wave) *
            (22 + wave * 6) +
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
    for (let i = 0; i < 65; i++) {
      const sx = x + (((i * 197 + t * (8 + (i % 5) * 4) + pxShift * 0.5) % w) + w) % w;
      const sy = y + ((i * 113) % h);
      const alpha = 0.25 + 0.55 * Math.abs(Math.sin(t * 1.4 + i));
      ctx.fillStyle = `rgba(248, 250, 252, ${alpha})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (i % 3) * 0.7 + 0.9, 0, Math.PI * 2);
      ctx.fill();
    }

    const limbR = w * 0.95;
    const limbGrad = ctx.createRadialGradient(
      x + w * 0.5 + pxShift * 0.3,
      y + h + limbR * 0.78,
      limbR * 0.85,
      x + w * 0.5 + pxShift * 0.3,
      y + h + limbR * 0.78,
      limbR * 1.05
    );
    limbGrad.addColorStop(0, '#050B18');
    limbGrad.addColorStop(0.86, `${accent}77`);
    limbGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = limbGrad;
    ctx.beginPath();
    ctx.arc(x + w * 0.5 + pxShift * 0.3, y + h + limbR * 0.78, limbR * 1.05, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Cinematic LED Volume Studio Backdrop: Soft depth-of-field architectural bokeh + gentle volumetric network depth
    for (let b = 0; b < 9; b++) {
      const bx =
        x +
        pxShift * (0.3 + (b % 3) * 0.22) +
        w * (0.08 + ((b * 0.13) % 0.84)) +
        Math.sin(t * 0.25 + b * 1.6) * 26;
      const by = y + h * (0.14 + ((b * 0.19) % 0.54)) + Math.cos(t * 0.22 + b) * 18;
      const br = Math.min(w, h) * (0.08 + (b % 3) * 0.045);
      const bokeh = ctx.createRadialGradient(bx, by, 2, bx, by, br);
      bokeh.addColorStop(0, b % 3 === 0 ? 'rgba(248, 250, 252, 0.10)' : `${accent}24`);
      bokeh.addColorStop(0.55, `${accent}0D`);
      bokeh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bokeh;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }

    const nodes: { nx: number; ny: number }[] = [];
    for (let i = 0; i < 14; i++) {
      const depthFactor = 0.35 + (i % 4) * 0.22;
      const nx =
        x +
        pxShift * depthFactor +
        w * (0.08 + ((i * 0.21) % 0.84)) +
        Math.sin(t * 0.45 + i * 1.3) * 28;
      const ny = y + h * (0.12 + ((i * 0.25) % 0.56)) + Math.cos(t * 0.4 + i * 1.7) * 20;
      nodes.push({ nx, ny });
    }

    ctx.lineWidth = 1;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = Math.hypot(nodes[i].nx - nodes[j].nx, nodes[i].ny - nodes[j].ny);
        if (d < 210) {
          ctx.strokeStyle = `${accent}${Math.round((1 - d / 210) * 52)
            .toString(16)
            .padStart(2, '0')}`;
          ctx.beginPath();
          ctx.moveTo(nodes[i].nx, nodes[i].ny);
          ctx.lineTo(nodes[j].nx, nodes[j].ny);
          ctx.stroke();
        }
      }
    }

    for (const n of nodes) {
      ctx.fillStyle = `${accent}AA`;
      ctx.beginPath();
      ctx.arc(n.nx, n.ny, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

/**
 * Draws the full-bleed 360° Volumetric VR World backdrop (real free CC0 B-Roll video ->
 * high-res animated photography -> 60fps procedural cinema) with live 3D camera parallax
 * synchronized to the presenter stepping into and moving through the VR space!
 */
function drawFullBleedVRWorldBackdrop(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  accent: string,
  W: number,
  H: number,
  sceneElapsedSec: number,
  sceneDurationSec: number,
  vrPose: VRPresenterPose,
  bRollVideo?: HTMLVideoElement | null,
  bRollImage?: HTMLImageElement | null
) {
  const motion = scene.visual.cameraMotion || 'dolly-in';
  const theme = scene.visual.bRollTheme || 'tech-network';

  if (bRollVideo && bRollVideo.readyState >= 2 && bRollVideo.videoWidth > 0) {
    drawCoverMediaWithCameraMotion(
      ctx,
      bRollVideo,
      bRollVideo.videoWidth,
      bRollVideo.videoHeight,
      0,
      0,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      motion,
      vrPose.vrCameraParallaxX,
      vrPose.vrCameraParallaxY,
      vrPose.vrCameraZoom
    );
  } else if (bRollImage && bRollImage.complete && bRollImage.naturalWidth > 0) {
    drawCoverMediaWithCameraMotion(
      ctx,
      bRollImage,
      bRollImage.naturalWidth,
      bRollImage.naturalHeight,
      0,
      0,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      motion,
      vrPose.vrCameraParallaxX,
      vrPose.vrCameraParallaxY,
      vrPose.vrCameraZoom
    );
  } else {
    drawProceduralCinemaVideo(
      ctx,
      theme,
      accent,
      0,
      0,
      W,
      H,
      sceneElapsedSec,
      vrPose.vrCameraParallaxX
    );
  }

  // Soft cinematic depth vignette & subtle VR atmosphere tint so floating spatial cards and presenter pop cleanly
  ctx.save();
  const depthVignette = ctx.createRadialGradient(
    W * 0.5,
    H * 0.42,
    Math.min(W, H) * 0.18,
    W * 0.5,
    H * 0.5,
    Math.max(W, H) * 0.78
  );
  depthVignette.addColorStop(0, 'rgba(6, 11, 24, 0.12)');
  depthVignette.addColorStop(0.65, 'rgba(6, 11, 24, 0.34)');
  depthVignette.addColorStop(1, 'rgba(4, 7, 16, 0.72)');
  ctx.fillStyle = depthVignette;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/**
 * Renders a realistic 3D perspective translucent VR Spatial Floor & volumetric light haze
 * so the presenter appears genuinely grounded INSIDE the 3D virtual environment!
 */
function drawVRSpatialFloorAndVolumetrics(
  ctx: CanvasRenderingContext2D,
  accent: string,
  W: number,
  H: number,
  horizonY: number,
  vrPose: VRPresenterPose,
  t: number
) {
  ctx.save();

  // Translucent dark-glass VR stage floor fading smoothly into the 360° background horizon
  const floorGrad = ctx.createLinearGradient(0, horizonY - 26, 0, H);
  floorGrad.addColorStop(0, 'rgba(8, 13, 26, 0)');
  floorGrad.addColorStop(0.18, 'rgba(9, 15, 30, 0.56)');
  floorGrad.addColorStop(0.55, 'rgba(7, 11, 22, 0.78)');
  floorGrad.addColorStop(1, 'rgba(4, 7, 15, 0.92)');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, horizonY - 26, W, H - horizonY + 26);

  // True 1-point perspective VR spatial floor grid responding to camera parallax!
  const vanishX = W * 0.5 + vrPose.vrCameraParallaxX * W * 1.6;
  const vanishY = horizonY - H * 0.08;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, horizonY, W, H - horizonY);
  ctx.clip();

  // Converging depth meridians
  ctx.lineWidth = 1;
  for (let i = -10; i <= 10; i++) {
    const bottomX = vanishX + i * (W * 0.145);
    const alpha = Math.max(0.03, 0.16 - Math.abs(i) * 0.012);
    ctx.strokeStyle = `${accent}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
    ctx.beginPath();
    ctx.moveTo(vanishX, vanishY);
    ctx.lineTo(bottomX, H + 40);
    ctx.stroke();
  }

  // Receding perspective horizontal distance rings (exponentially spaced toward horizon!)
  for (let row = 1; row <= 7; row++) {
    const u = Math.pow(row / 7, 2.05);
    const ry = horizonY + u * (H - horizonY);
    const alpha = 0.04 + u * 0.12;
    ctx.strokeStyle = `rgba(226, 232, 240, ${alpha})`;
    ctx.beginPath();
    ctx.moveTo(0, ry);
    ctx.lineTo(W, ry);
    ctx.stroke();
  }

  // Subtle glowing horizon atmospheric seam
  const horizonGlow = ctx.createLinearGradient(0, horizonY - 8, 0, horizonY + 28);
  horizonGlow.addColorStop(0, 'rgba(0,0,0,0)');
  horizonGlow.addColorStop(0.35, `${accent}36`);
  horizonGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = horizonGlow;
  ctx.fillRect(0, horizonY - 8, W, 36);
  ctx.restore();

  // Subtle volumetric light shafts slanting through the VR environment
  for (let i = 0; i < 2; i++) {
    const beamX = W * (0.28 + i * 0.44) + Math.sin(t * 0.35 + i * 2) * 32;
    const beamGrad = ctx.createLinearGradient(beamX, 0, beamX + 120, H * 0.85);
    beamGrad.addColorStop(0, `${accent}16`);
    beamGrad.addColorStop(0.55, `${accent}08`);
    beamGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(beamX - 70, 0);
    ctx.lineTo(beamX + 80, 0);
    ctx.lineTo(beamX + 230, H * 0.9);
    ctx.lineTo(beamX + 20, H * 0.9);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

interface SpatialVRNode {
  tag: string;
  title: string;
  subtitle: string;
}

function buildSpatialVRNodes(scene: StoryboardScene): SpatialVRNode[] {
  const nodes: SpatialVRNode[] = [];

  // Pull real structured insights from the scene visual spec
  if (scene.visual.metrics && scene.visual.metrics.length > 0) {
    for (const m of scene.visual.metrics.slice(0, 2)) {
      nodes.push({
        tag: 'LIVE METRIC',
        title: m.value,
        subtitle: m.label,
      });
    }
  }

  if (scene.visual.flowNodes && scene.visual.flowNodes.length > 0) {
    for (const fn of scene.visual.flowNodes.slice(0, 3 - nodes.length)) {
      nodes.push({
        tag: 'SYSTEM NODE',
        title: fn.title,
        subtitle: fn.subtitle,
      });
    }
  }

  if (scene.visual.bullets && scene.visual.bullets.length > 0 && nodes.length < 3) {
    for (const b of scene.visual.bullets.slice(0, 3 - nodes.length)) {
      nodes.push({
        tag: 'KEY INSIGHT',
        title: b.slice(0, 44),
        subtitle: scene.visual.kicker || scene.title,
      });
    }
  }

  // Ensure 3 rich spatial VR callouts even on minimal scenes
  if (nodes.length === 0) {
    nodes.push({
      tag: scene.visual.kicker || 'SPATIAL FOCUS',
      title: scene.visual.headline || scene.title,
      subtitle: scene.visual.captionHighlight || scene.visual.subheadline || 'Interactive VR Visual',
    });
  }
  while (nodes.length < 3) {
    const idx = nodes.length;
    nodes.push(
      idx === 1
        ? {
            tag: 'SCENE CONTEXT',
            title: scene.title,
            subtitle: scene.visual.captionHighlight || 'Real-time spatial walkthrough',
          }
        : {
            tag: 'KEY TAKEAWAY',
            title: scene.visual.headline || scene.title,
            subtitle: scene.visual.subheadline || 'AI-directed VR explanation',
          }
    );
  }

  return nodes.slice(0, 3);
}

/**
 * Renders floating 3D-tilted translucent glass holographic VR callout panels INSIDE the scene!
 * Returns the exact world anchor point `(x, y)` of the currently active VR node so the presenter
 * walks beside it, turns toward it, and gestures right to that holographic content element!
 */
function drawFloatingVRHolographicPanels(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  accent: string,
  W: number,
  H: number,
  isPresenterOnLeft: boolean,
  vrPose: VRPresenterPose,
  t: number
): { x: number; y: number } {
  const aspect = W / Math.max(1, H);
  const isVertical = aspect < 0.92;
  const isSquare = aspect >= 0.92 && aspect <= 1.15;

  const nodes = buildSpatialVRNodes(scene);
  const activeIdx = vrPose.activeCalloutIndex % nodes.length;

  // Parallax shift for mid-ground floating holograms (between background world and foreground presenter!)
  const midParallaxX = vrPose.vrCameraParallaxX * W * 0.42;
  const midParallaxY = vrPose.vrCameraParallaxY * H * 0.35;

  // Compute floating spatial card coordinates cleanly away from presenter's head/face
  const panelW = isVertical
    ? Math.round(W * 0.84)
    : isSquare
      ? Math.round(W * 0.44)
      : Math.round(W * 0.37);
  const panelH = isVertical ? 112 : 102;

  const baseX = isVertical
    ? (W - panelW) * 0.5 + midParallaxX * 0.5
    : isPresenterOnLeft
      ? W - panelW - 44 + midParallaxX
      : 44 + midParallaxX;

  const startY = isVertical ? 96 + midParallaxY * 0.4 : 104 + midParallaxY;
  const gapY = isVertical ? 0 : 122;

  // Subtle 3D spatial perspective tilt toward the presenter (skewY simulates angled glass in VR!)
  const skewDir = isVertical ? 0 : isPresenterOnLeft ? -0.045 : 0.045;

  let activeTargetPoint = {
    x: baseX + (isPresenterOnLeft ? 8 : panelW - 8),
    y: startY + panelH * 0.5,
  };

  // Quiet floating chapter title ribbon floating in upper VR space above the spatial cards
  ctx.save();
  const titleX = isVertical ? baseX : baseX;
  const titleY = isVertical ? 76 : 82;
  ctx.fillStyle = accent;
  ctx.fillRect(titleX, titleY - 14, 3, 18);
  ctx.font = '600 16px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif';
  ctx.fillStyle = 'rgba(248, 250, 252, 0.94)';
  ctx.fillText((scene.visual.headline || scene.title).slice(0, 42), titleX + 12, titleY);
  ctx.restore();

  // On Vertical 9:16 / 4:5, display ONLY the active floating VR card in the upper third so the
  // full-body presenter has clean headroom & zero overlap; on 16:9 / 1:1 display all 3 staggered!
  const visibleEntries = isVertical
    ? [{ node: nodes[activeIdx], idx: activeIdx }]
    : nodes.map((node, idx) => ({ node, idx }));

  visibleEntries.forEach(({ node, idx }) => {
    const isActive = idx === activeIdx;
    const floatY = Math.sin(t * 1.4 + idx * 1.9) * 4.0;
    const activePopX = isActive && !isVertical ? (isPresenterOnLeft ? -16 : 16) : 0;
    const staggerX = !isVertical ? (idx === 1 ? (isPresenterOnLeft ? -12 : 12) : 0) : 0;

    const px = baseX + staggerX + activePopX;
    const py = isVertical ? startY + floatY : startY + idx * gapY + floatY;
    const cardScale = isActive ? 1.02 : 0.96;

    if (isActive) {
      activeTargetPoint = {
        x: isVertical ? px + panelW * 0.5 : isPresenterOnLeft ? px + 6 : px + panelW - 6,
        y: isVertical ? py + panelH - 4 : py + panelH * 0.5,
      };
    }

    ctx.save();
    const cx = px + panelW * 0.5;
    const cy = py + panelH * 0.5;
    ctx.translate(cx, cy);
    ctx.transform(1, skewDir, 0, 1, 0, 0);
    ctx.scale(cardScale, cardScale);

    const lx = -panelW * 0.5;
    const ly = -panelH * 0.5;

    // Soft holographic bloom behind active VR spatial card
    if (isActive) {
      const aura = ctx.createRadialGradient(0, 0, 18, 0, 0, panelW * 0.65);
      aura.addColorStop(0, `${accent}36`);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.fillRect(lx - 26, ly - 22, panelW + 52, panelH + 44);
    }

    // Translucent smoked spatial glass card surface
    ctx.fillStyle = isActive ? 'rgba(9, 16, 32, 0.74)' : 'rgba(9, 15, 28, 0.50)';
    ctx.strokeStyle = isActive ? `${accent}CC` : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = isActive ? 1.6 : 1;
    ctx.beginPath();
    ctx.roundRect(lx, ly, panelW, panelH, 14);
    ctx.fill();
    ctx.stroke();

    // Fine glass top sheen
    const sheen = ctx.createLinearGradient(lx, ly, lx + panelW * 0.6, ly + panelH);
    sheen.addColorStop(0, isActive ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.roundRect(lx, ly, panelW, panelH, 14);
    ctx.fill();

    // Spatial corner reticles on the active VR panel
    if (isActive) {
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 1.6;
      const b = 10;
      ctx.beginPath();
      ctx.moveTo(lx + 1, ly + b);
      ctx.lineTo(lx + 1, ly + 1);
      ctx.lineTo(lx + b, ly + 1);
      ctx.moveTo(lx + panelW - b, ly + panelH - 1);
      ctx.lineTo(lx + panelW - 1, ly + panelH - 1);
      ctx.lineTo(lx + panelW - 1, ly + panelH - b);
      ctx.stroke();
    }

    // Vertical accent indicator bar inside glass card
    ctx.fillStyle = isActive ? accent : 'rgba(148, 163, 184, 0.45)';
    ctx.fillRect(lx + 16, ly + 16, 3, panelH - 32);

    // Kicker label
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = isActive ? accent : 'rgba(203, 213, 225, 0.65)';
    ctx.fillText(`0${idx + 1} · ${node.tag.slice(0, 22)}`, lx + 28, ly + 28);

    // Primary Spatial Title
    ctx.font = isActive
      ? '700 17px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif'
      : '600 15px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif';
    ctx.fillStyle = isActive ? '#FFFFFF' : 'rgba(241, 245, 249, 0.84)';
    const titleLines = wrapTextLines(ctx, node.title, panelW - 44, 1);
    if (titleLines[0]) {
      ctx.fillText(titleLines[0], lx + 28, ly + 54);
    }

    // Secondary Spatial Caption
    ctx.font = '400 13px "DM Sans", "Noto Sans Malayalam", sans-serif';
    ctx.fillStyle = isActive ? 'rgba(226, 232, 240, 0.92)' : 'rgba(148, 163, 184, 0.78)';
    const subLines = wrapTextLines(ctx, node.subtitle, panelW - 44, 2);
    subLines.forEach((line, li) => {
      ctx.fillText(line, lx + 28, ly + 74 + li * 16);
    });

    ctx.restore();
  });

  return activeTargetPoint;
}

/**
 * Renders subtle out-of-focus foreground atmospheric dust motes drifting IN FRONT OF the presenter
 * so the human feels genuinely sandwiched INSIDE the 3D VR atmosphere!
 */
function drawVRForegroundDepthParticles(
  ctx: CanvasRenderingContext2D,
  accent: string,
  W: number,
  H: number,
  vrPose: VRPresenterPose,
  t: number
) {
  ctx.save();
  const fgShiftX = vrPose.vrCameraParallaxX * W * 1.45;
  for (let i = 0; i < 14; i++) {
    const seed = i * 137.5;
    const x = (((seed * 7.3 + t * (14 + (i % 4) * 6) + fgShiftX) % (W + 80)) + (W + 80)) % (W + 80) - 40;
    const y = (((seed * 4.1 - t * (6 + (i % 3) * 4)) % H) + H) % H;
    const r = 1.6 + (i % 3) * 1.3;
    const alpha = 0.08 + 0.14 * Math.abs(Math.sin(t * 0.9 + i));
    ctx.fillStyle = i % 2 === 0 ? `rgba(248, 250, 252, ${alpha})` : `${accent}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Legacy framed B-Roll video screen used only for Split / PIP / Full-CloseUp non-VR modes.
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
    drawProceduralCinemaVideo(ctx, theme, accent, x, y, w, h, sceneElapsedSec);
  }

  const scrim = ctx.createLinearGradient(x, y + h - 135, x, y + h);
  scrim.addColorStop(0, 'rgba(8, 13, 26, 0)');
  scrim.addColorStop(1, 'rgba(8, 13, 26, 0.82)');
  ctx.fillStyle = scrim;
  ctx.fillRect(x, y + h - 135, w, 135);

  const labelPadX = 24;
  const labelY = y + h - 24;
  ctx.fillStyle = accent;
  ctx.fillRect(x + labelPadX, labelY - 24, 3, 24);
  ctx.font = '600 18px "Bricolage Grotesque", "Noto Sans Malayalam", sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText((scene.visual.headline || scene.title).slice(0, 44), x + labelPadX + 14, labelY - 6);
  ctx.restore();

  if (borderRadius > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, borderRadius);
    ctx.stroke();
    ctx.restore();
  }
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
  const wallGrad = ctx.createLinearGradient(0, 0, 0, H);
  wallGrad.addColorStop(0, palette.bgStart);
  wallGrad.addColorStop(0.76, palette.bgEnd);
  wallGrad.addColorStop(1, '#060912');
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, H);

  const floorGrad = ctx.createLinearGradient(0, floorTopY, 0, H);
  floorGrad.addColorStop(0, '#131C30');
  floorGrad.addColorStop(0.28, '#0B111E');
  floorGrad.addColorStop(1, '#050810');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorTopY, W, H - floorTopY);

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

  ctx.fillStyle = 'rgba(8, 12, 22, 0.84)';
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
    ctx.fillStyle = 'rgba(241, 245, 249, 0.82)';
    ctx.fillText(projectTitle.slice(0, isVertical ? 36 : 62), 32, 34);
    const counterText = `0${scene.sceneNumber} / 0${totalScenes}`;
    ctx.font = '500 13px "JetBrains Mono", monospace';
    ctx.fillText(counterText, W - 32 - ctx.measureText(counterText).width, 34);
    ctx.restore();
  };

  if (isFullBodyLeft || isFullBodyRight) {
    // =========================================================================
    // FLAGSHIP IMMERSIVE VR SPATIAL CONTENT STAGE (16:9, 9:16, 1:1, 4:5)
    // Presenter walks INTO the 360° volumetric AI B-Roll world, moves beside
    // floating 3D holographic spatial panels, gestures to explain them, and
    // steps forward toward the viewer with realistic alternating human gait!
    // =========================================================================
    const side: 'left' | 'right' = isFullBodyLeft ? 'left' : 'right';
    const bottomReservePx = isVertical ? (showSubtitles ? 114 : 52) : 44;

    const vrPose = computeVRPresenterPose(
      side,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      speechAnim.energy,
      speechAnim.isSpeaking,
      bottomReservePx
    );

    // 1. Full-Bleed 360° Volumetric VR World Backdrop with 3D Camera Parallax
    drawFullBleedVRWorldBackdrop(
      ctx,
      scene,
      accent,
      W,
      H,
      sceneElapsedSec,
      sceneDurationSec,
      vrPose,
      bRollVideo,
      bRollImage
    );

    // 2. 3D Perspective Translucent VR Floor Grid & Volumetric Light Shafts
    const horizonY = Math.round(H * (isVertical ? 0.77 : 0.72));
    drawVRSpatialFloorAndVolumetrics(ctx, accent, W, H, horizonY, vrPose, speechAnim.timeSec);

    // 3. Quiet Top Header
    drawHeader();

    // 4. Floating 3D-Tilted Holographic Spatial Content Panels INSIDE the VR World
    const activeTargetPoint = drawFloatingVRHolographicPanels(
      ctx,
      scene,
      accent,
      W,
      H,
      isFullBodyLeft,
      vrPose,
      speechAnim.timeSec
    );

    // 5. Photorealistic Full-Body Human Presenter Walking & Explaining Inside the VR Scene
    const baseBodyScale = isVertical
      ? aspect < 0.65
        ? 0.96
        : 0.86
      : isSquare
        ? 1.16
        : 1.02;

    drawFullBodyMovingPresenter(ctx, {
      side,
      stageWidth: W,
      stageHeight: H,
      sceneElapsedSec,
      sceneDurationSec,
      accentHex: accent,
      presenterName,
      presenterImage,
      bodyImage,
      bodyId,
      landmarks,
      speechAnim,
      vrPose,
      vrTargetPoint: activeTargetPoint,
      bodyScale: baseBodyScale,
      bottomReservePx,
    });

    // 6. Foreground Atmospheric VR Depth Dust passing IN FRONT of the presenter
    drawVRForegroundDepthParticles(ctx, accent, W, H, vrPose, speechAnim.timeSec);

    // 7. Synchronized Subtitles
    if (showSubtitles) {
      const subCenterX = isVertical
        ? W * 0.5
        : isFullBodyLeft
          ? W * 0.66
          : W * 0.34;
      const subMaxW = isVertical ? W - 76 : W * 0.56;
      drawSubtitles(ctx, scene.narration, progress, subCenterX, subMaxW, W, H, isVertical ? 18 : 22);
    }
  } else if (scene.framing === 'split') {
    const floorTopY = Math.round(H * 0.82);
    drawBroadcastStudioStage(ctx, palette, accent, Math.round(W * 0.35), Math.round(W * 0.6), W, H, floorTopY);
    drawHeader();

    if (isVertical) {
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
