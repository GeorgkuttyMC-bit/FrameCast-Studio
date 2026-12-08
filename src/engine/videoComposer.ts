import { HUMAN_BODY_PRESETS } from '../data/presets';
import {
  FaceLandmarks,
  getVideoDimensions,
  HumanBodyId,
  StoryboardScene,
  VideoAspectRatio,
} from '../types/studio';
import { renderCompositeFrame } from './sceneRenderer';

export interface DecodedSceneAudio {
  sceneId: string;
  buffer: AudioBuffer | null;
  durationSec: number;
}

export interface ExportProgress {
  phase: 'preparing' | 'recording' | 'transcoding' | 'done';
  percent: number;
  message: string;
}

export interface ExportedVideoResult {
  blobUrl: string;
  mimeType: string;
  extension: 'mp4' | 'webm';
  sizeBytes: number;
  usedFfmpeg: boolean;
}

export interface VisemeVector {
  jawOpen: number;
  mouthWide: number;
  lipRound: number;
  energy: number;
  browRaise: number;
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image.'));
    img.src = src;
  });
}

export function loadVideoElement(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const vid = document.createElement('video');
    vid.crossOrigin = 'anonymous';
    vid.muted = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.preload = 'auto';

    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Video preload timeout'));
    }, 9000);

    const cleanup = () => {
      window.clearTimeout(timer);
      vid.onloadeddata = null;
      vid.onerror = null;
    };

    vid.onloadeddata = () => {
      cleanup();
      resolve(vid);
    };
    vid.onerror = () => {
      cleanup();
      reject(new Error('Failed to load B-Roll video'));
    };
    vid.src = src;
    vid.load();
  });
}

/**
 * Converts any portrait URL or high-res uploaded data URL into a compact JPEG data URL
 * (max 720px) so Vision landmark analysis stays fast and well under serverless payload limits.
 */
export async function imageUrlToCompressedDataUrl(src: string, maxDim = 720): Promise<string> {
  const img = await loadImageElement(src);
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(64, Math.round(img.naturalWidth * ratio));
  const h = Math.max(64, Math.round(img.naturalHeight * ratio));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return src;
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.86);
}

export async function decodeSceneAudios(
  audioCtx: AudioContext,
  scenes: StoryboardScene[]
): Promise<DecodedSceneAudio[]> {
  const results: DecodedSceneAudio[] = [];
  for (const scene of scenes) {
    if (scene.audioDataUrl) {
      try {
        const resp = await fetch(scene.audioDataUrl);
        const arrBuf = await resp.arrayBuffer();
        const decoded = await audioCtx.decodeAudioData(arrBuf.slice(0));
        results.push({
          sceneId: scene.id,
          buffer: decoded,
          durationSec: Math.max(1.5, decoded.duration),
        });
        continue;
      } catch {
        // Fallback to estimated duration below
      }
    }
    results.push({
      sceneId: scene.id,
      buffer: null,
      durationSec: Math.max(3, scene.actualAudioDurationSec || scene.estimatedDurationSec || 6),
    });
  }
  return results;
}

/**
 * Samples live Web Audio API analyser data and computes smooth multi-viseme signals
 * (jawOpen, mouthWide, lipRound, energy, browRaise) for lifelike talking-face articulation.
 */
