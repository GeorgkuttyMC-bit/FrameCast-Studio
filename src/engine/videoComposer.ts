import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import {
  getVideoDimensions,
  StoryboardScene,
  VideoAspectRatio,
  VideoOutputStyle,
} from '../types/studio';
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
  encoderLabel: string;
  videoStyle: VideoOutputStyle;
}

interface LoadedSceneMedia {
  video: HTMLVideoElement | null;
  image: HTMLImageElement | null;
  secondaryImage: HTMLImageElement | null;
  tertiaryImage: HTMLImageElement | null;
  animBgImage: HTMLImageElement | null;
  animMidImage: HTMLImageElement | null;
  animFgImage: HTMLImageElement | null;
}

const FPS = 30;
const FRAME_DURATION_US = Math.round(1_000_000 / FPS);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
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

async function pickWebCodecsVideoConfig(
  width: number,
  height: number
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  const codecs = ['avc1.640028', 'avc1.4d0028', 'avc1.420028', 'avc1.42001f'];
  const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference'];

  for (const codec of codecs) {
    for (const hardwareAcceleration of accelModes) {
      const candidate: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate: 4_800_000,
        framerate: FPS,
        hardwareAcceleration,
        avc: { format: 'avc' },
      };
      try {
        const support = await VideoEncoder.isConfigSupported(candidate);
        if (support.supported) {
          return support.config || candidate;
        }
      } catch {
        // Try next profile
      }
    }
  }
  return null;
}

async function pickWebCodecsAudioConfig(): Promise<{
  config: AudioEncoderConfig;
  muxerCodec: 'aac' | 'opus';
  sampleRate: number;
} | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return null;
  }

  const candidates: Array<{
    codec: string;
    muxerCodec: 'aac' | 'opus';
    sampleRate: number;
  }> = [
    { codec: 'mp4a.40.2', muxerCodec: 'aac', sampleRate: 48000 },
    { codec: 'mp4a.40.2', muxerCodec: 'aac', sampleRate: 44100 },
    { codec: 'opus', muxerCodec: 'opus', sampleRate: 48000 },
  ];

  for (const c of candidates) {
    const config: AudioEncoderConfig = {
      codec: c.codec,
      numberOfChannels: 2,
      sampleRate: c.sampleRate,
      bitrate: 128_000,
    };
    try {
      const support = await AudioEncoder.isConfigSupported(config);
      if (support.supported) {
        return {
          config: support.config || config,
          muxerCodec: c.muxerCodec,
          sampleRate: c.sampleRate,
        };
      }
    } catch {
      // Try next audio codec
    }
  }
  return null;
}

async function mixSceneAudioTimeline(
  decodedBuffers: (AudioBuffer | null)[],
  sceneDurations: number[],
  totalDurationSec: number,
  sampleRate: number
): Promise<AudioBuffer> {
  const totalFrames = Math.max(1, Math.ceil(totalDurationSec * sampleRate));
  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

  let offset = 0;
  for (let i = 0; i < decodedBuffers.length; i++) {
    const buf = decodedBuffers[i];
    if (buf) {
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.connect(offline.destination);
      src.start(offset);
    }
    offset += sceneDurations[i];
  }

  return await offline.startRendering();
}

/**
 * Tier 1: Direct browser-side H.264 + AAC MP4 encoding using WebCodecs + mp4-muxer.
 * Produces a universal fastStart MP4 directly on any host (including Vercel Serverless)
 * with zero server upload limits and deterministic 30fps sync.
 */
