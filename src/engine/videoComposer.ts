import { getVideoDimensions, StoryboardScene, VideoAspectRatio } from '../types/studio';
import { renderStudioFrame } from './sceneRenderer';

export interface ExportProgress {
  phase: 'preparing' | 'recording' | 'transcoding' | 'done';
  percent: number;
  message: string;
}

export interface ExportedVideoResult {
  blobUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  transcodedToMp4: boolean;
}

interface LoadedSceneMedia {
  video: HTMLVideoElement | null;
  image: HTMLImageElement | null;
  secondaryImage: HTMLImageElement | null;
}

export function loadImageElement(src: string, timeoutMs = 8000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const finish = (val: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(val);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img.naturalWidth > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function loadVideoElement(src: string, timeoutMs = 9500): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    const finish = (result: HTMLVideoElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);

    video.oncanplay = () => {
      if (video.videoWidth > 0) finish(video);
    };
    video.onloadeddata = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) finish(video);
    };
    video.onerror = () => finish(null);
    video.src = src;
    video.load();
  });
}

async function decodeSceneAudio(
  audioCtx: AudioContext,
  dataUrl: string
): Promise<AudioBuffer | null> {
  try {
    const resp = await fetch(dataUrl);
    const arr = await resp.arrayBuffer();
    return await audioCtx.decodeAudioData(arr);
  } catch {
    return null;
  }
}

