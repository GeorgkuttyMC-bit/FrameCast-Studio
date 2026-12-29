import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import {
  getVideoDimensions,
  StoryboardScene,
  VideoAspectRatio,
  VideoOutputStyle,
} from '../types/studio';
import {
  audioBufferToWavBytes,
  normalizeToInstagramMp4ViaServer,
  normalizeToInstagramMp4ViaWasm,
  packVideoAndWavBundle,
} from './instagramMp4Normalizer';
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
  animWanVideo: HTMLVideoElement | null;
  animCgiImage: HTMLImageElement | null;
  animBgImage: HTMLImageElement | null;
  animMidImage: HTMLImageElement | null;
  animFgImage: HTMLImageElement | null;
  charVideo: HTMLVideoElement | null;
  charImage: HTMLImageElement | null;
  charSecondaryImage: HTMLImageElement | null;
  humanActorVideo: HTMLVideoElement | null;
  humanActorImage: HTMLImageElement | null;
  humanActorSecondaryImage: HTMLImageElement | null;
}

const FPS = 30;
const AUDIO_SAMPLE_RATE = 48000;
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
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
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
    if (!src.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }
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

/**
 * Selects an Instagram-safe H.264 profile (Main 4.0 / Constrained Baseline 4.0 first)
 * with latencyMode: 'realtime' so the encoder emits ZERO B-frames (strict monotonic DTS == PTS).
 */