async function encodeWithWebCodecsMp4(params: {
  scenes: StoryboardScene[];
  loadedMedia: LoadedSceneMedia[];
  decodedBuffers: (AudioBuffer | null)[];
  sceneDurations: number[];
  totalDurationSec: number;
  width: number;
  height: number;
  projectTitle: string;
  showSubtitles: boolean;
  aspectRatio: VideoAspectRatio;
  videoStyle: VideoOutputStyle;
  onProgress: (p: ExportProgress) => void;
}): Promise<{ blob: Blob; encoderLabel: string } | null> {
  const {
    scenes,
    loadedMedia,
    decodedBuffers,
    sceneDurations,
    totalDurationSec,
    width,
    height,
    projectTitle,
    showSubtitles,
    aspectRatio,
    videoStyle,
    onProgress,
  } = params;

  const hasAnyAudio = decodedBuffers.some(Boolean);
  const videoConfig = await pickWebCodecsVideoConfig(width, height);
  if (!videoConfig) return null;

  const audioChoice = hasAnyAudio ? await pickWebCodecsAudioConfig() : null;
  if (hasAnyAudio && !audioChoice) {
    // Do not produce a silent MP4 if narration audio exists and AudioEncoder is unavailable
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: FPS,
    },
    ...(audioChoice
      ? {
          audio: {
            codec: audioChoice.muxerCodec,
            numberOfChannels: 2,
            sampleRate: audioChoice.sampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let fatalError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      fatalError = err instanceof Error ? err : new Error(String(err));
    },
  });

  let audioEncoder: AudioEncoder | null = null;
  if (audioChoice) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
  }

  try {
    videoEncoder.configure(videoConfig);
    if (audioEncoder && audioChoice) {
      audioEncoder.configure(audioChoice.config);
    }

    // 1. Encode stereo narration track cleanly onto exact timeline
    if (audioEncoder && audioChoice) {
      onProgress({
        phase: 'recording',
        percent: 22,
        message: 'Encoding MP4 voiceover audio track…',
      });

      const mixedBuffer = await mixSceneAudioTimeline(
        decodedBuffers,
        sceneDurations,
        totalDurationSec,
        audioChoice.sampleRate
      );

      const left = mixedBuffer.getChannelData(0);
      const right =
        mixedBuffer.numberOfChannels > 1 ? mixedBuffer.getChannelData(1) : left;
      const chunkFrames = 4096;

      for (let offset = 0; offset < mixedBuffer.length; offset += chunkFrames) {
        if (fatalError) throw fatalError;
        const count = Math.min(chunkFrames, mixedBuffer.length - offset);
        const planar = new Float32Array(count * 2);
        planar.set(left.subarray(offset, offset + count), 0);
        planar.set(right.subarray(offset, offset + count), count);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: audioChoice.sampleRate,
          numberOfFrames: count,
          numberOfChannels: 2,
          timestamp: Math.round((offset / audioChoice.sampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        if (audioEncoder.encodeQueueSize > 16) {
          await sleep(8);
        }
      }
    }

    // 2. Render & encode H.264 video frames scene-by-scene
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * FPS));
    let globalFrameIdx = 0;

    for (let sceneIdx = 0; sceneIdx < scenes.length; sceneIdx++) {
      const scene = scenes[sceneIdx];
      const media = loadedMedia[sceneIdx];
      const sceneDur = sceneDurations[sceneIdx];
      const sceneFrames = Math.max(1, Math.round(sceneDur * FPS));
      const hasLiveVideo =
        videoStyle === 'realistic' &&
        Boolean(media?.video) &&
        (media.video?.readyState ?? 0) >= 2 &&
        (media.video?.videoWidth ?? 0) > 0;

      if (hasLiveVideo && media.video) {
        media.video.currentTime = 0;
        await media.video.play().catch(() => {});
      }

      const sceneWallStart = performance.now();

      for (let f = 0; f < sceneFrames; f++) {
        if (fatalError) throw fatalError;

        const sceneLocalSec = f / FPS;

        // If scene uses a live HD <video> clip, pace capture to real time so video motion plays smoothly
        if (hasLiveVideo) {
          const targetWallMs = sceneWallStart + sceneLocalSec * 1000;
          const waitMs = targetWallMs - performance.now();
          if (waitMs > 2) {
            await sleep(waitMs);
          }
        }

        renderStudioFrame({
          ctx,
          width,
          height,
          scene,
          totalScenes: scenes.length,
          projectTitle,
          sceneElapsedSec: sceneLocalSec,
          sceneDurationSec: sceneDur,
          showSubtitles,
          videoStyle,
          bRollVideo: media?.video || null,
          bRollImage: media?.image || null,
          secondaryImage: media?.secondaryImage || null,
          tertiaryImage: media?.tertiaryImage || null,
          animBgImage: media?.animBgImage || null,
          animMidImage: media?.animMidImage || null,
          animFgImage: media?.animFgImage || null,
        });

        const timestampUs = globalFrameIdx * FRAME_DURATION_US;
        const videoFrame = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: FRAME_DURATION_US,
        });

        videoEncoder.encode(videoFrame, { keyFrame: globalFrameIdx % (FPS * 2) === 0 });
        videoFrame.close();

        globalFrameIdx += 1;

        while (videoEncoder.encodeQueueSize > 10) {
          await sleep(10);
        }

        if (f % 8 === 0 || f === sceneFrames - 1) {
          const pct = Math.min(92, 24 + Math.round((globalFrameIdx / totalFrames) * 68));
          onProgress({
            phase: 'recording',
            percent: pct,
            message: `Encoding ${aspectRatio} H.264 MP4 — Scene ${sceneIdx + 1}/${scenes.length} (${Math.min(
              totalDurationSec,
              globalFrameIdx / FPS
            ).toFixed(1)}s / ${totalDurationSec.toFixed(1)}s)…`,
          });
          if (!hasLiveVideo) {
            await sleep(0);
          }
        }
      }

      if (hasLiveVideo && media.video) {
        media.video.pause();
      }
    }

    onProgress({
      phase: 'transcoding',
      percent: 95,
      message: 'Finalizing fast-start MP4 container…',
    });

    await videoEncoder.flush();
    if (audioEncoder) {
      await audioEncoder.flush();
    }
    if (fatalError) throw fatalError;

    muxer.finalize();

    const mp4Bytes = target.buffer;
    if (!mp4Bytes || mp4Bytes.byteLength < 1024) {
      return null;
    }

    const audioLabel = audioChoice?.muxerCodec === 'opus' ? 'Opus' : 'AAC';
    return {
      blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
      encoderLabel: `H.264 / ${audioLabel} MP4 (Browser WebCodecs)`,
    };
  } catch {
    return null;
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore cleanup errors
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // Ignore cleanup errors
    }
  }
}