export async function exportFullVideo(options: {
  scenes: StoryboardScene[];
  projectTitle: string;
  showSubtitles: boolean;
  aspectRatio: VideoAspectRatio;
  onProgress: (p: ExportProgress) => void;
}): Promise<ExportedVideoResult> {
  const { scenes, projectTitle, showSubtitles, aspectRatio, onProgress } = options;

  if (scenes.length === 0) {
    throw new Error('No storyboard scenes available to export.');
  }

  onProgress({
    phase: 'preparing',
    percent: 6,
    message: 'Loading realistic HD footage, montage shots, and narration audio…',
  });

  const audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  const decodedBuffers: (AudioBuffer | null)[] = [];
  const sceneDurations: number[] = [];
  const loadedMedia: LoadedSceneMedia[] = [];

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const bRoll = scene.visual.bRollMedia;

    const [buf, video, image, secondaryImage] = await Promise.all([
      scene.audioDataUrl ? decodeSceneAudio(audioCtx, scene.audioDataUrl) : Promise.resolve(null),
      bRoll?.videoUrl ? loadVideoElement(bRoll.videoUrl) : Promise.resolve(null),
      bRoll?.imageUrl || bRoll?.posterUrl
        ? loadImageElement(bRoll.imageUrl || bRoll.posterUrl || '')
        : Promise.resolve(null),
      bRoll?.secondaryImageUrl ? loadImageElement(bRoll.secondaryImageUrl) : Promise.resolve(null),
    ]);

    decodedBuffers.push(buf);
    loadedMedia.push({ video, image, secondaryImage });

    const dur = buf ? buf.duration : scene.actualAudioDurationSec || scene.estimatedDurationSec || 7;
    sceneDurations.push(Math.max(3, dur));

    onProgress({
      phase: 'preparing',
      percent: 6 + Math.round(((i + 1) / scenes.length) * 14),
      message: `Prepared scene ${i + 1} of ${scenes.length} media & audio…`,
    });
  }

  const totalDurationSec = sceneDurations.reduce((a, b) => a + b, 0);
  const { width, height } = getVideoDimensions(aspectRatio);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    await audioCtx.close();
    throw new Error('Unable to initialize HD canvas context for video assembly.');
  }

  const dest = audioCtx.createMediaStreamDestination();
  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const preferredMimes = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const chosenMime =
    preferredMimes.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ||
    '';

  const recorder = new MediaRecorder(combinedStream, {
    ...(chosenMime ? { mimeType: chosenMime } : {}),
    videoBitsPerSecond: 5_200_000,
    audioBitsPerSecond: 128_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const recordingStopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: chosenMime || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('MediaRecorder failed during video capture.'));
  });

  // Schedule all scene audio buffers on the Web Audio clock
  const startAudioTime = audioCtx.currentTime + 0.12;
  let offset = 0;
  for (let i = 0; i < scenes.length; i++) {
    const buf = decodedBuffers[i];
    if (buf) {
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(dest);
      src.start(startAudioTime + offset);
    }
    offset += sceneDurations[i];
  }

  recorder.start(250);
  onProgress({
    phase: 'recording',
    percent: 20,
    message: `Rendering ${aspectRatio} (${width}×${height}) realistic cinema video (0.0s / ${totalDurationSec.toFixed(1)}s)…`,
  });

  const renderStartWall = performance.now() + 120;
  let activePlayingVideoIdx = -1;

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsedSec = Math.max(0, (performance.now() - renderStartWall) / 1000);
      if (elapsedSec >= totalDurationSec + 0.15) {
        resolve();
        return;
      }

      let acc = 0;
      let sceneIdx = scenes.length - 1;
      let sceneLocalSec = 0;
      for (let i = 0; i < scenes.length; i++) {
        if (elapsedSec < acc + sceneDurations[i] || i === scenes.length - 1) {
          sceneIdx = i;
          sceneLocalSec = Math.max(0, elapsedSec - acc);
          break;
        }
        acc += sceneDurations[i];
      }

      // Ensure only the active scene's HD video clip is playing
      if (sceneIdx !== activePlayingVideoIdx) {
        if (activePlayingVideoIdx >= 0) {
          loadedMedia[activePlayingVideoIdx]?.video?.pause();
        }
        const nextVid = loadedMedia[sceneIdx]?.video;
        if (nextVid) {
          nextVid.currentTime = 0;
          nextVid.play().catch(() => {});
        }
        activePlayingVideoIdx = sceneIdx;
      }

      const scene = scenes[sceneIdx];
      const media = loadedMedia[sceneIdx];

      renderStudioFrame({
        ctx,
        width,
        height,
        scene,
        totalScenes: scenes.length,
        projectTitle,
        sceneElapsedSec: sceneLocalSec,
        sceneDurationSec: sceneDurations[sceneIdx],
        showSubtitles,
        bRollVideo: media?.video || null,
        bRollImage: media?.image || null,
        secondaryImage: media?.secondaryImage || null,
      });

      const pct = Math.min(82, 20 + Math.round((elapsedSec / totalDurationSec) * 62));
      onProgress({
        phase: 'recording',
        percent: pct,
        message: `Compositing Scene ${sceneIdx + 1}/${scenes.length} (${elapsedSec.toFixed(1)}s / ${totalDurationSec.toFixed(1)}s)…`,
      });

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });

  // Pause & release video elements
  for (const m of loadedMedia) {
    if (m.video) {
      m.video.pause();
      m.video.src = '';
    }
  }

  recorder.stop();
  const webmBlob = await recordingStopped;
  await audioCtx.close();

  const safeSlug = projectTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42) || 'framecast-cinema';

  onProgress({
    phase: 'transcoding',
    percent: 88,
    message: 'Transcoding HD master to H.264 MP4 with FFmpeg…',
  });

  try {
    const resp = await fetch('/api/video/transcode-mp4', {
      method: 'POST',
      headers: { 'Content-Type': 'video/webm' },
      body: webmBlob,
    });

    if (resp.ok) {
      const mp4Blob = await resp.blob();
      if (mp4Blob.size > 1024) {
        onProgress({
          phase: 'done',
          percent: 100,
          message: 'H.264 MP4 cinema video ready for download.',
        });
        return {
          blobUrl: URL.createObjectURL(mp4Blob),
          fileName: `${safeSlug}-${aspectRatio.replace(':', 'x')}.mp4`,
          mimeType: 'video/mp4',
          sizeBytes: mp4Blob.size,
          durationSec: totalDurationSec,
          transcodedToMp4: true,
        };
      }
    }
  } catch {
    // Graceful fallback to high-bitrate WebM if FFmpeg transcode unavailable
  }

  onProgress({
    phase: 'done',
    percent: 100,
    message: 'HD WebM video ready for download.',
  });

  return {
    blobUrl: URL.createObjectURL(webmBlob),
    fileName: `${safeSlug}-${aspectRatio.replace(':', 'x')}.webm`,
    mimeType: 'video/webm',
    sizeBytes: webmBlob.size,
    durationSec: totalDurationSec,
    transcodedToMp4: false,
  };
}