async function pickInstagramWebCodecsVideoConfig(
  width: number,
  height: number
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  // Prefer Constrained Baseline Level 4.0 and Main Level 4.0 (strictly avoiding High Profile B-frame quirks on Instagram)
  const codecs = ['avc1.4d4028', 'avc1.42e028', 'avc1.4d0028', 'avc1.420028', 'avc1.42001f'];
  const accelModes: HardwareAcceleration[] = ['no-preference', 'prefer-hardware', 'prefer-software'];

  for (const codec of codecs) {
    for (const hardwareAcceleration of accelModes) {
      const candidate: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate: 3_500_000, // Instagram official recommended target (3.5 Mbps)
        bitrateMode: 'variable',
        framerate: FPS,
        latencyMode: 'realtime', // Guarantees 0 B-frames -> valid monotonic DTS == PTS in mp4-muxer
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

/**
 * STRICTLY selects AAC-LC (mp4a.40.2) only.
 * NEVER falls back to Opus because Instagram rejects Opus audio inside MP4 containers!
 */
async function pickInstagramWebCodecsAacConfig(): Promise<{
  config: AudioEncoderConfig;
  sampleRate: number;
} | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return null;
  }

  for (const sampleRate of [48000, 44100]) {
    const config: AudioEncoderConfig = {
      codec: 'mp4a.40.2',
      numberOfChannels: 2,
      sampleRate,
      bitrate: 128_000,
    };
    try {
      const support = await AudioEncoder.isConfigSupported(config);
      if (support.supported) {
        return {
          config: support.config || config,
          sampleRate,
        };
      }
    } catch {
      // Try next sample rate
    }
  }
  return null;
}

/**
 * Always mixes a full-length 2-channel stereo PCM timeline matching totalDurationSec
 * (even if voiceover tracks are silent, Instagram requires a valid stereo AAC track).
 */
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
 * Tier 1/2: Browser WebCodecs H.264 (Main/Baseline 4.0, 0 B-frames, CFR 30fps) + guaranteed AAC-LC 48kHz stereo.
 * - On browsers with native AAC-LC (macOS/Windows/iOS): muxes H.264 + AAC-LC directly, then normalizes container via Server FFmpeg or FFmpeg.wasm.
 * - On browsers without native AAC-LC (Android Chrome / Linux Chrome): encodes H.264 video-only via WebCodecs + stereo WAV, then muxes genuine AAC-LC + mp42 + faststart via Server FFmpeg or Browser FFmpeg.wasm!
 * - NEVER emits Opus-in-MP4 or fragmented MP4!
 */
async function encodeInstagramWebCodecsMp4(params: {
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

  const videoConfig = await pickInstagramWebCodecsVideoConfig(width, height);
  if (!videoConfig) return null;

  // Strictly check for genuine AAC-LC support (never Opus!)
  const aacChoice = await pickInstagramWebCodecsAacConfig();
  const targetAudioSampleRate = aacChoice ? aacChoice.sampleRate : AUDIO_SAMPLE_RATE;

  onProgress({
    phase: 'recording',
    percent: 21,
    message: 'Mixing stereo 48kHz narration audio for Instagram AAC-LC…',
  });

  const mixedBuffer = await mixSceneAudioTimeline(
    decodedBuffers,
    sceneDurations,
    totalDurationSec,
    targetAudioSampleRate
  );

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
    ...(aacChoice
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: 2,
            sampleRate: aacChoice.sampleRate,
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
  if (aacChoice) {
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
    if (audioEncoder && aacChoice) {
      audioEncoder.configure(aacChoice.config);
    }

    // 1. If native browser AAC-LC is available, encode stereo AAC-LC audio now
    if (audioEncoder && aacChoice) {
      onProgress({
        phase: 'recording',
        percent: 23,
        message: 'Encoding Instagram AAC-LC stereo audio track…',
      });

      const left = mixedBuffer.getChannelData(0);
      const right = mixedBuffer.numberOfChannels > 1 ? mixedBuffer.getChannelData(1) : left;
      const chunkFrames = 4096;

      for (let offset = 0; offset < mixedBuffer.length; offset += chunkFrames) {
        if (fatalError) throw fatalError;
        const count = Math.min(chunkFrames, mixedBuffer.length - offset);
        const planar = new Float32Array(count * 2);
        planar.set(left.subarray(offset, offset + count), 0);
        planar.set(right.subarray(offset, offset + count), count);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: aacChoice.sampleRate,
          numberOfFrames: count,
          numberOfChannels: 2,
          timestamp: Math.round((offset / aacChoice.sampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        if (audioEncoder.encodeQueueSize > 16) {
          await sleep(8);
        }
      }
    }

    // 2. Render & encode H.264 frames scene-by-scene at strict 30fps CFR with 2s keyframe interval
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * FPS));
    let globalFrameIdx = 0;

    for (let sceneIdx = 0; sceneIdx < scenes.length; sceneIdx++) {
      const scene = scenes[sceneIdx];
      const media = loadedMedia[sceneIdx];
      const sceneDur = sceneDurations[sceneIdx];
      const sceneFrames = Math.max(1, Math.round(sceneDur * FPS));
      const activeSceneVideo =
        videoStyle === 'cinema-webgl'
          ? null
          : videoStyle === 'human-actors'
            ? media?.humanActorVideo || null
            : videoStyle === 'character'
              ? media?.charVideo || null
              : videoStyle === 'animated'
                ? media?.animWanVideo || null
                : media?.video || null;
      const hasLiveVideo =
        Boolean(activeSceneVideo) &&
        (activeSceneVideo?.readyState ?? 0) >= 2 &&
        (activeSceneVideo?.videoWidth ?? 0) > 0;

      if (hasLiveVideo && activeSceneVideo) {
        activeSceneVideo.currentTime = 0;
        await activeSceneVideo.play().catch(() => {});
      }

      const sceneWallStart = performance.now();

      for (let f = 0; f < sceneFrames; f++) {
        if (fatalError) throw fatalError;

        const sceneLocalSec = f / FPS;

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
          animWanVideo: media?.animWanVideo || null,
          animCgiImage: media?.animCgiImage || null,
          animBgImage: media?.animBgImage || null,
          animMidImage: media?.animMidImage || null,
          animFgImage: media?.animFgImage || null,
          charVideo: media?.charVideo || null,
          charImage: media?.charImage || null,
          charSecondaryImage: media?.charSecondaryImage || null,
          humanActorVideo: media?.humanActorVideo || null,
          humanActorImage: media?.humanActorImage || null,
          humanActorSecondaryImage: media?.humanActorSecondaryImage || null,
        });

        const timestampUs = globalFrameIdx * FRAME_DURATION_US;
        const videoFrame = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: FRAME_DURATION_US,
        });

        // Keyframe every 2 seconds (60 frames) — Instagram exact GOP requirement
        videoEncoder.encode(videoFrame, { keyFrame: globalFrameIdx % (FPS * 2) === 0 });
        videoFrame.close();

        globalFrameIdx += 1;

        while (videoEncoder.encodeQueueSize > 10) {
          await sleep(10);
        }

        if (f % 8 === 0 || f === sceneFrames - 1) {
          const pct = Math.min(86, 24 + Math.round((globalFrameIdx / totalFrames) * 62));
          onProgress({
            phase: 'recording',
            percent: pct,
            message: `Encoding ${aspectRatio} H.264 video — Scene ${sceneIdx + 1}/${scenes.length} (${Math.min(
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

    await videoEncoder.flush();
    if (audioEncoder) {
      await audioEncoder.flush();
    }
    if (fatalError) throw fatalError;

    muxer.finalize();

    const rawMp4Buffer = target.buffer;
    if (!rawMp4Buffer || rawMp4Buffer.byteLength < 1024) {
      return null;
    }

    const rawMp4Bytes = new Uint8Array(rawMp4Buffer);

    // 3. Instagram Compatibility Pass:
    // Ensures canonical ISO MP4 v2 (mp42), +faststart moov, BT.709 SDR color tags, yuv420p, CFR 30fps,
    // and genuine AAC-LC 48kHz stereo audio (crucial on Android Chrome where WebCodecs lacks AAC).
    if (aacChoice) {
      onProgress({
        phase: 'transcoding',
        percent: 90,
        message: 'Optimizing MP4 container for Instagram (H.264 Main 4.0 · AAC-LC · faststart)…',
      });

      // Try Server FFmpeg first (re-encodes cleanly to textbook libx264 Main 4.0 + yuv420p + BT.709 + AAC-LC)
      const serverNormalized = await normalizeToInstagramMp4ViaServer({
        payload: new Blob([rawMp4Buffer], { type: 'video/mp4' }),
        contentType: 'video/mp4',
      });
      if (serverNormalized) {
        return {
          blob: serverNormalized,
          encoderLabel: 'Instagram-Ready H.264 Main 4.0 / AAC-LC 48kHz MP4 (FFmpeg)',
        };
      }

      // On Vercel Serverless (no server FFmpeg): sub-second FFmpeg.wasm container remux (mp42 + BT.709 + faststart)
      const wasmNormalized = await normalizeToInstagramMp4ViaWasm({
        mode: 'remux-mp4',
        videoBytes: rawMp4Bytes,
      });
      if (wasmNormalized) {
        return {
          blob: wasmNormalized,
          encoderLabel: 'Instagram-Ready H.264 / AAC-LC 48kHz MP4 (WebCodecs + FFmpeg.wasm)',
        };
      }

      // Safe fallback: already clean H.264 Baseline/Main (0 B-frames, CFR 30fps) + AAC-LC fastStart MP4
      return {
        blob: new Blob([rawMp4Buffer], { type: 'video/mp4' }),
        encoderLabel: 'Instagram-Ready H.264 / AAC-LC MP4 (Browser WebCodecs)',
      };
    } else {
      // Android Chrome / Linux Chrome path: WebCodecs encoded clean H.264 video-only;
      // now mux genuine AAC-LC 48kHz stereo from WAV + mp42 + faststart!
      const wavBytes = audioBufferToWavBytes(mixedBuffer);

      onProgress({
        phase: 'transcoding',
        percent: 89,
        message: 'Encoding Instagram AAC-LC stereo audio & finalizing MP4…',
      });

      // Path A: Try Server FFmpeg bundle (instant on AI Studio / Node hosts)
      const avBundle = packVideoAndWavBundle(rawMp4Bytes, wavBytes);
      const serverMuxed = await normalizeToInstagramMp4ViaServer({
        payload: avBundle,
        contentType: 'application/vnd.framecast.av-bundle',
      });
      if (serverMuxed) {
        return {
          blob: serverMuxed,
          encoderLabel: 'Instagram-Ready H.264 Main 4.0 / AAC-LC 48kHz MP4 (FFmpeg)',
        };
      }

      // Path B: Browser FFmpeg.wasm (works on Vercel Serverless + Android Chrome with ZERO upload limit!)
      onProgress({
        phase: 'transcoding',
        percent: 93,
        message: 'Muxing Instagram AAC-LC audio in browser (FFmpeg.wasm)…',
      });
      const wasmMuxed = await normalizeToInstagramMp4ViaWasm({
        mode: 'remux-video-and-wav',
        videoBytes: rawMp4Bytes,
        wavBytes,
      });
      if (wasmMuxed) {
        return {
          blob: wasmMuxed,
          encoderLabel: 'Instagram-Ready H.264 / AAC-LC 48kHz MP4 (WebCodecs + FFmpeg.wasm)',
        };
      }

      // Do NOT fall back to Opus-in-MP4 or silent MP4; let Tier 3 handle transcoding instead
      return null;
    }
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
        videoStyle === 'cinema-webgl'
          ? 'Preparing 9-pass Three.js WebGL cinema scene & narration audio…'
          : videoStyle === 'human-actors'
            ? 'Loading AI-generated realistic human actor videos, keyframes, and narration audio…'
            : videoStyle === 'animated'
              ? 'Loading 3D animated Wan clips, CGI keyframes, and narration audio…'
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
    const charMedia = scene.visual.characterMedia;
    const humanMedia = scene.visual.humanActorMedia;

    const [
      buf,
      video,
      image,
      secondaryImage,
      tertiaryImage,
      animWanVideo,
      animCgiImage,
      animBgImage,
      animMidImage,
      animFgImage,
      charVideo,
      charImage,
      charSecondaryImage,
      humanActorVideo,
      humanActorImage,
      humanActorSecondaryImage,
    ] = await Promise.all([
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
      videoStyle === 'animated' && anim?.wanVideoUrl
        ? loadVideoElement(anim.wanVideoUrl, 12000)
        : Promise.resolve(null),
      videoStyle === 'animated' && anim?.cgiKeyframeUrl
        ? loadImageElement(anim.cgiKeyframeUrl, 10000)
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
      videoStyle === 'character' && charMedia?.videoUrl
        ? loadVideoElement(charMedia.videoUrl, 12000)
        : Promise.resolve(null),
      videoStyle === 'character' && charMedia?.keyframeUrl
        ? loadImageElement(charMedia.keyframeUrl, 10000)
        : Promise.resolve(null),
      videoStyle === 'character' && charMedia?.secondaryFaceUrl
        ? loadImageElement(charMedia.secondaryFaceUrl, 10000)
        : Promise.resolve(null),
      videoStyle === 'human-actors' && humanMedia?.videoUrl
        ? loadVideoElement(humanMedia.videoUrl, 12000)
        : Promise.resolve(null),
      videoStyle === 'human-actors' && humanMedia?.keyframeUrl
        ? loadImageElement(humanMedia.keyframeUrl, 10000)
        : Promise.resolve(null),
      videoStyle === 'human-actors' && humanMedia?.secondaryKeyframeUrl
        ? loadImageElement(humanMedia.secondaryKeyframeUrl, 10000)
        : Promise.resolve(null),
    ]);

    decodedBuffers.push(buf);
    loadedMedia.push({
      video,
      image,
      secondaryImage,
      tertiaryImage,
      animWanVideo,
      animCgiImage,
      animBgImage,
      animMidImage,
      animFgImage,
      charVideo,
      charImage,
      charSecondaryImage,
      humanActorVideo,
      humanActorImage,
      humanActorSecondaryImage,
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
  const styleSuffix =
    videoStyle === 'cinema-webgl'
      ? '-cinema-3d'
      : videoStyle === 'human-actors'
        ? '-ai-actors'
        : videoStyle === 'character'
          ? '-character-consistent'
          : videoStyle === 'animated'
            ? '-3d-animated'
            : '';
  const mp4FileName = `${safeSlug}${styleSuffix}-${aspectRatio.replace(':', 'x')}.mp4`;

  const releaseLoadedVideos = () => {
    for (const m of loadedMedia) {
      if (m.video) {
        m.video.pause();
        m.video.src = '';
      }
      if (m.animWanVideo) {
        m.animWanVideo.pause();
        m.animWanVideo.src = '';
      }
      if (m.charVideo) {
        m.charVideo.pause();
        m.charVideo.src = '';
      }
      if (m.humanActorVideo) {
        m.humanActorVideo.pause();
        m.humanActorVideo.src = '';
      }
    }
  };

  // TIER 1 & 2: Instagram-Compliant WebCodecs H.264 (0 B-frames, CFR 30fps) + AAC-LC 48kHz + FFmpeg/WASM normalization
  const webCodecsResult = await encodeInstagramWebCodecsMp4({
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
        videoStyle === 'cinema-webgl'
          ? 'Instagram-ready 9-Pass Cinema 3D MP4 (H.264 + AAC-LC) ready for download.'
          : videoStyle === 'animated'
            ? 'Instagram-ready Animated MP4 (H.264 + AAC-LC) ready for download.'
            : 'Instagram-ready Cinema MP4 (H.264 + AAC-LC) ready for download.',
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

  // TIER 3: Fallback MediaRecorder (WebM) -> Strict Instagram FFmpeg transcode (Server FFmpeg or Browser FFmpeg.wasm)
  // Note: We intentionally avoid returning raw MediaRecorder MP4 because mobile MediaRecorder emits fragmented/VFR MP4 that Instagram rejects!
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

  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];
  const chosenMime =
    webmCandidates.find(
      (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
    ) || '';

  const recorder = new MediaRecorder(combinedStream, {
    ...(chosenMime ? { mimeType: chosenMime } : {}),
    videoBitsPerSecond: 4_000_000,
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

  const startAudioTime = audioCtx.currentTime + 0.12;
  let offset = 0;
  let hasScheduledAudio = false;
  for (let i = 0; i < scenes.length; i++) {
    const buf = decodedBuffers[i];
    if (buf) {
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(dest);
      src.start(startAudioTime + offset);
      hasScheduledAudio = true;
    }
    offset += sceneDurations[i];
  }
  if (!hasScheduledAudio) {
    // Feed a silent oscillator/buffer so MediaRecorder always writes a valid audio stream
    const silentBuf = audioCtx.createBuffer(2, Math.ceil(totalDurationSec * audioCtx.sampleRate), audioCtx.sampleRate);
    const src = audioCtx.createBufferSource();
    src.buffer = silentBuf;
    src.connect(dest);
    src.start(startAudioTime);
  }

  recorder.start(250);
  onProgress({
    phase: 'recording',
    percent: 20,
    message: `Recording ${aspectRatio} (${width}×${height}) master stream (0.0s / ${totalDurationSec.toFixed(1)}s)…`,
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
          loadedMedia[activePlayingVideoIdx]?.animWanVideo?.pause();
          loadedMedia[activePlayingVideoIdx]?.charVideo?.pause();
          loadedMedia[activePlayingVideoIdx]?.humanActorVideo?.pause();
        }
        const nextVid =
          videoStyle === 'cinema-webgl'
            ? null
            : videoStyle === 'human-actors'
              ? loadedMedia[sceneIdx]?.humanActorVideo
              : videoStyle === 'character'
                ? loadedMedia[sceneIdx]?.charVideo
                : videoStyle === 'animated'
                  ? loadedMedia[sceneIdx]?.animWanVideo
                  : loadedMedia[sceneIdx]?.video;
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
        animWanVideo: media?.animWanVideo || null,
        animCgiImage: media?.animCgiImage || null,
        animBgImage: media?.animBgImage || null,
        animMidImage: media?.animMidImage || null,
        animFgImage: media?.animFgImage || null,
        charVideo: media?.charVideo || null,
        charImage: media?.charImage || null,
        charSecondaryImage: media?.charSecondaryImage || null,
        humanActorVideo: media?.humanActorVideo || null,
        humanActorImage: media?.humanActorImage || null,
        humanActorSecondaryImage: media?.humanActorSecondaryImage || null,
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

  // Transcode master recording into strict Instagram-compatible H.264 Main 4.0 + yuv420p + CFR 30fps + AAC-LC 48kHz + mp42 + faststart
  onProgress({
    phase: 'transcoding',
    percent: 88,
    message: 'Transcoding to Instagram-ready H.264 Main 4.0 / AAC-LC MP4…',
  });

  const serverMp4 = await normalizeToInstagramMp4ViaServer({
    payload: recordedBlob,
    contentType: chosenMime.startsWith('video/mp4') ? 'video/mp4' : 'video/webm',
  });

  if (serverMp4) {
    onProgress({
      phase: 'done',
      percent: 100,
      message: 'Instagram-ready H.264 / AAC-LC MP4 ready for download.',
    });
    return {
      blobUrl: URL.createObjectURL(serverMp4),
      fileName: mp4FileName,
      mimeType: 'video/mp4',
      sizeBytes: serverMp4.size,
      durationSec: totalDurationSec,
      transcodedToMp4: true,
      encoderLabel: 'Instagram-Ready H.264 Main 4.0 / AAC-LC 48kHz MP4 (Server FFmpeg)',
      videoStyle,
    };
  }

  onProgress({
    phase: 'transcoding',
    percent: 93,
    message: 'Encoding Instagram-ready H.264 / AAC-LC MP4 in browser (FFmpeg.wasm)…',
  });

  const recordedBytes = new Uint8Array(await recordedBlob.arrayBuffer());
  const wasmMp4 = await normalizeToInstagramMp4ViaWasm({
    mode: 'transcode-webm',
    videoBytes: recordedBytes,
  });

  if (wasmMp4) {
    onProgress({
      phase: 'done',
      percent: 100,
      message: 'Instagram-ready H.264 / AAC-LC MP4 ready for download.',
    });
    return {
      blobUrl: URL.createObjectURL(wasmMp4),
      fileName: mp4FileName,
      mimeType: 'video/mp4',
      sizeBytes: wasmMp4.size,
      durationSec: totalDurationSec,
      transcodedToMp4: true,
      encoderLabel: 'Instagram-Ready H.264 Main 4.0 / AAC-LC 48kHz MP4 (Browser FFmpeg.wasm)',
      videoStyle,
    };
  }

  throw new Error(
    'Unable to finalize Instagram-compatible H.264/AAC MP4 on this device. Please ensure your network allows FFmpeg or try Chrome/Safari.'
  );
}