function getNativeMp4RecorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4d0028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=h264,aac',
    'video/mp4',
  ];
  return mp4Candidates.find((m) => MediaRecorder.isTypeSupported(m)) || null;
}

export async function exportFullVideo(options: {
  scenes: StoryboardScene[];
  projectTitle: string;
  showSubtitles: boolean;
  aspectRatio: VideoAspectRatio;
  videoStyle?: VideoOutputStyle;
  onProgress: (p: ExportProgress) => void;
}): Promise<ExportedVideoResult> {
  const {
    scenes,
    projectTitle,
    showSubtitles,
    aspectRatio,
    videoStyle = 'realistic',
    onProgress,
  } = options;

  if (scenes.length === 0) {
    throw new Error('No storyboard scenes available to export.');
  }

  onProgress({
    phase: 'preparing',
    percent: 6,
    message:
      videoStyle === 'animated'
        ? 'Loading AI animated scene layers and narration audio…'
        : 'Loading realistic HD footage, montage shots, and narration audio…',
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
    const anim = scene.visual.animatedMedia;

    const [buf, video, image, secondaryImage, tertiaryImage, animBgImage, animMidImage, animFgImage] =
      await Promise.all([
        scene.audioDataUrl ? decodeSceneAudio(audioCtx, scene.audioDataUrl) : Promise.resolve(null),
        videoStyle === 'realistic' && bRoll?.videoUrl
          ? loadVideoElement(bRoll.videoUrl)
          : Promise.resolve(null),
        videoStyle === 'realistic' && (bRoll?.imageUrl || bRoll?.posterUrl)
          ? loadImageElement(bRoll.imageUrl || bRoll.posterUrl || '')
          : Promise.resolve(null),
        videoStyle === 'realistic' && bRoll?.secondaryImageUrl
          ? loadImageElement(bRoll.secondaryImageUrl)
          : Promise.resolve(null),
        videoStyle === 'realistic' && bRoll?.tertiaryImageUrl
          ? loadImageElement(bRoll.tertiaryImageUrl)
          : Promise.resolve(null),
        videoStyle === 'animated' && anim?.backgroundSvgDataUrl
          ? loadImageElement(anim.backgroundSvgDataUrl)
          : Promise.resolve(null),
        videoStyle === 'animated' && anim?.midgroundSvgDataUrl
          ? loadImageElement(anim.midgroundSvgDataUrl)
          : Promise.resolve(null),
        videoStyle === 'animated' && anim?.foregroundSvgDataUrl
          ? loadImageElement(anim.foregroundSvgDataUrl)
          : Promise.resolve(null),
      ]);

    decodedBuffers.push(buf);
    loadedMedia.push({
      video,
      image,
      secondaryImage,
      tertiaryImage,
      animBgImage,
      animMidImage,
      animFgImage,
    });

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

  const safeSlug =
    projectTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'framecast-cinema';
  const styleSuffix = videoStyle === 'animated' ? '-animated' : '';
  const mp4FileName = `${safeSlug}${styleSuffix}-${aspectRatio.replace(':', 'x')}.mp4`;

  const releaseLoadedVideos = () => {
    for (const m of loadedMedia) {
      if (m.video) {
        m.video.pause();
        m.video.src = '';
      }
    }
  };

  // TIER 1: Direct Browser WebCodecs H.264/AAC MP4 (Universal, works on Vercel & local with zero upload limits)
  const webCodecsResult = await encodeWithWebCodecsMp4({
    scenes,
    loadedMedia,
    decodedBuffers,
    sceneDurations,
    totalDurationSec,
    width,
    height,
    projectTitle,
    showSubtitles,
    aspectRatio,
    videoStyle,
    onProgress,
  });

  if (webCodecsResult) {
    releaseLoadedVideos();
    await audioCtx.close();

    onProgress({
      phase: 'done',
      percent: 100,
      message:
        videoStyle === 'animated'
          ? 'Animated H.264 MP4 video ready for download.'
          : 'H.264 MP4 cinema video ready for download.',
    });

    return {
      blobUrl: URL.createObjectURL(webCodecsResult.blob),
      fileName: mp4FileName,
      mimeType: 'video/mp4',
      sizeBytes: webCodecsResult.blob.size,
      durationSec: totalDurationSec,
      transcodedToMp4: true,
      encoderLabel: webCodecsResult.encoderLabel,
      videoStyle,
    };
  }

  // TIER 2 & 3: MediaRecorder (prefer native video/mp4 first, otherwise WebM -> server FFmpeg MP4)
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    releaseLoadedVideos();
    await audioCtx.close();
    throw new Error('Unable to initialize HD canvas context for video assembly.');
  }

  const dest = audioCtx.createMediaStreamDestination();
  const canvasStream = canvas.captureStream(FPS);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const nativeMp4Mime = getNativeMp4RecorderMime();
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const chosenMime =
    nativeMp4Mime ||
    webmCandidates.find(
      (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
    ) ||
    '';
  const isDirectMp4 = Boolean(nativeMp4Mime);

  const recorder = new MediaRecorder(combinedStream, {
    ...(chosenMime ? { mimeType: chosenMime } : {}),
    videoBitsPerSecond: 5_000_000,
    audioBitsPerSecond: 128_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const recordingStopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: isDirectMp4 ? 'video/mp4' : chosenMime || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('MediaRecorder failed during video capture.'));
  });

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
    message: `Recording ${aspectRatio} (${width}×${height}) MP4 cinema video (0.0s / ${totalDurationSec.toFixed(1)}s)…`,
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
        videoStyle,
        bRollVideo: media?.video || null,
        bRollImage: media?.image || null,
        secondaryImage: media?.secondaryImage || null,
        tertiaryImage: media?.tertiaryImage || null,
        animBgImage: media?.animBgImage || null,
        animMidImage: media?.animMidImage || null,
        animFgImage: media?.animFgImage || null,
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

  releaseLoadedVideos();
  recorder.stop();
  const recordedBlob = await recordingStopped;
  await audioCtx.close();

  // If browser recorded directly in native MP4, return immediately!
  if (isDirectMp4 && recordedBlob.size > 1024) {
    onProgress({
      phase: 'done',
      percent: 100,
      message: 'H.264 MP4 cinema video ready for download.',
    });
    return {
      blobUrl: URL.createObjectURL(recordedBlob),
      fileName: mp4FileName,
      mimeType: 'video/mp4',
      sizeBytes: recordedBlob.size,
      durationSec: totalDurationSec,
      transcodedToMp4: true,
      encoderLabel: 'Native Browser H.264 / AAC MP4',
      videoStyle,
    };
  }

  // TIER 3: Transcode WebM -> H.264/AAC MP4 via server FFmpeg
  onProgress({
    phase: 'transcoding',
    percent: 88,
    message: 'Transcoding HD master to H.264 MP4 with FFmpeg…',
  });

  const resp = await fetch('/api/video/transcode-mp4', {
    method: 'POST',
    headers: { 'Content-Type': 'video/webm' },
    body: recordedBlob,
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
        fileName: mp4FileName,
        mimeType: 'video/mp4',
        sizeBytes: mp4Blob.size,
        durationSec: totalDurationSec,
        transcodedToMp4: true,
        encoderLabel: 'Server FFmpeg H.264 / AAC MP4',
        videoStyle,
      };
    }
  }

  throw new Error(
    'Unable to encode MP4 on this browser without server FFmpeg. Please use Chrome, Edge, or Safari for built-in browser H.264 MP4 export.'
  );
}