export function sampleSpeechVisemes(
  analyser: AnalyserNode | null,
  timeBuf: Uint8Array<ArrayBuffer>,
  freqBuf: Uint8Array<ArrayBuffer>,
  prev: VisemeVector,
  isSpeakingFallback: boolean,
  timeSec: number
): VisemeVector {
  let targetJaw = 0;
  let targetWide = 0;
  let targetRound = 0;
  let targetEnergy = 0;
  let targetBrow = 0;

  if (analyser) {
    analyser.getByteTimeDomainData(timeBuf);
    analyser.getByteFrequencyData(freqBuf);

    let sumSq = 0;
    for (let i = 0; i < timeBuf.length; i++) {
      const centered = (timeBuf[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / timeBuf.length);

    // Band 1: Low vowel fundamental (OO / OH) bins 1..9
    let lowSum = 0;
    const lowEnd = Math.min(10, freqBuf.length);
    for (let i = 1; i < lowEnd; i++) lowSum += freqBuf[i];
    const lowLevel = lowSum / Math.max(1, (lowEnd - 1) * 255);

    // Band 2: Mid-vowel formant F1/F2 (AH / AE) bins 10..28
    let midSum = 0;
    const midEnd = Math.min(28, freqBuf.length);
    for (let i = lowEnd; i < midEnd; i++) midSum += freqBuf[i];
    const midLevel = midSum / Math.max(1, (midEnd - lowEnd) * 255);

    // Band 3: High spread & fricatives (EE / S / F) bins 28..72
    let highSum = 0;
    const highEnd = Math.min(72, freqBuf.length);
    for (let i = midEnd; i < highEnd; i++) highSum += freqBuf[i];
    const highLevel = highSum / Math.max(1, (highEnd - midEnd) * 255);

    const gatedRms = rms > 0.011 ? Math.min(1, (rms - 0.01) * 6.2) : 0;
    targetEnergy = gatedRms;
    targetJaw = Math.min(1, gatedRms * 0.62 + midLevel * 0.85 + lowLevel * 0.35);
    targetWide = Math.min(1, highLevel * 1.6 + midLevel * 0.35);
    targetRound = Math.min(1, Math.max(0, lowLevel * 1.15 - highLevel * 0.7));
    targetBrow = gatedRms > 0.42 ? Math.min(1, (gatedRms - 0.38) * 1.55) : 0;
  } else if (isSpeakingFallback) {
    const syl = Math.max(0, Math.sin(timeSec * 12.2) * 0.55 + Math.sin(timeSec * 5.1) * 0.45);
    targetEnergy = syl * 0.72;
    targetJaw = syl * 0.68;
    targetWide = Math.abs(Math.cos(timeSec * 6.9)) * 0.55 * syl;
    targetRound = Math.abs(Math.sin(timeSec * 4.3)) * 0.45 * syl;
    targetBrow = syl > 0.58 ? 0.42 : 0;
  }

  const attack = 0.56;
  const release = 0.29;
  const smooth = (curr: number, target: number) =>
    curr + (target - curr) * (target > curr ? attack : release);

  return {
    jawOpen: smooth(prev.jawOpen, targetJaw),
    mouthWide: smooth(prev.mouthWide, targetWide),
    lipRound: smooth(prev.lipRound, targetRound),
    energy: smooth(prev.energy, targetEnergy),
    browRaise: prev.browRaise + (targetBrow - prev.browRaise) * 0.17,
  };
}

/**
 * Renders the full multi-scene animated full-body presenter + AI B-Roll video + synchronized
 * Gemini TTS voice tracks at 1280x720 HD, then runs server-side FFmpeg MP4 assembly when available.
 */
export async function exportFullVideo({
  scenes,
  projectTitle,
  presenterName,
  presenterImageSrc,
  humanBodyId = 'exec-male',
  landmarks,
  showSubtitles,
  aspectRatio = '16:9',
  onProgress,
}: {
  scenes: StoryboardScene[];
  projectTitle: string;
  presenterName: string;
  presenterImageSrc: string;
  humanBodyId?: HumanBodyId;
  landmarks: FaceLandmarks;
  showSubtitles: boolean;
  aspectRatio?: VideoAspectRatio;
  onProgress: (progress: ExportProgress) => void;
}): Promise<ExportedVideoResult> {
  const { width: exportWidth, height: exportHeight } = getVideoDimensions(aspectRatio);

  onProgress({
    phase: 'preparing',
    percent: 4,
    message: `Loading AI human presenter, ${aspectRatio} (${exportWidth}×${exportHeight}) stage, AI B-Roll clips, and voice tracks...`,
  });

  const bodyPreset =
    HUMAN_BODY_PRESETS.find((b) => b.id === humanBodyId) || HUMAN_BODY_PRESETS[0];
  const [presenterImage, bodyImage] = await Promise.all([
    loadImageElement(presenterImageSrc),
    loadImageElement(bodyPreset.imageUrl).catch(() => null),
  ]);

  // Preload B-Roll video & image assets per scene safely (never blocks if one clip is slow)
  const sceneVideoMap = new Map<string, HTMLVideoElement>();
  const sceneImageMap = new Map<string, HTMLImageElement>();

  await Promise.all(
    scenes.map(async (scene) => {
      const media = scene.visual.bRollMedia;
      if (!media) return;
      if (media.videoUrl) {
        try {
          const v = await loadVideoElement(media.videoUrl);
          sceneVideoMap.set(scene.id, v);
          return;
        } catch {
          // Fall through to poster/image
        }
      }
      const imgUrl = media.imageUrl || media.posterUrl;
      if (imgUrl) {
        try {
          const im = await loadImageElement(imgUrl);
          sceneImageMap.set(scene.id, im);
        } catch {
          // Procedural fallback will render seamlessly
        }
      }
    })
  );

  const audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const decodedList = await decodeSceneAudios(audioCtx, scenes);
  const totalDurationSec = decodedList.reduce((acc, item) => acc + item.durationSec, 0);

  const canvas = document.createElement('canvas');
  canvas.width = exportWidth;
  canvas.height = exportHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    await audioCtx.close();
    throw new Error('Could not initialize 2D canvas context for video export.');
  }

  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  const audioDest = audioCtx.createMediaStreamDestination();
  analyser.connect(audioDest);

  const startAudioTime = audioCtx.currentTime + 0.14;
  let offset = 0;
  const sceneTimeline: {
    scene: StoryboardScene;
    startSec: number;
    endSec: number;
    hasAudio: boolean;
  }[] = [];

  for (let i = 0; i < scenes.length; i++) {
    const item = decodedList[i];
    const startSec = offset;
    const endSec = offset + item.durationSec;
    sceneTimeline.push({
      scene: scenes[i],
      startSec,
      endSec,
      hasAudio: Boolean(item.buffer),
    });

    if (item.buffer) {
      const srcNode = audioCtx.createBufferSource();
      srcNode.buffer = item.buffer;
      srcNode.connect(analyser);
      srcNode.start(startAudioTime + startSec);
    }
    offset = endSec;
  }

  const videoStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ]);

  const preferredMimes = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const chosenMime = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const recorder = new MediaRecorder(
    combinedStream,
    chosenMime
      ? { mimeType: chosenMime, videoBitsPerSecond: 4_800_000 }
      : { videoBitsPerSecond: 4_800_000 }
  );

  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  const recordingDone = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: chosenMime || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('MediaRecorder failed during video composition.'));
  });

  const timeBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  const freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  let smoothState: VisemeVector = {
    jawOpen: 0,
    mouthWide: 0,
    lipRound: 0,
    energy: 0,
    browRaise: 0,
  };

  let playingVidId: string | null = null;
  recorder.start(250);

  await new Promise<void>((resolve) => {
    const step = () => {
      const elapsed = Math.max(0, audioCtx.currentTime - startAudioTime);
      if (elapsed >= totalDurationSec + 0.15) {
        resolve();
        return;
      }

      const active =
        sceneTimeline.find((s) => elapsed >= s.startSec && elapsed < s.endSec) ||
        sceneTimeline[sceneTimeline.length - 1];
      const sceneElapsed = Math.max(0, elapsed - active.startSec);
      const sceneDur = active.endSec - active.startSec;

      // Ensure the active scene's B-Roll video is playing smoothly
      if (playingVidId !== active.scene.id) {
        if (playingVidId) {
          sceneVideoMap.get(playingVidId)?.pause();
        }
        const nextVid = sceneVideoMap.get(active.scene.id);
        if (nextVid) {
          nextVid.currentTime = 0;
          nextVid.play().catch(() => {});
        }
        playingVidId = active.scene.id;
      }

      smoothState = sampleSpeechVisemes(
        active.hasAudio ? analyser : null,
        timeBuf,
        freqBuf,
        smoothState,
        !active.hasAudio,
        elapsed
      );

      renderCompositeFrame(ctx, {
        scene: active.scene,
        totalScenes: scenes.length,
        projectTitle,
        presenterName,
        presenterImage,
        bodyImage,
        bodyId: humanBodyId,
        landmarks,
        sceneElapsedSec: sceneElapsed,
        sceneDurationSec: sceneDur,
        speechAnim: {
          timeSec: elapsed,
          jawOpen: smoothState.jawOpen,
          mouthWide: smoothState.mouthWide,
          lipRound: smoothState.lipRound,
          energy: smoothState.energy,
          browRaise: smoothState.browRaise,
          isSpeaking: smoothState.energy > 0.04 || !active.hasAudio,
          emotion: active.scene.emotion,
        },
        showSubtitles,
        bRollVideo: sceneVideoMap.get(active.scene.id) || null,
        bRollImage: sceneImageMap.get(active.scene.id) || null,
      });

      const pct = Math.min(78, Math.round(8 + (elapsed / Math.max(1, totalDurationSec)) * 70));
      onProgress({
        phase: 'recording',
        percent: pct,
        message: `Compositing Scene ${active.scene.sceneNumber} of ${scenes.length} (${elapsed.toFixed(1)}s / ${totalDurationSec.toFixed(1)}s)...`,
      });

      requestAnimationFrame(step);
    };

    requestAnimationFrame(step);
  });

  // Pause & release preloaded B-Roll videos
  sceneVideoMap.forEach((v) => {
    v.pause();
    v.removeAttribute('src');
    v.load();
  });

  recorder.stop();
  const webmBlob = await recordingDone;
  await audioCtx.close();

  onProgress({
    phase: 'transcoding',
    percent: 84,
    message: 'Running FFmpeg Assembly to encode universal H.264 MP4...',
  });

  try {
    const transcodeResp = await fetch('/api/video/transcode-mp4', {
      method: 'POST',
      headers: { 'Content-Type': 'video/webm' },
      body: webmBlob,
    });

    if (transcodeResp.ok) {
      const mp4Blob = await transcodeResp.blob();
      onProgress({
        phase: 'done',
        percent: 100,
        message: 'Final MP4 assembled and ready for download.',
      });
      return {
        blobUrl: URL.createObjectURL(mp4Blob),
        mimeType: 'video/mp4',
        extension: 'mp4',
        sizeBytes: mp4Blob.size,
        usedFfmpeg: true,
      };
    }
  } catch {
    // Graceful fallback to direct WebM download
  }

  onProgress({
    phase: 'done',
    percent: 100,
    message: 'Video rendered and ready for download (WebM).',
  });
  return {
    blobUrl: URL.createObjectURL(webmBlob),
    mimeType: webmBlob.type || 'video/webm',
    extension: 'webm',
    sizeBytes: webmBlob.size,
    usedFfmpeg: false,
  };
}
