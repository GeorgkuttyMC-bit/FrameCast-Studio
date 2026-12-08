import { FaceLandmarks, StoryboardScene } from '../types/studio';
import { drawAnimatedPresenter, SpeechAnimationState } from './faceAnimator';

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
    bgStart: '#0B1120',
    bgEnd: '#111C35',
    surface: 'rgba(30, 41, 59, 0.58)',
    surfaceBorder: 'rgba(148, 163, 184, 0.2)',
    gridColor: 'rgba(148, 163, 184, 0.06)',
    textPrimary: '#F8FAFC',
    textMuted: '#94A3B8',
  },
  slate: {
    bgStart: '#0F172A',
    bgEnd: '#1E293B',
    surface: 'rgba(51, 65, 85, 0.42)',
    surfaceBorder: 'rgba(203, 213, 225, 0.16)',
    gridColor: 'rgba(203, 213, 225, 0.055)',
    textPrimary: '#F8FAFC',
    textMuted: '#CBD5E1',
  },
  cobalt: {
    bgStart: '#0A162E',
    bgEnd: '#13284F',
    surface: 'rgba(30, 58, 138, 0.34)',
    surfaceBorder: 'rgba(147, 197, 253, 0.22)',
    gridColor: 'rgba(147, 197, 253, 0.06)',
    textPrimary: '#F8FAFC',
    textMuted: '#BFDBFE',
  },
  emerald: {
    bgStart: '#071B18',
    bgEnd: '#0F2E28',
    surface: 'rgba(17, 94, 89, 0.28)',
    surfaceBorder: 'rgba(110, 231, 183, 0.2)',
    gridColor: 'rgba(110, 231, 183, 0.05)',
    textPrimary: '#F8FAFC',
    textMuted: '#A7F3D0',
  },
  'warm-graphite': {
    bgStart: '#141312',
    bgEnd: '#23201D',
    surface: 'rgba(68, 64, 60, 0.38)',
    surfaceBorder: 'rgba(214, 211, 209, 0.18)',
    gridColor: 'rgba(214, 211, 209, 0.05)',
    textPrimary: '#FAFAF9',
    textMuted: '#D6D3D1',
  },
};

function easeOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - c, 3);
}

