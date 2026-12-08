import { FaceLandmarks, StoryboardScene } from '../types/studio';
import { renderCompositeFrame, VIDEO_HEIGHT, VIDEO_WIDTH } from './sceneRenderer';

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

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load presenter image.'));
    img.src = src;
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
 * Samples live Web Audio API analyser data and computes smooth viseme signals
 * (jawOpen, mouthWide, energy, browRaise) for realistic lip-sync animation.
 */
export function sampleSpeechVisemes(
  analyser: AnalyserNode | null,
  timeBuf: Uint8Array<ArrayBuffer>,
  freqBuf: Uint8Array<ArrayBuffer>,
  prev: { jawOpen: number; mouthWide: number; energy: number; browRaise: number },
  isSpeakingFallback: boolean,
  timeSec: number
): { jawOpen: number; mouthWide: number; energy: number; browRaise: number } {
  let targetJaw = 0;
  let targetWide = 0;
  let targetEnergy = 0;
  let targetBrow = 0;

  if (analyser) {
    analyser.getByteTimeDomainData(timeBuf);
    analyser.getByteFrequencyData(freqBuf);

    // RMS amplitude from waveform
    let sumSq = 0;
    for (let i = 0; i < timeBuf.length; i++) {
      const centered = (timeBuf[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / timeBuf.length);

    // Low-mid vowel formant energy (roughly bins 2..24) vs higher fricative energy (25..72)
    let vowelSum = 0;
    const vowelEnd = Math.min(24, freqBuf.length);
    for (let i = 2; i < vowelEnd; i++) {
      vowelSum += freqBuf[i];
    }
    const vowelLevel = vowelSum / Math.max(1, (vowelEnd - 2) * 255);

    let highSum = 0;
    const highEnd = Math.min(72, freqBuf.length);
    for (let i = vowelEnd; i < highEnd; i++) {
      highSum += freqBuf[i];
    }
    const highLevel = highSum / Math.max(1, (highEnd - vowelEnd) * 255);

    const gatedRms = rms > 0.012 ? Math.min(1, (rms - 0.01) * 5.8) : 0;
    targetEnergy = gatedRms;
    targetJaw = Math.min(1, gatedRms * 0.68 + vowelLevel * 0.85);
    targetWide = Math.min(1, highLevel * 1.4 + gatedRms * 0.3);
    targetBrow = gatedRms > 0.45 ? Math.min(1, (gatedRms - 0.4) * 1.5) : 0;
  } else if (isSpeakingFallback) {
    // Rhythmic syllable envelope when previewing without audio
    const syl = Math.max(0, Math.sin(timeSec * 12.5) * 0.55 + Math.sin(timeSec * 5.3) * 0.45);
    targetEnergy = syl * 0.7;
    targetJaw = syl * 0.65;
    targetWide = Math.abs(Math.cos(timeSec * 7.1)) * 0.45;
    targetBrow = syl > 0.6 ? 0.4 : 0;
  }

  // Asymmetric attack/release smoothing for crisp natural mouth closure
  const attack = 0.52;
  const release = 0.28;
  const smooth = (curr: number, target: number) =>
    curr + (target - curr) * (target > curr ? attack : release);

  return {
    jawOpen: smooth(prev.jawOpen, targetJaw),
    mouthWide: smooth(prev.mouthWide, targetWide),
    energy: smooth(prev.energy, targetEnergy),
    browRaise: prev.browRaise + (targetBrow - prev.browRaise) * 0.16,
  };
}

/**
 * Renders the full multi-scene animated presenter video + synchronized Gemini TTS
 * voice tracks at 1280x720 HD, then runs server-side FFmpeg MP4 assembly when available.
 */
export async function exportFullVideo({
  scenes,
  projectTitle,
  presenterName,
  presenterImageSrc,
  landmarks,
  showSubtitles,
  onProgress,
}: {
  scenes: StoryboardScene[];
  projectTitle: string;
  presenterName: string;
  presenterImageSrc: string;
  landmarks: FaceLandmarks;
  showSubtitles: boolean;
  onProgress: (progress: ExportProgress) => void;
}): Promise<ExportedVideoResult> {
  onProgress({
    phase: 'preparing',
    percent: 4,
    message: 'Loading presenter portrait and decoding scene narration tracks...',
  });

  const presenterImage = await loadImageElement(presenterImageSrc);
  const audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const decodedList = await decodeSceneAudios(audioCtx, scenes);
  const totalDurationSec = decodedList.reduce((acc, item) => acc + item.durationSec, 0);

  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_WIDTH;
  canvas.height = VIDEO_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    await audioCtx.close();
    throw new Error('Could not initialize 2D canvas context for video export.');
  }

  // Audio graph: scene buffers -> analyser -> mediaStreamDestination (no speakers blast during render)
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  const audioDest = audioCtx.createMediaStreamDestination();
  analyser.connect(audioDest);

  // Schedule all scene audio clips sequentially
  const startAudioTime = audioCtx.currentTime + 0.12;
  let offset = 0;
  const sceneTimeline: { scene: StoryboardScene; startSec: number; endSec: number; hasAudio: boolean }[] = [];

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

  // Combine video + audio stream into MediaRecorder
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
    chosenMime ? { mimeType: chosenMime, videoBitsPerSecond: 4_500_000 } : { videoBitsPerSecond: 4_500_000 }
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
  let smoothState = { jawOpen: 0, mouthWide: 0, energy: 0, browRaise: 0 };

  recorder.start(250);

  // Drive frame-accurate real-time render loop synced to audioCtx.currentTime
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
        landmarks,
        sceneElapsedSec: sceneElapsed,
        sceneDurationSec: sceneDur,
        speechAnim: {
          timeSec: elapsed,
          jawOpen: smoothState.jawOpen,
          mouthWide: smoothState.mouthWide,
          energy: smoothState.energy,
          browRaise: smoothState.browRaise,
          isSpeaking: smoothState.energy > 0.04 || !active.hasAudio,
          emotion: active.scene.emotion,
        },
        showSubtitles,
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

  recorder.stop();
  const webmBlob = await recordingDone;
  await audioCtx.close();

  // Attempt server-side FFmpeg Assembly -> universal H.264/AAC MP4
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
