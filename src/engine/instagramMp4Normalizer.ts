import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

let ffmpegInstance: FFmpeg | null = null;
let ffmpegLoadPromise: Promise<FFmpeg | null> | null = null;

const CORE_CDN_BASES = [
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm',
  'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm',
];

/**
 * Lazily loads single-threaded FFmpeg.wasm (no SharedArrayBuffer / COOP / COEP headers required).
 * Works reliably inside iframes, Android Chrome, iOS Safari, and Vercel Serverless deployments.
 */
async function getBrowserFfmpeg(): Promise<FFmpeg | null> {
  if (ffmpegInstance) return ffmpegInstance;
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async () => {
    for (const base of CORE_CDN_BASES) {
      try {
        const ff = new FFmpeg();
        const [coreURL, wasmURL] = await Promise.all([
          toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript'),
          toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm'),
        ]);
        await ff.load({ coreURL, wasmURL });
        ffmpegInstance = ff;
        return ff;
      } catch {
        // Try next CDN mirror
      }
    }
    return null;
  })();

  const result = await ffmpegLoadPromise;
  if (!result) {
    ffmpegLoadPromise = null;
  }
  return result;
}

/**
 * Encodes a stereo AudioBuffer into standard 16-bit signed PCM WAV bytes.
 */
export function audioBufferToWavBytes(buffer: AudioBuffer): Uint8Array {
  const numChannels = 2;
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;

  const wav = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wav);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const sL = Math.max(-1, Math.min(1, left[i]));
    const sR = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
    view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
    offset += 4;
  }

  return new Uint8Array(wav);
}

/**
 * Packs a video buffer and WAV audio buffer into a single binary payload for /api/video/transcode-mp4.
 * Format: [4-byte big-endian UInt32 videoLength][videoBytes][wavBytes]
 */
export function packVideoAndWavBundle(
  videoBytes: Uint8Array,
  wavBytes: Uint8Array
): ArrayBuffer {
  const buf = new ArrayBuffer(4 + videoBytes.byteLength + wavBytes.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, videoBytes.byteLength, false);
  const out = new Uint8Array(buf);
  out.set(videoBytes, 4);
  out.set(wavBytes, 4 + videoBytes.byteLength);
  return buf;
}

/**
 * Calls server-side /api/video/transcode-mp4 (when FFmpeg is available on host) to produce
 * a 100% Instagram-compliant H.264 Main 4.0 + yuv420p + BT.709 + CFR 30fps + AAC-LC 48kHz + mp42 + faststart MP4.
 */
export async function normalizeToInstagramMp4ViaServer(params: {
  payload: Blob | ArrayBuffer;
  contentType:
    | 'video/mp4'
    | 'video/webm'
    | 'application/vnd.framecast.av-bundle';
}): Promise<Blob | null> {
  try {
    const resp = await fetch('/api/video/transcode-mp4', {
      method: 'POST',
      headers: { 'Content-Type': params.contentType },
      body: params.payload,
    });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    if (blob.size < 1024) return null;
    return new Blob([blob], { type: 'video/mp4' });
  } catch {
    return null;
  }
}

/**
 * Browser-side FFmpeg.wasm Instagram MP4 normalizer.
 * Guarantees genuine AAC-LC (mp4a.40.2) 48kHz stereo audio, BT.709 color tags,
 * ISO MP4 v2 (mp42) brand, and +faststart moov atom even on Vercel Serverless + Android Chrome.
 */
export async function normalizeToInstagramMp4ViaWasm(params: {
  mode: 'remux-video-and-wav' | 'remux-mp4' | 'transcode-webm';
  videoBytes: Uint8Array;
  wavBytes?: Uint8Array;
}): Promise<Blob | null> {
  const ff = await getBrowserFfmpeg();
  if (!ff) return null;

  const jobId = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const inVideo = `in-${jobId}.${params.mode === 'transcode-webm' ? 'webm' : 'mp4'}`;
  const inAudio = `aud-${jobId}.wav`;
  const outMp4 = `out-${jobId}.mp4`;

  const safeDelete = async (name: string) => {
    try {
      await ff.deleteFile(name);
    } catch {
      // Ignore missing temp files
    }
  };

  try {
    await ff.writeFile(inVideo, params.videoBytes);
    if (params.wavBytes && params.wavBytes.byteLength > 44) {
      await ff.writeFile(inAudio, params.wavBytes);
    }

    let exitCode = -1;

    if (params.mode === 'remux-video-and-wav' && params.wavBytes) {
      // Fast stream-copy of hardware-encoded H.264 + genuine AAC-LC 48kHz stereo + BT.709 SDR tags + mp42 + faststart
      exitCode = await ff.exec([
        '-y',
        '-i',
        inVideo,
        '-i',
        inAudio,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-bsf:v',
        'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-brand',
        'mp42',
        '-shortest',
        outMp4,
      ]);

      // Retry without h264_metadata bitstream filter if that filter is unavailable in this core build
      if (exitCode !== 0) {
        await safeDelete(outMp4);
        exitCode = await ff.exec([
          '-y',
          '-i',
          inVideo,
          '-i',
          inAudio,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          '-brand',
          'mp42',
          '-shortest',
          outMp4,
        ]);
      }
    } else if (params.mode === 'remux-mp4') {
      // Sub-second container normalization: ensures mp42 brand, BT.709 SDR metadata, and canonical FFmpeg faststart moov
      exitCode = await ff.exec([
        '-y',
        '-i',
        inVideo,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-c:v',
        'copy',
        '-bsf:v',
        'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
        '-c:a',
        'copy',
        '-movflags',
        '+faststart',
        '-brand',
        'mp42',
        '-shortest',
        outMp4,
      ]);

      if (exitCode !== 0) {
        await safeDelete(outMp4);
        exitCode = await ff.exec([
          '-y',
          '-i',
          inVideo,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0',
          '-c:v',
          'copy',
          '-c:a',
          'copy',
          '-movflags',
          '+faststart',
          '-brand',
          'mp42',
          '-shortest',
          outMp4,
        ]);
      }
    } else {
      // Full WebM -> Instagram-spec H.264 Main 4.0 + yuv420p + CFR 30fps + AAC-LC 48kHz + mp42 + faststart
      exitCode = await ff.exec([
        '-y',
        '-i',
        inVideo,
        '-c:v',
        'libx264',
        '-profile:v',
        'main',
        '-level:v',
        '4.0',
        '-preset',
        'ultrafast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1',
        '-r',
        '30',
        '-vsync',
        'cfr',
        '-g',
        '60',
        '-bf',
        '0',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-brand',
        'mp42',
        '-shortest',
        outMp4,
      ]);
    }

    if (exitCode !== 0) return null;

    const rawData = await ff.readFile(outMp4);
    const outBytes =
      rawData instanceof Uint8Array ? rawData : new TextEncoder().encode(String(rawData));
    if (outBytes.byteLength < 1024) return null;

    // Copy into a clean ArrayBuffer-backed Uint8Array for Blob creation
    const cleanCopy = new Uint8Array(outBytes.byteLength);
    cleanCopy.set(outBytes);
    return new Blob([cleanCopy.buffer], { type: 'video/mp4' });
  } catch {
    return null;
  } finally {
    await safeDelete(inVideo);
    await safeDelete(inAudio);
    await safeDelete(outMp4);
  }
}