function safeAccent(hex?: string): string {
  if (hex && /^#[0-9a-fA-F]{6}$/.test(hex.trim())) return hex.trim();
  return '#3B82F6';
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 4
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
        // Append remaining truncated nicely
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

function drawAnimatedBackdrop(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  palette: MoodPalette,
  accent: string,
  sceneElapsedSec: number
) {
  const bgGrad = ctx.createLinearGradient(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
  bgGrad.addColorStop(0, palette.bgStart);
  bgGrad.addColorStop(1, palette.bgEnd);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);

  // Subtle architectural parallax grid (B-roll motion layer)
  const driftX = (sceneElapsedSec * 14) % 48;
  const driftY = (sceneElapsedSec * 8) % 48;
  ctx.save();
  ctx.strokeStyle = palette.gridColor;
  ctx.lineWidth = 1;
  for (let x = -48 + driftX; x < VIDEO_WIDTH + 48; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, VIDEO_HEIGHT);
    ctx.stroke();
  }
  for (let y = -48 + driftY; y < VIDEO_HEIGHT + 48; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(VIDEO_WIDTH, y);
    ctx.stroke();
  }

  // Ambient soft studio illumination glow
  const glowX = VIDEO_WIDTH * (0.72 + Math.sin(sceneElapsedSec * 0.45) * 0.05);
  const glowY = VIDEO_HEIGHT * (0.25 + Math.cos(sceneElapsedSec * 0.35) * 0.04);
  const glow = ctx.createRadialGradient(glowX, glowY, 20, glowX, glowY, 440);
  glow.addColorStop(0, `${accent}24`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
  ctx.restore();
}

function drawVisualAssetPanel(
  ctx: CanvasRenderingContext2D,
  scene: StoryboardScene,
  palette: MoodPalette,
  accent: string,
  x: number,
  y: number,
  w: number,
  h: number,
  sceneElapsedSec: number
) {
  const { visual } = scene;
  const enter = easeOutCubic(sceneElapsedSec / 0.55);

  ctx.save();
  ctx.globalAlpha = enter;

  // Header kicker + hairline accent
  const padX = 36;
  const contentX = x + padX;
  const contentW = w - padX * 2;
  let cursorY = y + 34;

  ctx.fillStyle = accent;
  ctx.fillRect(contentX, cursorY - 10, 28, 3);

  ctx.font = '600 13px "JetBrains Mono", monospace';
  ctx.fillStyle = palette.textMuted;
  ctx.fillText((visual.kicker || `Scene 0${scene.sceneNumber}`).slice(0, 44), contentX + 38, cursorY - 5);

  cursorY += 34;

  // Display headline
  ctx.font = '700 34px "Bricolage Grotesque", sans-serif';
  ctx.fillStyle = palette.textPrimary;
  const headLines = wrapTextLines(ctx, visual.headline || scene.title, contentW, 2);
  for (const line of headLines) {
    ctx.fillText(line, contentX, cursorY);
    cursorY += 42;
  }

  // Subheadline
  if (visual.subheadline) {
    ctx.font = '400 17px "DM Sans", sans-serif';
    ctx.fillStyle = palette.textMuted;
    const subLines = wrapTextLines(ctx, visual.subheadline, contentW, 2);
    for (const line of subLines) {
      ctx.fillText(line, contentX, cursorY);
      cursorY += 24;
    }
  }

  cursorY += 18;
  const bodyHeight = Math.max(140, y + h - cursorY - 24);

  // Render specialized visual asset body based on visual.kind
  if (visual.kind === 'data-chart' && visual.chartData && visual.chartData.length > 0) {
    const items = visual.chartData.slice(0, 5);
    const maxVal = Math.max(...items.map((d) => Math.abs(d.value) || 1), 1);
    const rowH = Math.min(58, (bodyHeight - 16) / items.length);

    items.forEach((item, idx) => {
      const barEnter = easeOutCubic((sceneElapsedSec - idx * 0.12) / 0.65);
      const rowY = cursorY + idx * rowH;

      ctx.font = '500 15px "DM Sans", sans-serif';
      ctx.fillStyle = palette.textPrimary;
      ctx.fillText(item.label.slice(0, 28), contentX, rowY + 18);

      const valLabel = `${item.value}${item.unit ? ` ${item.unit}` : ''}`;
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = accent;
      const valW = ctx.measureText(valLabel).width;
      ctx.fillText(valLabel, contentX + contentW - valW, rowY + 18);

      // Bar track
      const trackY = rowY + 28;
      const trackH = 12;
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.roundRect(contentX, trackY, contentW, trackH, 6);
      ctx.fill();

      // Animated rising bar fill
      const fillW = Math.max(12, (Math.abs(item.value) / maxVal) * contentW * barEnter);
      ctx.fillStyle = idx === 0 ? accent : `${accent}CC`;
      ctx.beginPath();
      ctx.roundRect(contentX, trackY, fillW, trackH, 6);
      ctx.fill();
    });
  } else if (
    (visual.kind === 'architecture-flow' || visual.kind === 'timeline-roadmap') &&
    visual.flowNodes &&
    visual.flowNodes.length > 0
  ) {
    const nodes = visual.flowNodes.slice(0, 4);
    const isTimeline = visual.kind === 'timeline-roadmap';
    const gap = 16;
    const nodeH = Math.min(72, (bodyHeight - gap * (nodes.length - 1)) / nodes.length);

    nodes.forEach((node, idx) => {
      const stepEnter = easeOutCubic((sceneElapsedSec - idx * 0.14) / 0.55);
      const ny = cursorY + idx * (nodeH + gap) + (1 - stepEnter) * 14;

      ctx.save();
      ctx.globalAlpha = stepEnter;

      // Connector line between nodes
      if (idx < nodes.length - 1) {
        const lineX = contentX + 20;
        ctx.strokeStyle = `${accent}66`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lineX, ny + nodeH);
        ctx.lineTo(lineX, ny + nodeH + gap);
        ctx.stroke();

        // Animated flow signal dot
        const pulsePos = (sceneElapsedSec * 1.4 + idx * 0.35) % 1;
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(lineX, ny + nodeH + gap * pulsePos, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Node container
      ctx.fillStyle = palette.surface;
      ctx.strokeStyle = palette.surfaceBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(contentX, ny, contentW, nodeH, 10);
      ctx.fill();
      ctx.stroke();

      // Step index circle
      ctx.fillStyle = `${accent}26`;
      ctx.beginPath();
      ctx.arc(contentX + 22, ny + nodeH * 0.5, 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.fillStyle = accent;
      const idxText = isTimeline ? `0${idx + 1}` : `${idx + 1}`;
      ctx.fillText(idxText, contentX + (isTimeline ? 14 : 18), ny + nodeH * 0.5 + 4);

      ctx.font = '600 17px "Bricolage Grotesque", sans-serif';
      ctx.fillStyle = palette.textPrimary;
      ctx.fillText(node.title.slice(0, 46), contentX + 48, ny + nodeH * 0.44);

      ctx.font = '400 14px "DM Sans", sans-serif';
      ctx.fillStyle = palette.textMuted;
      ctx.fillText(node.subtitle.slice(0, 68), contentX + 48, ny + nodeH * 0.76);
      ctx.restore();
    });
  } else if (visual.kind === 'editorial-quote') {
    const quoteBoxH = Math.min(180, bodyHeight * 0.65);
    ctx.fillStyle = palette.surface;
    ctx.strokeStyle = palette.surfaceBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(contentX, cursorY, contentW, quoteBoxH, 12);
    ctx.fill();
    ctx.stroke();

    ctx.font = '600 24px "Bricolage Grotesque", sans-serif';
    ctx.fillStyle = palette.textPrimary;
    const qText = visual.captionHighlight || visual.bullets[0] || visual.subheadline;
    const qLines = wrapTextLines(ctx, `"${qText}"`, contentW - 48, 3);
    qLines.forEach((line, i) => {
      ctx.fillText(line, contentX + 24, cursorY + 48 + i * 34);
    });

    if (visual.metrics && visual.metrics.length > 0) {
      drawMetricsRow(
        ctx,
        visual.metrics.slice(0, 3),
        palette,
        accent,
        contentX,
        cursorY + quoteBoxH + 20,
        contentW
      );
    }
  } else {
    // Default rich executive slide (slide-bullets or comparison-grid)
    const bullets = (visual.bullets && visual.bullets.length > 0 ? visual.bullets : [scene.title]).slice(
      0,
      4
    );
    const hasMetrics = visual.metrics && visual.metrics.length > 0;
    const bulletAreaH = hasMetrics ? bodyHeight - 96 : bodyHeight - 10;
    const rowH = Math.min(64, bulletAreaH / bullets.length);

    bullets.forEach((bullet, idx) => {
      const bEnter = easeOutCubic((sceneElapsedSec - idx * 0.12) / 0.5);
      const by = cursorY + idx * rowH + (1 - bEnter) * 10;

      ctx.save();
      ctx.globalAlpha = bEnter;
      ctx.fillStyle = palette.surface;
      ctx.strokeStyle = palette.surfaceBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(contentX, by, contentW, rowH - 10, 10);
      ctx.fill();
      ctx.stroke();

      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.fillStyle = accent;
      ctx.fillText(`0${idx + 1}`, contentX + 18, by + (rowH - 10) * 0.5 + 5);

      ctx.font = '500 16px "DM Sans", sans-serif';
      ctx.fillStyle = palette.textPrimary;
      const bLines = wrapTextLines(ctx, bullet, contentW - 68, 2);
      const startTextY = bLines.length > 1 ? by + 23 : by + (rowH - 10) * 0.5 + 5;
      bLines.forEach((bl, li) => {
        ctx.fillText(bl, contentX + 52, startTextY + li * 20);
      });
      ctx.restore();
    });

    if (hasMetrics) {
      drawMetricsRow(
        ctx,
        visual.metrics.slice(0, 3),
        palette,
        accent,
        contentX,
        cursorY + bullets.length * rowH + 10,
        contentW
      );
    }
  }

  ctx.restore();
}

function drawMetricsRow(
  ctx: CanvasRenderingContext2D,
  metrics: { label: string; value: string }[],
  palette: MoodPalette,
  accent: string,
  x: number,
  y: number,
  w: number
) {
  if (metrics.length === 0) return;
  const gap = 14;
  const cardW = (w - gap * (metrics.length - 1)) / metrics.length;
  const cardH = 74;

  metrics.forEach((m, idx) => {
    const cx = x + idx * (cardW + gap);
    ctx.fillStyle = palette.surface;
    ctx.strokeStyle = palette.surfaceBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cx, y, cardW, cardH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.font = '700 22px "JetBrains Mono", monospace';
    ctx.fillStyle = accent;
    ctx.fillText(m.value.slice(0, 16), cx + 16, y + 34);

    ctx.font = '400 13px "DM Sans", sans-serif';
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(m.label.slice(0, 26), cx + 16, y + 57);
  });
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
  narration: string,
  progress: number,
  framing: StoryboardScene['framing']
) {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return;

  // Show a crisp rolling 11-word window aligned with audio playback progress
  const chunkSize = 11;
  const totalChunks = Math.max(1, Math.ceil(words.length / chunkSize));
  const chunkIdx = Math.min(totalChunks - 1, Math.floor(Math.max(0, Math.min(0.999, progress)) * totalChunks));
  const visibleWords = words.slice(chunkIdx * chunkSize, (chunkIdx + 1) * chunkSize).join(' ');

  ctx.save();
  ctx.font = '500 20px "DM Sans", sans-serif';
  const maxW = framing === 'pip' ? VIDEO_WIDTH - 360 : VIDEO_WIDTH - 220;
  const lines = wrapTextLines(ctx, visibleWords, maxW, 2);

  const lineH = 28;
  const boxH = lines.length * lineH + 22;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 160);
  const boxW = Math.min(maxW + 44, widest + 48);

  const centerX = framing === 'pip' ? (VIDEO_WIDTH - 260) * 0.5 : VIDEO_WIDTH * 0.5;
  const boxX = centerX - boxW * 0.5;
  const boxY = VIDEO_HEIGHT - boxH - 28;

  ctx.fillStyle = 'rgba(11, 15, 23, 0.82)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 10);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  lines.forEach((line, i) => {
    ctx.fillText(line, centerX, boxY + 29 + i * lineH);
  });
  ctx.restore();
}

export interface RenderFrameOptions {
  scene: StoryboardScene;
  totalScenes: number;
  projectTitle: string;
  presenterName: string;
  presenterImage: HTMLImageElement | null;
  landmarks: FaceLandmarks;
  sceneElapsedSec: number;
  sceneDurationSec: number;
  speechAnim: SpeechAnimationState;
  showSubtitles: boolean;
}

export function renderCompositeFrame(ctx: CanvasRenderingContext2D, opts: RenderFrameOptions) {
  const {
    scene,
    totalScenes,
    projectTitle,
    presenterName,
    presenterImage,
    landmarks,
    sceneElapsedSec,
    sceneDurationSec,
    speechAnim,
    showSubtitles,
  } = opts;

  const palette = MOOD_PALETTES[scene.visual.backgroundMood] || MOOD_PALETTES.midnight;
  const accent = safeAccent(scene.visual.accentHex);
  const progress = sceneDurationSec > 0 ? Math.min(1, sceneElapsedSec / sceneDurationSec) : 0;

  // 1. Background + animated motion grid
  drawAnimatedBackdrop(ctx, scene, palette, accent, sceneElapsedSec);

  // 2. Top subtle studio header strip
  ctx.save();
  ctx.font = '600 13px "DM Sans", sans-serif';
  ctx.fillStyle = palette.textMuted;
  ctx.fillText(projectTitle.slice(0, 62), 36, 34);

  const counterText = `0${scene.sceneNumber} / 0${totalScenes}`;
  ctx.font = '500 13px "JetBrains Mono", monospace';
  const cw = ctx.measureText(counterText).width;
  ctx.fillText(counterText, VIDEO_WIDTH - 36 - cw, 34);

  // Hairline header rule
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(36, 46, VIDEO_WIDTH - 72, 1);
  ctx.restore();

  // 3. Layout composition based on scene.framing
  if (scene.framing === 'split') {
    const stageTop = 64;
    const stageH = VIDEO_HEIGHT - 160;
    const leftW = 430;

    // Left: Talking Presenter Frame
    const px = 36;
    const py = stageTop;
    const pw = leftW;
    const ph = stageH;

    if (presenterImage) {
      drawAnimatedPresenter(ctx, presenterImage, landmarks, px, py, pw, ph, speechAnim, 16);
    }

    // Crisp hairline border around presenter
    ctx.strokeStyle = speechAnim.isSpeaking ? `${accent}AA` : 'rgba(255,255,255,0.16)';
    ctx.lineWidth = speechAnim.isSpeaking ? 2 : 1;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 16);
    ctx.stroke();

    // Subtle presenter nameplate & live voice bars inside bottom of portrait
    const plateGrad = ctx.createLinearGradient(px, py + ph - 88, px, py + ph);
    plateGrad.addColorStop(0, 'rgba(11,15,23,0)');
    plateGrad.addColorStop(1, 'rgba(11,15,23,0.82)');
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 16);
    ctx.clip();
    ctx.fillStyle = plateGrad;
    ctx.fillRect(px, py + ph - 92, pw, 92);

    ctx.font = '600 15px "Bricolage Grotesque", sans-serif';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(presenterName, px + 18, py + ph - 22);

    // Mini real-time audio spectrum bars
    const barCount = 5;
    for (let b = 0; b < barCount; b++) {
      const wave = speechAnim.isSpeaking
        ? 4 + Math.abs(Math.sin(speechAnim.timeSec * 11 + b * 1.3)) * (16 * speechAnim.energy + 4)
        : 4;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(px + pw - 52 + b * 7, py + ph - 22 - wave, 4, wave, 2);
      ctx.fill();
    }
    ctx.restore();

    // Right: HD Visual Asset Panel
    const vx = px + pw + 24;
    const vw = VIDEO_WIDTH - vx - 36;
    drawVisualAssetPanel(ctx, scene, palette, accent, vx, py, vw, ph, sceneElapsedSec);
  } else if (scene.framing === 'pip') {
    // Full-width visual canvas
    drawVisualAssetPanel(
      ctx,
      scene,
      palette,
      accent,
      28,
      62,
      VIDEO_WIDTH - 290,
      VIDEO_HEIGHT - 155,
      sceneElapsedSec
    );

    // Floating studio presenter PiP card (bottom-right)
    const pipW = 248;
    const pipH = 296;
    const pipX = VIDEO_WIDTH - pipW - 36;
    const pipY = VIDEO_HEIGHT - pipH - 36;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.roundRect(pipX, pipY, pipW, pipH, 18);
    ctx.fill();
    ctx.restore();

    if (presenterImage) {
      drawAnimatedPresenter(ctx, presenterImage, landmarks, pipX, pipY, pipW, pipH, speechAnim, 18);
    }

    ctx.strokeStyle = speechAnim.isSpeaking ? accent : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = speechAnim.isSpeaking ? 2.5 : 1.5;
    ctx.beginPath();
    ctx.roundRect(pipX, pipY, pipW, pipH, 18);
    ctx.stroke();
  } else {
    // Full-stage talking presenter with editorial lower-third card
    const pw = 620;
    const ph = VIDEO_HEIGHT - 132;
    const px = (VIDEO_WIDTH - pw) * 0.5;
    const py = 62;

    if (presenterImage) {
      drawAnimatedPresenter(ctx, presenterImage, landmarks, px, py, pw, ph, speechAnim, 20);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 20);
    ctx.stroke();

    // Editorial side callout card on top-left
    ctx.save();
    ctx.fillStyle = 'rgba(11, 15, 23, 0.78)';
    ctx.strokeStyle = palette.surfaceBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(36, 86, 278, 128, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(54, 106, 24, 3);
    ctx.font = '600 12px "JetBrains Mono", monospace';
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(scene.visual.kicker.slice(0, 26), 86, 111);

    ctx.font = '700 20px "Bricolage Grotesque", sans-serif';
    ctx.fillStyle = '#F8FAFC';
    const fullHead = wrapTextLines(ctx, scene.visual.headline || scene.title, 242, 3);
    fullHead.forEach((l, i) => {
      ctx.fillText(l, 54, 142 + i * 26);
    });
    ctx.restore();
  }

  // 4. Synchronized Subtitles
  if (showSubtitles) {
    drawSubtitles(ctx, scene.narration, progress, scene.framing);
  }

  // 5. Bottom hairline scene progress bar
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, VIDEO_HEIGHT - 4, VIDEO_WIDTH, 4);
  ctx.fillStyle = accent;
  ctx.fillRect(0, VIDEO_HEIGHT - 4, VIDEO_WIDTH * progress, 4);
}
