import express, { Express, NextFunction, Request, Response, Router } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import JSZip from 'jszip';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const PRIMARY_TEXT_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_TEXT_MODEL = 'gemini-3.5-flash-lite';
export const TTS_LITE_MODEL = 'gemini-3.8-flash-lite-tts';
export const TTS_EXPRESSIVE_MODEL = 'gemini-3.8-flash-tts';

const ALLOWED_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

function getApiKey(): string {
  const key = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    ''
  ).trim();
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY is missing on the server. Add GEMINI_API_KEY in AI Studio Settings > Secrets or your Vercel Project Environment Variables and redeploy.'
    );
  }
  return key;
}

let cachedAi: GoogleGenAI | null = null;
let cachedTtsAi: GoogleGenAI | null = null;
let cachedKey = '';

function getAiClient(): GoogleGenAI {
  const apiKey = getApiKey();
  if (!cachedAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
    cachedTtsAi = null;
  }
  return cachedAi;
}

function getTtsClient(): GoogleGenAI {
  const apiKey = getApiKey();
  if (!cachedTtsAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedTtsAi;
}

function shouldFallbackModel(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('404') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('AI_TIMEOUT')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`AI_TIMEOUT: ${label} exceeded ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (val) => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Runs a free-tier text/vision Gemini request with bounded per-attempt timeouts and
 * fast failover across gemini-4-hydrogen and gemini-3.5-flash-lite so serverless
 * requests never stall past gateway 504 limits.
 */
async function generateWithFreeTextModel(
  buildParams: (model: string, isFallback: boolean) => Parameters<GoogleGenAI['models']['generateContent']>[0],
  options?: { preferFastFirst?: boolean; primaryTimeoutMs?: number; fallbackTimeoutMs?: number }
) {
  const ai = getAiClient();
  const primaryTimeoutMs = options?.primaryTimeoutMs ?? 20000;
  const fallbackTimeoutMs = options?.fallbackTimeoutMs ?? 18000;
  const attempts: Array<{ model: string; isFallback: boolean; timeoutMs: number; delayAfterMs: number }> =
    options?.preferFastFirst
      ? [
          { model: FALLBACK_TEXT_MODEL, isFallback: true, timeoutMs: fallbackTimeoutMs, delayAfterMs: 400 },
          { model: PRIMARY_TEXT_MODEL, isFallback: false, timeoutMs: primaryTimeoutMs, delayAfterMs: 800 },
          { model: FALLBACK_TEXT_MODEL, isFallback: true, timeoutMs: fallbackTimeoutMs, delayAfterMs: 0 },
        ]
      : [
          { model: PRIMARY_TEXT_MODEL, isFallback: false, timeoutMs: primaryTimeoutMs, delayAfterMs: 400 },
          { model: FALLBACK_TEXT_MODEL, isFallback: true, timeoutMs: fallbackTimeoutMs, delayAfterMs: 800 },
          { model: FALLBACK_TEXT_MODEL, isFallback: true, timeoutMs: fallbackTimeoutMs, delayAfterMs: 0 },
        ];

  let lastError: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const { model, isFallback, timeoutMs, delayAfterMs } = attempts[i];
    try {
      return await withTimeout(
        ai.models.generateContent(buildParams(model, isFallback)),
        timeoutMs,
        model
      );
    } catch (err) {
      lastError = err;
      if (i < attempts.length - 1 && shouldFallbackModel(err)) {
        const jitter = Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, delayAfterMs + jitter));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function extractCleanErrorMessage(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
      if (parsed?.error?.message) return parsed.error.message;
      if (parsed?.message) return parsed.message;
    } catch {
      // Keep original string if not valid JSON
    }
  }
  return trimmed;
}

function formatApiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const clean = extractCleanErrorMessage(raw);
  if (clean.includes('GEMINI_API_KEY is missing')) {
    return { status: 500, message: clean };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message:
        'Gemini API key was rejected. Check GEMINI_API_KEY in AI Studio Settings > Secrets or Vercel Environment Variables.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message:
        'Free-tier rate limit reached momentarily across free Gemini models. Wait a few seconds and retry.',
    };
  }
  if (raw.includes('AI_TIMEOUT') || raw.includes('DEADLINE_EXCEEDED') || raw.includes('504')) {
    return {
      status: 504,
      message:
        'The AI model took too long to respond. Please retry—the system will automatically switch to the faster free Gemini model.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || clean.toLowerCase().includes('high demand')) {
    return {
      status: 503,
      message:
        'Free Gemini models are temporarily experiencing a high-demand spike (503). Wait a few seconds and retry.',
    };
  }
  return { status: 500, message: clean || 'Upstream AI agent request failed.' };
}

function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('169.254.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function stripXmlTags(xml: string): string {
  return xml
    .replace(/<w:p[^>]*>/g, '\n')
    .replace(/<a:p[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractTextFromOfficeZip(base64: string, ext: 'docx' | 'pptx'): Promise<string> {
  const buffer = Buffer.from(base64, 'base64');
  const zip = await JSZip.loadAsync(buffer);
  if (ext === 'docx') {
    const docXml = zip.file('word/document.xml');
    if (!docXml) {
      throw new Error('Could not find document body inside DOCX archive.');
    }
    const xmlStr = await docXml.async('string');
    return stripXmlTags(xmlStr);
  }
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.match(/slide(\d+)/i)?.[1] ?? '0', 10);
      const numB = parseInt(b.match(/slide(\d+)/i)?.[1] ?? '0', 10);
      return numA - numB;
    });
  if (slideFiles.length === 0) {
    throw new Error('Could not find slides inside PPTX archive.');
  }
  const slides: string[] = [];
  for (let i = 0; i < slideFiles.length; i++) {
    const xmlStr = await zip.files[slideFiles[i]].async('string');
    const cleaned = stripXmlTags(xmlStr);
    if (cleaned) {
      slides.push(`Slide ${i + 1}:\n${cleaned}`);
    }
  }
  return slides.join('\n\n');
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2].replace(/\s+/g, '') };
}

function readWavDurationSec(wavBuffer: Buffer): number {
  if (wavBuffer.length >= 44 && wavBuffer.toString('ascii', 0, 4) === 'RIFF') {
    const channels = wavBuffer.readUInt16LE(22) || 1;
    const sampleRate = wavBuffer.readUInt32LE(24) || 24000;
    const bitsPerSample = wavBuffer.readUInt16LE(34) || 16;
    const bytesPerSec = sampleRate * channels * (bitsPerSample / 8);
    if (bytesPerSec > 0) {
      const dataBytes = Math.max(0, wavBuffer.length - 44);
      return Number((dataBytes / bytesPerSec).toFixed(2));
    }
  }
  return Number((Math.max(0, wavBuffer.length - 44) / 48000).toFixed(2));
}

function checkFfmpegAvailable(): boolean {
  return fs.existsSync('/usr/bin/ffmpeg');
}

function resolveSafePresetImage(localAssetPath: string): string | null {
  const cleanRel = localAssetPath.replace(/^\/+/, '');
  const roots = [
    path.resolve(process.cwd(), 'src/assets/images'),
    path.resolve(process.cwd(), 'dist/src/assets/images'),
  ];
  const fileName = path.basename(cleanRel);
  for (const baseDir of roots) {
    const candidate = path.resolve(baseDir, fileName);
    if (candidate.startsWith(baseDir + path.sep) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function createApiRouter(): Router {
  const router = express.Router();

  // If a serverless host (e.g. Vercel) already parsed or drained the request stream, mark _body so express.json never hangs waiting for 'end'
  router.use((req: Request, _res: Response, next: NextFunction) => {
    const reqAny = req as Request & { _body?: boolean };
    if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
      try {
        req.body = JSON.parse(req.body);
      } catch {
        // Leave string body as-is if not JSON
      }
      reqAny._body = true;
    } else if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      reqAny._body = true;
    } else if (req.readableEnded) {
      reqAny._body = true;
    }
    next();
  });
  router.use(express.json({ limit: '28mb' }));

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ffmpegAvailable: checkFfmpegAvailable(),
      apiKeyConfigured: Boolean(
        (
          process.env.GEMINI_API_KEY ||
          process.env.GOOGLE_API_KEY ||
          process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
          ''
        ).trim()
      ),
      nemotronProvider: process.env.NVIDIA_API_KEY?.trim()
        ? 'nvidia-nim'
        : process.env.OPENROUTER_API_KEY?.trim()
          ? 'openrouter-free'
          : 'gemini-fallback',
      models: {
        text: PRIMARY_TEXT_MODEL,
        fallbackText: FALLBACK_TEXT_MODEL,
        tts: TTS_LITE_MODEL,
        expressiveTts: TTS_EXPRESSIVE_MODEL,
        nemotronDirector: process.env.NVIDIA_API_KEY?.trim()
          ? 'NVIDIA Nemotron 3 (NIM)'
          : process.env.OPENROUTER_API_KEY?.trim()
            ? 'NVIDIA Nemotron 3 Ultra (:free)'
            : 'Gemini 4 Hydrogen (Nemotron fallback)',
        humanActorsEngine: process.env.HF_TOKEN?.trim()
          ? 'FLUX.1-schnell + Wan 2.2 / LTX-Video AI'
          : 'FLUX.1-schnell + LTX-Video Distilled (Free)',
        cinemaWebglEngine: 'Three.js 9-Pass WebGL + Verlet + Motion Blur + Free Gemini',
      },
    });
  });

  // Strict allowlisted HTTPS media proxy for editorial photos + free AI 3D video/CGI generators (Wan 2.2 / Wan 2.1 / FLUX Spaces)
  // Ensures every curated photo, 3D CGI keyframe, and Wan MP4 clip loads cleanly into HTML5 Video/Canvas & H.264 MP4 export without CORS errors.
  const isAllowedProxyMediaHost = (hostname: string): boolean => {
    const h = hostname.toLowerCase();
    return (
      h === 'upload.wikimedia.org' ||
      h === 'thumb.wikimedia.org' ||
      h === 'images-assets.nasa.gov' ||
      h === 'live.staticflickr.com' ||
      h === 'c1.staticflickr.com' ||
      h === 'c2.staticflickr.com' ||
      /^farm\d+\.staticflickr\.com$/.test(h) ||
      h === 'images.rawpixel.com' ||
      h === 'cdn.stocksnap.io' ||
      h === 'images.pexels.com' ||
      h === 'images.unsplash.com' ||
      /^[a-z0-9][a-z0-9-]*\.hf\.space$/.test(h) ||
      h === 'cdn-uploads.huggingface.co' ||
      h === 'image.pollinations.ai' ||
      h === 'r2.aihorde.net'
    );
  };

  router.get('/media/proxy', async (req: Request, res: Response) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      if (!rawUrl || rawUrl.length > 2048) {
        res.status(400).json({ error: 'Missing or invalid media url.' });
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        res.status(400).json({ error: 'Malformed media url.' });
        return;
      }
      if (parsed.protocol !== 'https:' || !isAllowedProxyMediaHost(parsed.hostname)) {
        res.status(403).json({ error: 'Media host is not on the public cinema allowlist.' });
        return;
      }

      const proxyHeaders: Record<string, string> = {
        'User-Agent': 'FrameCastStudio/3.0 (https://framecast.studio)',
        Accept: 'video/mp4,video/webm,image/webp,image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5',
      };
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader.trim())) {
        proxyHeaders.Range = rangeHeader.trim();
      }
      const hfToken = process.env.HF_TOKEN?.trim();
      if (
        hfToken &&
        (/^[a-z0-9][a-z0-9-]*\.hf\.space$/.test(parsed.hostname.toLowerCase()) ||
          parsed.hostname.toLowerCase() === 'cdn-uploads.huggingface.co')
      ) {
        proxyHeaders.Authorization = `Bearer ${hfToken}`;
      }

      const upstream = await fetch(parsed.toString(), {
        headers: proxyHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
      });

      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).end();
        return;
      }

      // Verify final redirected URL is still on the strict allowlist (prevents open-redirect SSRF)
      try {
        const finalUrl = new URL(upstream.url || parsed.toString());
        if (finalUrl.protocol !== 'https:' || !isAllowedProxyMediaHost(finalUrl.hostname)) {
          res.status(403).end();
          return;
        }
      } catch {
        res.status(403).end();
        return;
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const isImage = contentType.startsWith('image/');
      const isVideo =
        contentType.startsWith('video/mp4') ||
        contentType.startsWith('video/webm') ||
        (contentType.includes('octet-stream') && /\.mp4(\?|$)/i.test(parsed.pathname));

      if (!isImage && !isVideo) {
        res.status(415).end();
        return;
      }

      const maxBytes = isVideo ? 35 * 1024 * 1024 : 12 * 1024 * 1024;
      const arr = await upstream.arrayBuffer();
      if (arr.byteLength === 0 || arr.byteLength > maxBytes) {
        res.status(413).end();
        return;
      }

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', isVideo ? 'video/mp4' : contentType.split(';')[0]);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Accept-Ranges', 'bytes');
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(Buffer.from(arr));
    } catch {
      res.status(502).end();
    }
  });

  // Stage 1: Content Processing Agent - Extract Text from PDF / DOCX / PPTX / TXT / URL
  router.post('/agents/extract-content', async (req: Request, res: Response) => {
    try {
      const {
        rawText,
        url,
        fileName,
        fileBase64,
        fileMimeType,
      }: {
        rawText?: string;
        url?: string;
        fileName?: string;
        fileBase64?: string;
        fileMimeType?: string;
      } = req.body ?? {};

      const segments: string[] = [];

      if (typeof rawText === 'string' && rawText.trim().length > 0) {
        segments.push(rawText.trim().slice(0, 28000));
      }

      if (typeof fileBase64 === 'string' && fileBase64.length > 0) {
        const lowerName = (fileName || '').toLowerCase();
        const mime = (fileMimeType || '').toLowerCase();

        if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
          const pdfResp = await generateWithFreeTextModel(
            (model, isFallback) => ({
              model,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'application/pdf',
                      data: fileBase64,
                    },
                  },
                  {
                    text: 'Extract all meaningful text, headings, key numbers, and main concepts from this PDF document verbatim in clean plain text suitable for preparing a video script.',
                  },
                ],
              },
              config: isFallback
                ? undefined
                : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
            }),
            { preferFastFirst: true, fallbackTimeoutMs: 20000, primaryTimeoutMs: 20000 }
          );
          if (pdfResp.text) {
            segments.push(`Uploaded PDF (${fileName || 'document.pdf'}):\n${pdfResp.text.trim()}`);
          }
        } else if (
          lowerName.endsWith('.docx') ||
          mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ) {
          const extracted = await extractTextFromOfficeZip(fileBase64, 'docx');
          if (extracted) {
            segments.push(
              `Uploaded DOCX (${fileName || 'document.docx'}):\n${extracted.slice(0, 24000)}`
            );
          }
        } else if (
          lowerName.endsWith('.pptx') ||
          mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        ) {
          const extracted = await extractTextFromOfficeZip(fileBase64, 'pptx');
          if (extracted) {
            segments.push(
              `Uploaded PPTX (${fileName || 'deck.pptx'}):\n${extracted.slice(0, 24000)}`
            );
          }
        } else if (
          mime.startsWith('text/') ||
          lowerName.endsWith('.txt') ||
          lowerName.endsWith('.md') ||
          lowerName.endsWith('.csv')
        ) {
          const decoded = Buffer.from(fileBase64, 'base64').toString('utf8').trim();
          if (decoded) {
            segments.push(`Uploaded Text (${fileName || 'notes.txt'}):\n${decoded.slice(0, 24000)}`);
          }
        } else {
          res.status(400).json({
            error: 'Unsupported file type. Upload PDF, DOCX, PPTX, TXT, or Markdown.',
          });
          return;
        }
      }

      if (typeof url === 'string' && url.trim().length > 0) {
        const cleanUrl = url.trim();
        if (!isSafePublicUrl(cleanUrl)) {
          res.status(400).json({
            error: 'Please enter a valid public http:// or https:// URL.',
          });
          return;
        }

        // Fast-path: fetch the public webpage directly (< 1.5s) to avoid slow Gemini urlContext 504 timeouts
        let directWebText = '';
        try {
          const pageResp = await fetch(cleanUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; FrameCastStudio/3.0; +https://framecast.studio)',
              Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(8000),
          });
          if (pageResp.ok && isSafePublicUrl(pageResp.url || cleanUrl)) {
            const rawHtml = (await pageResp.text()).slice(0, 350000);
            const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            const pageTitle = titleMatch ? stripXmlTags(titleMatch[1]) : '';
            const cleaned = rawHtml
              .replace(/<script[\s\S]*?<\/script>/gi, ' ')
              .replace(/<style[\s\S]*?<\/style>/gi, ' ')
              .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
              .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
              .replace(/<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' ')
              .replace(/<\/(p|div|li|h1|h2|h3|h4|article|section|br)>/gi, '\n')
              .replace(/<[^>]+>/g, ' ')
              .replace(/&nbsp;/gi, ' ')
              .replace(/&amp;/gi, '&')
              .replace(/&quot;/gi, '"')
              .replace(/&#39;/gi, "'")
              .replace(/&lt;/gi, '<')
              .replace(/&gt;/gi, '>')
              .replace(/[ \t]+/g, ' ')
              .replace(/\n{3,}/g, '\n\n')
              .trim();
            if (cleaned.length >= 160) {
              directWebText = `${pageTitle ? `${pageTitle}\n\n` : ''}${cleaned.slice(0, 22000)}`;
            }
          }
        } catch {
          // Fall back to Gemini urlContext below
        }

        if (directWebText) {
          segments.push(`Web Source (${cleanUrl}):\n${directWebText}`);
        } else {
          const urlResp = await generateWithFreeTextModel(
            (model, isFallback) => ({
              model,
              contents: `Read the web page at ${cleanUrl} and extract the main topic, key facts, statistics, and structured talking points in clean plain text.`,
              config: {
                tools: [{ urlContext: {} }],
                ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
              },
            }),
            { preferFastFirst: true, fallbackTimeoutMs: 16000, primaryTimeoutMs: 16000 }
          );
          if (urlResp.text) {
            segments.push(`Web Source (${cleanUrl}):\n${urlResp.text.trim()}`);
          }
        }
      }

      const extractedText = segments.join('\n\n---\n\n').trim();
      if (!extractedText) {
        res.status(400).json({
          error: 'Provide a topic, pasted text, document (PDF/DOCX/PPTX/TXT), or public URL.',
        });
        return;
      }

      res.json({
        extractedText: extractedText.slice(0, 32000),
        charCount: extractedText.length,
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Strictly validated output language configuration
  const LANGUAGE_META = {
    en: {
      name: 'English',
      nativeScriptNote: 'Natural conversational broadcast English.',
      ttsDirective: 'Spoken clearly in natural English (en-US)',
      wpmTarget: 145,
    },
    ml: {
      name: 'Malayalam',
      nativeScriptNote:
        'Natural, fluent, conversational spoken Malayalam written strictly in Malayalam Unicode script (മലയാളം). Avoid robotic literal translation and avoid English transliteration.',
      ttsDirective: 'Spoken clearly and naturally in fluent Malayalam (ml-IN)',
      wpmTarget: 105,
    },
    de: {
      name: 'German',
      nativeScriptNote:
        'Natural, fluent broadcast German (Deutsch) with clear spoken cadence and natural phrasing.',
      ttsDirective: 'Spoken clearly and naturally in fluent German (de-DE)',
      wpmTarget: 135,
    },
  } as const;

  type SupportedLang = keyof typeof LANGUAGE_META;

  const resolveLanguage = (raw?: string): SupportedLang => {
    if (raw === 'ml' || raw === 'de' || raw === 'en') return raw;
    return 'en';
  };

  // Stage 2: Content Processing Agent - Gemini Analysis, Summary & Presentation Script
  router.post('/agents/analyze-and-script', async (req: Request, res: Response) => {
    try {
      const {
        extractedText,
        targetDurationSec = 45,
        tone = 'Clear executive briefing',
        audience = 'General professional audience',
        language = 'en',
      }: {
        extractedText?: string;
        targetDurationSec?: number;
        tone?: string;
        audience?: string;
        language?: string;
      } = req.body ?? {};

      if (!extractedText || typeof extractedText !== 'string' || !extractedText.trim()) {
        res.status(400).json({ error: 'Missing extractedText for Content Processing Agent.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const clampedDuration = Math.min(120, Math.max(20, Number(targetDurationSec) || 45));
      const targetWords = Math.round((clampedDuration / 60) * langMeta.wpmTarget);

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Analyze the following source material and produce a concise executive summary plus a spoken presenter video script.

Output Language: ${langMeta.name}
Language Guidelines: ${langMeta.nativeScriptNote}
Target video length: ~${clampedDuration} seconds (~${targetWords} spoken words total).
Target tone: ${tone}
Target audience: ${audience}

Write ALL fields (projectTitle, summary, keyTakeaways, presentationScript) natively in ${langMeta.name}.

Source material:
${extractedText.slice(0, 24000)}`,
        config: {
          systemInstruction:
            `You are a senior multilingual documentary & cinema scriptwriter. Write vivid, natural voiceover narration in ${langMeta.name} designed to accompany realistic full-screen cinema footage. Avoid stage brackets, markdown symbols, or references to an on-camera presenter.`,
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              projectTitle: {
                type: Type.STRING,
                description: 'Crisp, compelling 3 to 7 word title for the video.',
              },
              summary: {
                type: Type.STRING,
                description: '2-3 sentence summary of the core message.',
              },
              audience: { type: Type.STRING },
              tone: { type: Type.STRING },
              keyTakeaways: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '3 to 5 concise bullet takeaways.',
              },
              presentationScript: {
                type: Type.STRING,
                description: 'Complete spoken presenter narration script ready for voiceover.',
              },
            },
            required: [
              'projectTitle',
              'summary',
              'audience',
              'tone',
              'keyTakeaways',
              'presentationScript',
            ],
          },
        },
      }));

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        ...parsed,
        extractedSourceChars: extractedText.length,
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 3: Cinematography & Shot Director Agent
  router.post('/agents/storyboard', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle,
        summary,
        presentationScript,
        keyTakeaways = [],
        sceneCount = 4,
        preferredColorGrade = 'cinematic-teal',
        preferredOverlayStyle = 'lower-third',
        language = 'en',
      }: {
        projectTitle?: string;
        summary?: string;
        presentationScript?: string;
        keyTakeaways?: string[];
        sceneCount?: number;
        preferredColorGrade?: string;
        preferredOverlayStyle?: string;
        language?: string;
      } = req.body ?? {};

      if (!presentationScript || typeof presentationScript !== 'string') {
        res.status(400).json({ error: 'Missing presentationScript for Cinematography Agent.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const clampedScenes = Math.min(6, Math.max(3, Number(sceneCount) || 4));

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Direct this story into exactly ${clampedScenes} sequential full-screen realistic documentary video scenes backed by AUTHENTIC HD footage and real-world photography depicting the EXACT people, places, technologies, products, or events in the user's input (NO presenter on screen, NO VR interfaces, NO generic filler).

Output Language for Voiceover Narration & Minimal Titles: ${langMeta.name} (${langMeta.nativeScriptNote})
Project Title: ${projectTitle || 'Untitled Film'}
Summary: ${summary || ''}
Key Takeaways: ${Array.isArray(keyTakeaways) ? keyTakeaways.join(' | ') : ''}
Preferred Color Grade: ${preferredColorGrade}
Preferred Overlay Style: ${preferredOverlayStyle}

Full Voiceover Script:
${presentationScript.slice(0, 12000)}

Strict Cinematography & Exact-Visual Rules:
- Write every scene's title, spoken narration, visual.headline, visual.subheadline, visual.kicker, and visual.captionHighlight strictly in ${langMeta.name}.
- Keep each scene's narration vivid and rhythmic (${langKey === 'ml' ? '14 to 28' : '18 to 36'} words per scene).
- CRITICAL — EXACT CONTENT VISUAL MATCHING (all visual queries MUST be in concrete, real-world ENGLISH):
  - visual.exactVisualSubject: the EXACT real-world subject, landmark, place, species, technology, or object spoken about in THIS scene (e.g., "Munnar tea plantations Kerala", "Kochi Chinese fishing nets", "photovoltaic solar power farm", "James Webb Space Telescope", "offshore wind turbine ocean", "battery energy storage substation"). Be hyper-specific to the user's input!
  - visual.videoSearchQuery: 2 to 4 concrete real-world ENGLISH photography/video nouns for Shot 1 (establishing shot) of this exact subject. NEVER use abstract nouns like "innovation", "growth", "efficiency", "future", or "strategy"!
  - visual.secondaryShotQuery: a DIFFERENT complementary 2 to 4 word concrete ENGLISH visual query for Shot 2 (action/medium cutaway) of the SAME scene topic (e.g., if Shot 1 is "kerala houseboat backwaters", Shot 2 is "palm trees canal alappuzha").
  - visual.tertiaryShotQuery: a DIFFERENT 2 to 4 word concrete ENGLISH visual query for Shot 3 (close-up/detail or sunset/wide payoff shot) of the SAME scene topic (e.g., "vembanad lake sunset kerala").
  - visual.fallbackVideoQuery: slightly broader 2-word concrete ENGLISH real-world visual fallback for the exact subject (e.g., "kerala backwaters", "solar panels", "space telescope").
  - visual.shotPrompt: 1 crisp sentence describing exactly what real-world scene MUST appear on screen to match the narration verbatim.
  - visual.cameraMotion: vary across scenes ('dolly-in', 'pan-right', 'pan-left', 'crane-up', 'orbit-zoom').
  - visual.overlayStyle: use '${preferredOverlayStyle}' primarily (scene 1 may use 'title-card' if appropriate, and 1 scene with a strong stat may use 'metric-callout').
  - visual.colorGrade: honor '${preferredColorGrade}' (or subtly match the scene's mood).
  - Keep visual.headline short (3 to 6 words in ${langMeta.name}).`,
        config: {
          systemInstruction:
            `You are an award-winning Documentary Film Director & Visual Researcher. Output strict JSON for full-screen realistic videos in ${langMeta.name}. Every scene's visual queries MUST pinpoint the exact real-world places, objects, people, or phenomena in the source content so zero off-topic footage is ever shown.`,
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scenes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sceneNumber: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    narration: { type: Type.STRING },
                    emotion: {
                      type: Type.STRING,
                      enum: ['confident', 'enthusiastic', 'thoughtful', 'urgent', 'warm'],
                    },
                    estimatedDurationSec: { type: Type.NUMBER },
                    visual: {
                      type: Type.OBJECT,
                      properties: {
                        overlayStyle: {
                          type: Type.STRING,
                          enum: ['clean-cinema', 'lower-third', 'metric-callout', 'title-card'],
                        },
                        colorGrade: {
                          type: Type.STRING,
                          enum: [
                            'cinematic-teal',
                            'warm-documentary',
                            'editorial-clean',
                            'natural-emerald',
                            'nocturne-gold',
                          ],
                        },
                        kicker: { type: Type.STRING },
                        headline: { type: Type.STRING },
                        subheadline: { type: Type.STRING },
                        accentHex: { type: Type.STRING },
                        exactVisualSubject: { type: Type.STRING },
                        videoSearchQuery: { type: Type.STRING },
                        secondaryShotQuery: { type: Type.STRING },
                        tertiaryShotQuery: { type: Type.STRING },
                        fallbackVideoQuery: { type: Type.STRING },
                        shotPrompt: { type: Type.STRING },
                        cameraMotion: {
                          type: Type.STRING,
                          enum: ['dolly-in', 'pan-right', 'pan-left', 'crane-up', 'orbit-zoom'],
                        },
                        bRollTheme: {
                          type: Type.STRING,
                          enum: [
                            'tech-network',
                            'energy-nature',
                            'urban-future',
                            'space-science',
                            'studio-abstract',
                            'business-workspace',
                          ],
                        },
                        metrics: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              label: { type: Type.STRING },
                              value: { type: Type.STRING },
                            },
                            required: ['label', 'value'],
                          },
                        },
                        captionHighlight: { type: Type.STRING },
                      },
                      required: [
                        'overlayStyle',
                        'colorGrade',
                        'kicker',
                        'headline',
                        'subheadline',
                        'accentHex',
                        'exactVisualSubject',
                        'videoSearchQuery',
                        'secondaryShotQuery',
                        'tertiaryShotQuery',
                        'fallbackVideoQuery',
                        'shotPrompt',
                        'cameraMotion',
                        'bRollTheme',
                        'metrics',
                        'captionHighlight',
                      ],
                    },
                  },
                  required: [
                    'sceneNumber',
                    'title',
                    'narration',
                    'emotion',
                    'estimatedDurationSec',
                    'visual',
                  ],
                },
              },
            },
            required: ['scenes'],
          },
        },
      }));

      const parsed = JSON.parse((response.text ?? '{"scenes":[]}').trim());
      const scenes = (parsed.scenes || []).map((s: Record<string, unknown>, idx: number) => ({
        ...s,
        id: `scene-${idx + 1}-${crypto.randomBytes(3).toString('hex')}`,
        sceneNumber: idx + 1,
      }));
      res.json({ scenes });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 4A: AI Visual Curator & Multi-Source Realistic HD Media Agent
  // Gathers real HD videos & photography across Wikipedia Exact-Entity, Openverse CC0/CC-BY,
  // Wikimedia Commons (relevance-ranked), and NASA HD Media, then uses free Gemini 3.5 Flash Lite /
  // Gemini 4 Hydrogen to rank & curate 3 exact-match shots per scene depicting the user's exact input!
  router.post('/agents/generate-broll', async (req: Request, res: Response) => {
    try {
      const {
        videoSearchQuery = '',
        secondaryShotQuery = '',
        tertiaryShotQuery = '',
        fallbackVideoQuery = '',
        exactVisualSubject = '',
        shotPrompt = '',
        narration = '',
        sceneTitle = 'Cinematic Footage',
        sceneIndex = 0,
        excludeUrls = [],
      }: {
        videoSearchQuery?: string;
        secondaryShotQuery?: string;
        tertiaryShotQuery?: string;
        fallbackVideoQuery?: string;
        exactVisualSubject?: string;
        shotPrompt?: string;
        narration?: string;
        sceneTitle?: string;
        sceneIndex?: number;
        excludeUrls?: string[];
      } = req.body ?? {};

      const sanitizeQuery = (raw: string) =>
        String(raw || '')
          .replace(/[^a-zA-Z0-9\s-]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 72);

      const stripHtml = (raw?: string) =>
        String(raw || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 160);

      const excludeSet = new Set(
        Array.isArray(excludeUrls)
          ? excludeUrls.filter((u): u is string => typeof u === 'string' && u.length > 0)
          : []
      );

      const qExact = sanitizeQuery(exactVisualSubject);
      const qPrimary = sanitizeQuery(videoSearchQuery) || qExact || sanitizeQuery(sceneTitle);
      const qSecondary = sanitizeQuery(secondaryShotQuery) || qExact || qPrimary;
      const qTertiary = sanitizeQuery(tertiaryShotQuery) || sanitizeQuery(fallbackVideoQuery) || qPrimary;
      const qFallback = sanitizeQuery(fallbackVideoQuery) || qPrimary;

      const isDirectCorsHost = (u: string): boolean =>
        u.startsWith('https://upload.wikimedia.org/') ||
        u.startsWith('https://thumb.wikimedia.org/') ||
        u.startsWith('https://images-assets.nasa.gov/');

      const toClientImageUrl = (rawUrl: string): string | null => {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'https:') return null;
          if (isDirectCorsHost(rawUrl)) return rawUrl;
          if (isAllowedProxyMediaHost(parsed.hostname)) {
            return `/api/media/proxy?url=${encodeURIComponent(rawUrl)}`;
          }
          return null;
        } catch {
          return null;
        }
      };

      const isNonPhotoTitle = (title: string): boolean =>
        /\b(logo|icon|map|diagram|chart|flag|coat of arms|emblem|seal|signature|poster|stamp|svg|graph|plan|blueprint|schematic|screenshot|book cover|front page|newspaper|document|manuscript|certificate|vector|clipart|cartoon|illustration|drawing|sketch|infographic)\b/i.test(
          title
        );

      interface MediaCandidate {
        id: string;
        kind: 'video' | 'photo';
        videoUrl?: string;
        imageUrl?: string;
        posterUrl?: string;
        canonicalUrl: string;
        title: string;
        description: string;
        sourceLabel: string;
        queryUsed: string;
        width: number;
        height: number;
      }

      const seenCanonical = new Set<string>();
      const candidates: MediaCandidate[] = [];

      const pushCandidate = (c: Omit<MediaCandidate, 'id'>) => {
        if (!c.canonicalUrl || seenCanonical.has(c.canonicalUrl) || excludeSet.has(c.canonicalUrl)) {
          return;
        }
        if (c.imageUrl && excludeSet.has(c.imageUrl)) return;
        if (c.videoUrl && excludeSet.has(c.videoUrl)) return;
        seenCanonical.add(c.canonicalUrl);
        candidates.push({ ...c, id: `c${candidates.length + 1}` });
      };

      // 1. Wikipedia Exact-Entity High-Res Lead Photography (locks directly onto exact places, objects, tech, people)
      const searchWikipediaHeroPhotos = async (q: string) => {
        if (!q || q.length < 2) return;
        const apiUrl = new URL('https://en.wikipedia.org/w/api.php');
        apiUrl.searchParams.set('action', 'query');
        apiUrl.searchParams.set('generator', 'search');
        apiUrl.searchParams.set('gsrsearch', q);
        apiUrl.searchParams.set('gsrlimit', '6');
        apiUrl.searchParams.set('prop', 'pageimages|extracts');
        apiUrl.searchParams.set('exintro', '1');
        apiUrl.searchParams.set('exsentences', '1');
        apiUrl.searchParams.set('explaintext', '1');
        apiUrl.searchParams.set('piprop', 'thumbnail');
        apiUrl.searchParams.set('pithumbsize', '1600');
        apiUrl.searchParams.set('format', 'json');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/3.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(5500),
        });
        if (!r.ok) return;
        const json = (await r.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                index?: number;
                title?: string;
                extract?: string;
                thumbnail?: { source?: string; width?: number; height?: number };
              }
            >;
          };
        };

        const pages = Object.values(json.query?.pages || {}).sort(
          (a, b) => (a.index ?? 99) - (b.index ?? 99)
        );

        for (const page of pages) {
          const thumb = page.thumbnail;
          if (!thumb?.source) continue;
          const fileNamePart = thumb.source.split('/').pop() || '';
          if (isNonPhotoTitle(fileNamePart) || /\.svg(\.png)?$/i.test(fileNamePart)) continue;
          if ((thumb.width || 0) < 640 || (thumb.height || 0) < 400) continue;
          const clientUrl = toClientImageUrl(thumb.source);
          if (!clientUrl) continue;
          pushCandidate({
            kind: 'photo',
            imageUrl: clientUrl,
            canonicalUrl: thumb.source,
            title: (page.title || q).slice(0, 80),
            description: stripHtml(page.extract) || page.title || q,
            sourceLabel: 'Wikipedia Verified Photography',
            queryUsed: q,
            width: thumb.width || 1600,
            height: thumb.height || 900,
          });
        }
      };

      // 2. Openverse Free CC0/CC-BY Real-World Photography (Flickr, Wikimedia, Rawpixel, StockSnap)
      const searchOpenversePhotos = async (q: string, limit = 6) => {
        if (!q || q.length < 2) return;
        const apiUrl = new URL('https://api.openverse.org/v1/images/');
        apiUrl.searchParams.set('q', q);
        apiUrl.searchParams.set('page_size', String(limit));
        apiUrl.searchParams.set('mature', 'false');
        apiUrl.searchParams.set('category', 'photograph');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/3.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(5500),
        });
        if (!r.ok) return;
        const json = (await r.json()) as {
          results?: Array<{
            title?: string;
            url?: string;
            width?: number;
            height?: number;
            source?: string;
            tags?: Array<{ name?: string }>;
          }>;
        };

        for (const item of json.results || []) {
          if (!item.url || (item.width || 0) < 800 || (item.height || 0) < 500) continue;
          const rawTitle = item.title || q;
          if (isNonPhotoTitle(rawTitle)) continue;
          const clientUrl = toClientImageUrl(item.url);
          if (!clientUrl) continue;
          const tagSummary = (item.tags || [])
            .slice(0, 6)
            .map((t) => t.name)
            .filter(Boolean)
            .join(', ');
          pushCandidate({
            kind: 'photo',
            imageUrl: clientUrl,
            canonicalUrl: item.url,
            title: rawTitle.slice(0, 80),
            description: tagSummary ? `${rawTitle} (${tagSummary})`.slice(0, 160) : rawTitle.slice(0, 160),
            sourceLabel:
              item.source === 'flickr'
                ? 'Openverse CC Editorial Photo'
                : 'Openverse HD Photography',
            queryUsed: q,
            width: item.width || 1280,
            height: item.height || 800,
          });
        }
      };

      // 3. Wikimedia Commons Relevance-Ranked HD Videos
      const searchWikiVideos = async (q: string) => {
        if (!q || q.length < 2) return;
        const apiUrl = new URL('https://commons.wikimedia.org/w/api.php');
        apiUrl.searchParams.set('action', 'query');
        apiUrl.searchParams.set('generator', 'search');
        apiUrl.searchParams.set('gsrnamespace', '6');
        apiUrl.searchParams.set('gsrsearch', `filetype:video ${q}`);
        apiUrl.searchParams.set('gsrsort', 'relevance');
        apiUrl.searchParams.set('gsrlimit', '6');
        apiUrl.searchParams.set('prop', 'videoinfo');
        apiUrl.searchParams.set('viprop', 'url|mime|size|derivatives|thumburl|extmetadata');
        apiUrl.searchParams.set('iiurlwidth', '1280');
        apiUrl.searchParams.set('format', 'json');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/3.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(6500),
        });
        if (!r.ok) return;
        const json = (await r.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                index?: number;
                title?: string;
                videoinfo?: Array<{
                  url?: string;
                  mime?: string;
                  size?: number;
                  thumburl?: string;
                  extmetadata?: { ImageDescription?: { value?: string } };
                  derivatives?: Array<{ src?: string; type?: string; shortside?: number }>;
                }>;
              }
            >;
          };
        };

        const pages = Object.values(json.query?.pages || {}).sort(
          (a, b) => (a.index ?? 99) - (b.index ?? 99)
        );

        for (const page of pages) {
          const rawTitle = page.title || '';
          if (isNonPhotoTitle(rawTitle)) continue;
          const info = page.videoinfo?.[0];
          if (!info) continue;

          const derivs = Array.isArray(info.derivatives) ? info.derivatives : [];
          const pickDeriv =
            derivs.find(
              (d) =>
                typeof d.src === 'string' &&
                isDirectCorsHost(d.src) &&
                d.src.includes('.720p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            ) ||
            derivs.find(
              (d) =>
                typeof d.src === 'string' &&
                isDirectCorsHost(d.src) &&
                d.src.includes('.1080p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            ) ||
            derivs.find(
              (d) =>
                typeof d.src === 'string' &&
                isDirectCorsHost(d.src) &&
                d.src.includes('.480p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            );

          const rawVideo =
            typeof info.url === 'string' &&
            isDirectCorsHost(info.url) &&
            (info.mime === 'video/webm' || info.mime === 'video/mp4') &&
            (info.size || 0) < 28_000_000
              ? info.url.split('?')[0]
              : undefined;

          const videoUrl = pickDeriv?.src || rawVideo;
          if (!videoUrl || !isDirectCorsHost(videoUrl)) continue;

          const cleanTitle = rawTitle
            .replace(/^File:/i, '')
            .replace(/\.[^.]+$/, '')
            .replace(/_/g, ' ')
            .slice(0, 80);
          const desc = stripHtml(info.extmetadata?.ImageDescription?.value) || cleanTitle;
          pushCandidate({
            kind: 'video',
            videoUrl,
            posterUrl:
              typeof info.thumburl === 'string' && isDirectCorsHost(info.thumburl)
                ? info.thumburl
                : undefined,
            canonicalUrl: videoUrl,
            title: cleanTitle,
            description: desc,
            sourceLabel: 'Wikimedia CC0 HD Video',
            queryUsed: q,
            width: 1280,
            height: 720,
          });
        }
      };

      // 4. Wikimedia Commons Relevance-Ranked 1600px Editorial Photography
      const searchWikiPhotos = async (q: string) => {
        if (!q || q.length < 2) return;
        const apiUrl = new URL('https://commons.wikimedia.org/w/api.php');
        apiUrl.searchParams.set('action', 'query');
        apiUrl.searchParams.set('generator', 'search');
        apiUrl.searchParams.set('gsrnamespace', '6');
        apiUrl.searchParams.set('gsrsearch', `filetype:bitmap ${q}`);
        apiUrl.searchParams.set('gsrsort', 'relevance');
        apiUrl.searchParams.set('gsrlimit', '8');
        apiUrl.searchParams.set('prop', 'imageinfo');
        apiUrl.searchParams.set('iiprop', 'url|mime|dimensions|extmetadata');
        apiUrl.searchParams.set('iiurlwidth', '1600');
        apiUrl.searchParams.set('format', 'json');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/3.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(5500),
        });
        if (!r.ok) return;
        const json = (await r.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                index?: number;
                title?: string;
                imageinfo?: Array<{
                  thumburl?: string;
                  url?: string;
                  mime?: string;
                  width?: number;
                  height?: number;
                  extmetadata?: { ImageDescription?: { value?: string } };
                }>;
              }
            >;
          };
        };

        const pages = Object.values(json.query?.pages || {}).sort(
          (a, b) => (a.index ?? 99) - (b.index ?? 99)
        );

        for (const page of pages) {
          const rawTitle = page.title || '';
          if (isNonPhotoTitle(rawTitle)) continue;
          const info = page.imageinfo?.[0];
          if (!info) continue;
          const imgUrl = info.thumburl || info.url;
          if (
            !imgUrl ||
            (info.width || 900) < 760 ||
            (info.height || 500) < 480 ||
            !isDirectCorsHost(imgUrl) ||
            !(info.mime === 'image/jpeg' || info.mime === 'image/webp' || info.mime === 'image/png')
          ) {
            continue;
          }
          const cleanTitle = rawTitle
            .replace(/^File:/i, '')
            .replace(/\.[^.]+$/, '')
            .replace(/_/g, ' ')
            .slice(0, 80);
          const desc = stripHtml(info.extmetadata?.ImageDescription?.value) || cleanTitle;
          pushCandidate({
            kind: 'photo',
            imageUrl: imgUrl,
            canonicalUrl: imgUrl,
            title: cleanTitle,
            description: desc,
            sourceLabel: 'Wikimedia HD Photography',
            queryUsed: q,
            width: info.width || 1600,
            height: info.height || 1000,
          });
        }
      };

      // 5. NASA Public Domain HD Videos & Photography (for space/earth/science/climate/aviation)
      const shouldQueryNasa =
        /\b(space|earth|orbit|planet|satellite|mars|moon|lunar|solar|sun|galaxy|telescope|astronaut|rocket|nasa|atmosphere|ocean|climate|hurricane|glacier|volcano|aviation|iss)\b/i.test(
          `${qExact} ${qPrimary} ${qSecondary} ${sceneTitle} ${narration}`
        );

      const searchNasaMedia = async (q: string) => {
        if (!shouldQueryNasa || !q) return;
        const [vidRes, imgRes] = await Promise.allSettled([
          fetch(
            `https://images-api.nasa.gov/search?q=${encodeURIComponent(q)}&media_type=video&page_size=4`,
            { headers: { 'User-Agent': 'FrameCastStudio/3.0' }, signal: AbortSignal.timeout(5000) }
          ),
          fetch(
            `https://images-api.nasa.gov/search?q=${encodeURIComponent(q)}&media_type=image&page_size=4`,
            { headers: { 'User-Agent': 'FrameCastStudio/3.0' }, signal: AbortSignal.timeout(5000) }
          ),
        ]);

        if (vidRes.status === 'fulfilled' && vidRes.value.ok) {
          const json = (await vidRes.value.json()) as {
            collection?: {
              items?: Array<{
                href?: string;
                data?: Array<{ title?: string; description?: string }>;
                links?: Array<{ href?: string; rel?: string }>;
              }>;
            };
          };
          const items = (json.collection?.items || []).slice(0, 2);
          await Promise.allSettled(
            items.map(async (item) => {
              if (!item.href) return;
              const colResp = await fetch(item.href, { signal: AbortSignal.timeout(3500) });
              if (!colResp.ok) return;
              const files = (await colResp.json()) as string[];
              const mp4 =
                files.find((f) => /~medium\.mp4$/i.test(f) && isDirectCorsHost(f)) ||
                files.find((f) => /~mobile\.mp4$/i.test(f) && isDirectCorsHost(f)) ||
                files.find((f) => /\.mp4$/i.test(f) && isDirectCorsHost(f));
              if (!mp4) return;
              const poster = item.links?.find((l) => l.rel === 'preview')?.href;
              pushCandidate({
                kind: 'video',
                videoUrl: mp4.replace(/^http:\/\//, 'https://'),
                posterUrl: poster && isDirectCorsHost(poster) ? poster : undefined,
                canonicalUrl: mp4,
                title: (item.data?.[0]?.title || q).slice(0, 80),
                description: stripHtml(item.data?.[0]?.description) || q,
                sourceLabel: 'NASA Public Domain HD Video',
                queryUsed: q,
                width: 1280,
                height: 720,
              });
            })
          );
        }

        if (imgRes.status === 'fulfilled' && imgRes.value.ok) {
          const json = (await imgRes.value.json()) as {
            collection?: {
              items?: Array<{
                data?: Array<{ title?: string; description?: string }>;
                links?: Array<{ href?: string; rel?: string }>;
              }>;
            };
          };
          for (const item of (json.collection?.items || []).slice(0, 4)) {
            const href = item.links?.find((l) => l.rel === 'preview')?.href;
            if (!href || !isDirectCorsHost(href)) continue;
            pushCandidate({
              kind: 'photo',
              imageUrl: href,
              canonicalUrl: href,
              title: (item.data?.[0]?.title || q).slice(0, 80),
              description: stripHtml(item.data?.[0]?.description) || q,
              sourceLabel: 'NASA Public Domain Imagery',
              queryUsed: q,
              width: 1280,
              height: 800,
            });
          }
        }
      };

      // Run multi-source searches in parallel across the scene's exact subject & 3 shot queries
      await Promise.allSettled([
        searchWikipediaHeroPhotos(qExact || qPrimary),
        searchOpenversePhotos(qPrimary, 6),
        searchWikiPhotos(qPrimary),
        searchWikiVideos(qPrimary),
        searchNasaMedia(qPrimary),
        qSecondary !== qPrimary ? searchOpenversePhotos(qSecondary, 4) : Promise.resolve(),
        qSecondary !== qPrimary ? searchWikiPhotos(qSecondary) : Promise.resolve(),
        qTertiary !== qPrimary && qTertiary !== qSecondary
          ? searchWikiPhotos(qTertiary)
          : Promise.resolve(),
      ]);

      // Broad fallback expansion only if specific queries returned fewer than 3 candidates
      if (candidates.length < 3 && qFallback && qFallback !== qPrimary) {
        await Promise.allSettled([
          searchOpenversePhotos(qFallback, 5),
          searchWikiPhotos(qFallback),
          searchWikipediaHeroPhotos(qFallback),
        ]);
      }

      if (candidates.length === 0) {
        res.json({
          bRollMedia: {
            mediaKind: 'procedural',
            title: sceneTitle,
            sourceLabel: 'Cinematic Motion Engine',
            searchQueryUsed: qPrimary || sceneTitle,
            aiVerified: false,
          },
        });
        return;
      }

      // Stage 4A-2: Free AI Visual Curator (gemini-3.5-flash-lite / gemini-4-hydrogen)
      // Semantically verifies and selects the EXACT 3 most authentic, on-topic shots for this scene's narration!
      let primaryPick: MediaCandidate | undefined;
      let secondaryPick: MediaCandidate | undefined;
      let tertiaryPick: MediaCandidate | undefined;
      let relevanceNote = '';
      let aiVerified = false;

      try {
        const pool = candidates.slice(0, 20);
        const candidateLines = pool
          .map(
            (c) =>
              `${c.id} | [${c.kind.toUpperCase()}] | ${c.sourceLabel} | ${c.width}x${c.height} | Title: "${c.title}" | Desc: "${c.description}"`
          )
          .join('\n');

        const ai = getAiClient();
        const curatorPrompt = `You are a Documentary Picture Editor selecting the EXACT visuals for one video scene.

Scene Title: ${sceneTitle}
Exact Visual Subject: ${exactVisualSubject || qPrimary}
Director Shot Prompt: ${shotPrompt || qPrimary}
Exact Scene Narration: "${narration || sceneTitle}"

Candidate Real-World Media Pool:
${candidateLines}

Strict Selection Rules:
1. ACCURACY FIRST: Select ONLY candidates that truly show the exact subject, place, object, or activity described in the narration & exact visual subject.
2. NEVER pick an off-topic video just because it is a video! Only pick a [VIDEO] for primaryId if that video genuinely depicts the exact scene subject. If a [PHOTO] is a much more exact visual match than a loosely related video, pick the [PHOTO] as primaryId!
3. Choose 3 DIFFERENT candidate IDs when available:
   - primaryId: Best establishing shot (HD video if exact match, otherwise crispest high-res photo of the exact subject).
   - secondaryId: Best complementary 2nd [PHOTO] (different angle or second concept in the narration; must be a [PHOTO] and different from primaryId, or empty string if none relevant).
   - tertiaryId: Best 3rd [PHOTO] cutaway/detail shot (must be a [PHOTO] and different from primaryId & secondaryId, or empty string if none relevant).
4. Write a concise 1-sentence relevanceNote explaining how the chosen visuals match the scene content.`;

        let curatorText = '';
        for (const model of [FALLBACK_TEXT_MODEL, PRIMARY_TEXT_MODEL]) {
          try {
            const resp = await ai.models.generateContent({
              model,
              contents: curatorPrompt,
              config: {
                ...(model === PRIMARY_TEXT_MODEL
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    primaryId: { type: Type.STRING },
                    secondaryId: { type: Type.STRING },
                    tertiaryId: { type: Type.STRING },
                    relevanceNote: { type: Type.STRING },
                  },
                  required: ['primaryId', 'secondaryId', 'tertiaryId', 'relevanceNote'],
                },
              },
            });
            curatorText = (resp.text ?? '').trim();
            if (curatorText) break;
          } catch {
            // Try fallback free model
          }
        }

        if (curatorText) {
          const picked = JSON.parse(curatorText) as {
            primaryId?: string;
            secondaryId?: string;
            tertiaryId?: string;
            relevanceNote?: string;
          };
          const byId = new Map(pool.map((c) => [c.id, c]));
          primaryPick = picked.primaryId ? byId.get(picked.primaryId) : undefined;
          const sec = picked.secondaryId ? byId.get(picked.secondaryId) : undefined;
          const tert = picked.tertiaryId ? byId.get(picked.tertiaryId) : undefined;

          if (sec && sec.id !== primaryPick?.id && sec.imageUrl) {
            secondaryPick = sec;
          }
          if (
            tert &&
            tert.id !== primaryPick?.id &&
            tert.id !== secondaryPick?.id &&
            tert.imageUrl
          ) {
            tertiaryPick = tert;
          }
          relevanceNote = (picked.relevanceNote || '').trim().slice(0, 180);
          aiVerified = Boolean(primaryPick);
        }
      } catch {
        // Fall through to relevance-ordered top candidates if curator call fails transiently
      }

      // Deterministic relevance-ordered fallback if AI curator didn't select
      if (!primaryPick) {
        const photoPool = candidates.filter((c) => c.kind === 'photo' && c.imageUrl);
        primaryPick = photoPool[sceneIndex % Math.max(1, photoPool.length)] || candidates[0];
      }
      if (!secondaryPick) {
        secondaryPick = candidates.find(
          (c) => c.kind === 'photo' && c.imageUrl && c.id !== primaryPick?.id
        );
      }
      if (!tertiaryPick) {
        tertiaryPick = candidates.find(
          (c) =>
            c.kind === 'photo' &&
            c.imageUrl &&
            c.id !== primaryPick?.id &&
            c.id !== secondaryPick?.id
        );
      }

      const isVideo = primaryPick.kind === 'video' && Boolean(primaryPick.videoUrl);
      res.json({
        bRollMedia: {
          mediaKind: isVideo ? 'video' : 'animated-image',
          videoUrl: isVideo ? primaryPick.videoUrl : undefined,
          imageUrl: isVideo ? primaryPick.posterUrl || secondaryPick?.imageUrl : primaryPick.imageUrl,
          posterUrl: primaryPick.posterUrl || primaryPick.imageUrl,
          secondaryImageUrl: secondaryPick?.imageUrl,
          tertiaryImageUrl: tertiaryPick?.imageUrl,
          title: primaryPick.title,
          sourceLabel: aiVerified ? `AI-Curated · ${primaryPick.sourceLabel}` : primaryPick.sourceLabel,
          searchQueryUsed: primaryPick.queryUsed,
          relevanceNote: relevanceNote || `Matched to "${exactVisualSubject || qPrimary}"`,
          aiVerified,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 4A-Alt: Realistic 3D AI Animated Video Director Agent
  // 3-Tier Free AI 3D Animation Stack:
  //   Tier 1: Free Hugging Face Wan 2.2 / Wan 2.1 AI Video Generation (from FLUX.1-schnell 3D CGI keyframe)
  //   Tier 2: Free FLUX.1-schnell 3D CGI Keyframe rendered in real-time Three.js WebGL 3D depth-parallax + volumetric lighting
  //   Tier 3: Gemini-directed Real-Time Three.js PBR 3D Animated World (10 composite 3D scenes with studio IBL & ACES tone mapping)
  router.post('/agents/generate-animated-scene', async (req: Request, res: Response) => {
    try {
      const {
        sceneTitle = 'Animated 3D Scene',
        narration = '',
        exactVisualSubject = '',
        shotPrompt = '',
        colorGrade = 'cinematic-teal',
        aspectRatio = '16:9',
        skipRemoteVideo = false,
      }: {
        sceneTitle?: string;
        narration?: string;
        exactVisualSubject?: string;
        shotPrompt?: string;
        colorGrade?: string;
        aspectRatio?: string;
        skipRemoteVideo?: boolean;
      } = req.body ?? {};

      const safeHex = (val: unknown, fallback: string): string =>
        typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim()) ? val.trim() : fallback;

      // Optimal Wan 2.2 / FLUX dimensions matching aspect ratio (multiples of 16)
      const genDimsMap: Record<string, { w: number; h: number }> = {
        '16:9': { w: 832, h: 480 },
        '9:16': { w: 480, h: 832 },
        '1:1': { w: 640, h: 640 },
        '4:5': { w: 576, h: 720 },
      };
      const genDims = genDimsMap[aspectRatio] || genDimsMap['16:9'];
      const hfToken = process.env.HF_TOKEN?.trim();
      const hfAuthHeaders: Record<string, string> = hfToken
        ? { Authorization: `Bearer ${hfToken}` }
        : {};

      // Helper: Call a public Hugging Face Gradio v5 Space API with strict timeout & clean SSE parsing
      const callGradioSpace = async (
        host: string,
        endpoint: string,
        data: unknown[],
        timeoutMs: number
      ): Promise<unknown[] | null> => {
        try {
          const postRes = await fetch(`https://${host}/gradio_api/call/${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...hfAuthHeaders },
            body: JSON.stringify({ data }),
            signal: AbortSignal.timeout(Math.min(10000, timeoutMs)),
          });
          if (!postRes.ok) return null;
          const postJson = (await postRes.json()) as { event_id?: string };
          if (!postJson?.event_id) return null;

          const sseRes = await fetch(
            `https://${host}/gradio_api/call/${endpoint}/${encodeURIComponent(postJson.event_id)}`,
            {
              headers: { ...hfAuthHeaders },
              signal: AbortSignal.timeout(timeoutMs),
            }
          );
          if (!sseRes.ok) return null;
          const sseText = await sseRes.text();
          if (sseText.includes('event: error')) return null;

          const completeIdx = sseText.lastIndexOf('event: complete');
          if (completeIdx < 0) return null;
          const afterComplete = sseText.slice(completeIdx);
          const dataLine = afterComplete
            .split('\n')
            .find((line) => line.trim().startsWith('data:'));
          if (!dataLine) return null;
          const parsed = JSON.parse(dataLine.replace(/^data:\s*/, '').trim());
          return Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      };

      // Helper: Generate a photorealistic 3D CGI keyframe via free FLUX.1-schnell HF Spaces
      const generateFree3dCgiKeyframe = async (
        prompt: string
      ): Promise<{ url: string; buffer: Buffer; mimeType: string; provider: string } | null> => {
        const fluxSpaces = [
          'black-forest-labs-flux-1-schnell.hf.space',
          'evalstate-flux1-schnell.hf.space',
        ];
        for (const host of fluxSpaces) {
          const result = await callGradioSpace(
            host,
            'infer',
            [prompt, 0, true, genDims.w, genDims.h, 4],
            12000
          );
          const firstItem = result?.[0] as { url?: string; path?: string } | undefined;
          const rawUrl = firstItem?.url;
          if (typeof rawUrl === 'string' && rawUrl.startsWith('https://')) {
            try {
              const imgRes = await fetch(rawUrl, {
                headers: { ...hfAuthHeaders },
                signal: AbortSignal.timeout(8000),
              });
              if (imgRes.ok) {
                const buf = Buffer.from(await imgRes.arrayBuffer());
                if (buf.byteLength > 2048) {
                  return {
                    url: rawUrl,
                    buffer: buf,
                    mimeType: imgRes.headers.get('content-type') || 'image/webp',
                    provider: 'FLUX.1-schnell 3D CGI',
                  };
                }
              }
            } catch {
              // Try next provider
            }
          }
        }

        // Quick Pollinations FLUX check (fails fast in <1s if network rate limit active)
        try {
          const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 400))}?width=${genDims.w}&height=${genDims.h}&model=flux&nologo=true`;
          const pollRes = await fetch(pollUrl, {
            headers: { Accept: 'image/*' },
            signal: AbortSignal.timeout(7000),
          });
          const ct = (pollRes.headers.get('content-type') || '').toLowerCase();
          if (pollRes.ok && ct.startsWith('image/')) {
            const buf = Buffer.from(await pollRes.arrayBuffer());
            if (buf.byteLength > 2048) {
              return {
                url: pollUrl,
                buffer: buf,
                mimeType: ct.split(';')[0],
                provider: 'Pollinations FLUX 3D CGI',
              };
            }
          }
        } catch {
          // Proceed directly to Three.js PBR 3D World
        }

        return null;
      };

      // Helper: Animate the 3D CGI keyframe into a real AI 3D video clip using Free Wan 2.2 / Wan 2.1 HF Spaces
      const generateFreeWan3dVideo = async (
        keyframeBuf: Buffer,
        keyframeMime: string,
        motionPrompt: string
      ): Promise<{ videoUrl: string; wanModelLabel: string } | null> => {
        const ext = keyframeMime.includes('png')
          ? 'png'
          : keyframeMime.includes('jpeg') || keyframeMime.includes('jpg')
            ? 'jpg'
            : 'webp';

        const wanSpaces: Array<{
          host: string;
          label: string;
          buildArgs: (uploadedPath: string) => unknown[];
        }> = [
          {
            host: 'zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space',
            label: 'Wan 2.2 Fast AI Video',
            buildArgs: (uploadedPath) => [
              {
                path: uploadedPath,
                orig_name: `keyframe.${ext}`,
                meta: { _type: 'gradio.FileData' },
              },
              motionPrompt,
              4,
              'blurry, static, low quality, flat 2d cartoon, distorted anatomy, text, watermark, subtitle',
              3.0,
              1.0,
              1.0,
              42,
              true,
            ],
          },
          {
            host: 'multimodalart-wan2-1-fast.hf.space',
            label: 'Wan 2.1 Fast AI Video',
            buildArgs: (uploadedPath) => [
              {
                path: uploadedPath,
                orig_name: `keyframe.${ext}`,
                meta: { _type: 'gradio.FileData' },
              },
              motionPrompt,
              genDims.h,
              genDims.w,
              'blurry, static, low quality, flat 2d cartoon, distorted, text, watermark, subtitle',
              2.5,
              1.0,
              4,
              42,
              true,
            ],
          },
        ];

        for (const space of wanSpaces) {
          try {
            const fd = new FormData();
            fd.append(
              'files',
              new Blob([new Uint8Array(keyframeBuf)], { type: keyframeMime }),
              `keyframe.${ext}`
            );
            const upRes = await fetch(`https://${space.host}/gradio_api/upload`, {
              method: 'POST',
              headers: { ...hfAuthHeaders },
              body: fd,
              signal: AbortSignal.timeout(8000),
            });
            if (!upRes.ok) continue;
            const upPaths = (await upRes.json()) as string[];
            if (!Array.isArray(upPaths) || !upPaths[0]) continue;

            const result = await callGradioSpace(
              space.host,
              'generate_video',
              space.buildArgs(upPaths[0]),
              24000
            );
            if (!result) continue;

            // Gradio Video component output can be { video: { url } } or { url }
            const first = result[0] as
              | { url?: string; video?: { url?: string } }
              | string
              | undefined;
            const rawVidUrl =
              typeof first === 'string'
                ? first
                : first?.video?.url || first?.url || '';
            if (typeof rawVidUrl === 'string' && rawVidUrl.startsWith('https://')) {
              return {
                videoUrl: rawVidUrl,
                wanModelLabel: space.label,
              };
            }
          } catch {
            // Try next Wan space
          }
        }
        return null;
      };

      // Step 1: Gemini 3D Animation Director crafts exact Unreal Engine 5 / Pixar CGI prompt, Wan 2.2 motion prompt,
      // AND a full real-time Three.js PBR 3D World Specification tailored to the scene's exact subject!
      let modelUsed = PRIMARY_TEXT_MODEL;
      const response = await generateWithFreeTextModel((model, isFallback) => {
        modelUsed = model;
        return {
          model,
          contents: `Direct a realistic, theatrical 3D CGI animated film shot (Unreal Engine 5 / Pixar / Blender Cycles / Octane Render quality) depicting the EXACT content of this scene.

Scene Title: ${sceneTitle}
Exact Visual Subject: ${exactVisualSubject || sceneTitle}
Director Visual Note: ${shotPrompt || sceneTitle}
Exact Narration: "${narration || sceneTitle}"
Color Mood: ${colorGrade}
Aspect Ratio: ${aspectRatio}

Return strict JSON with:
1. cgiImagePrompt: A vivid 35-55 word English 3D CGI render prompt for FLUX.1-schnell describing the EXACT physical subject, environment, 3D PBR textures, volumetric god-rays, subsurface lighting, realistic shadows, and 35mm cinema depth of field. MUST look like a real high-budget 3D animated movie frame (Unreal Engine 5 / Pixar / Octane Render). Explicitly forbid text, words, or watermarks.
2. wanMotionPrompt: A concise 20-35 word English motion prompt for Wan 2.2 / Wan 2.1 AI Video describing realistic 3D camera movement (smooth dolly-in, crane-up, or slow orbit) and subtle physical world motion (flickering lanterns, shimmering water, drifting clouds, swaying trees, glowing particles, gentle character breath/motion).
3. three3dSpec: Choose the MOST ACCURATE 3D PBR world archetype and cinema lighting for real-time Three.js 3D rendering:
   - 'royal-palace': ancient/historical/mythology/temple/heritage/king/epic stories (sandstone & gold colonnade, domes, glowing brass oil lamps, reflective stone pool)
   - 'nature-water': rivers, backwaters, ocean, boats, islands, tropical nature, rain
   - 'futuristic-city': smart cities, architecture, skyline, transport, modern economy
   - 'space-cosmos': space, planets, astronomy, rockets, cosmos, physics
   - 'cyber-network': AI, software, neural networks, data, quantum tech, digital systems
   - 'green-energy': solar, wind turbines, climate, sustainability, agriculture
   - 'bio-science': medicine, DNA, biology, health, laboratory, chemistry
   - 'mountain-journey': mountains, expeditions, travel, adventure, landscapes, heritage trails
   - 'epic-battlefield-fire': dramatic conflict, fire, volcanic/intense mythic turning points, emotional drama
   - 'cinematic-studio': executive briefings, biography, leadership, finance, abstract storytelling
4. motionStyle, animatedAccents, palette (4 harmonious hex colors), and artDirectionNote (1 short sentence).`,
          config: {
            systemInstruction:
              'You are a Senior 3D CGI Film Director & Technical Art Lead for Unreal Engine 5 and Wan 2.2 AI Video. Translate any language narration (English, Malayalam, German, etc.) into razor-specific photorealistic 3D CGI prompts and Three.js PBR world parameters. Output strict JSON only.',
            ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                cgiImagePrompt: { type: Type.STRING },
                wanMotionPrompt: { type: Type.STRING },
                three3dSpec: {
                  type: Type.OBJECT,
                  properties: {
                    archetype: {
                      type: Type.STRING,
                      enum: [
                        'royal-palace',
                        'nature-water',
                        'futuristic-city',
                        'space-cosmos',
                        'cyber-network',
                        'green-energy',
                        'bio-science',
                        'mountain-journey',
                        'epic-battlefield-fire',
                        'cinematic-studio',
                      ],
                    },
                    lightingMood: {
                      type: Type.STRING,
                      enum: [
                        'golden-hour',
                        'twilight-glow',
                        'night-neon',
                        'sunlit-day',
                        'dramatic-ember',
                      ],
                    },
                    cameraRig: {
                      type: Type.STRING,
                      enum: ['dolly-in', 'orbit-hero', 'crane-reveal', 'flythrough', 'low-angle-pan'],
                    },
                    heroTitleHint: { type: Type.STRING },
                    keyLightHex: { type: Type.STRING },
                    rimLightHex: { type: Type.STRING },
                    fogHex: { type: Type.STRING },
                    groundHex: { type: Type.STRING },
                    accentHex: { type: Type.STRING },
                    waterReflective: { type: Type.BOOLEAN },
                    particleStyle: {
                      type: Type.STRING,
                      enum: ['embers', 'dust-motes', 'stars', 'rain-sparks', 'fireflies', 'data-nodes'],
                    },
                  },
                  required: [
                    'archetype',
                    'lightingMood',
                    'cameraRig',
                    'heroTitleHint',
                    'keyLightHex',
                    'rimLightHex',
                    'fogHex',
                    'groundHex',
                    'accentHex',
                    'waterReflective',
                    'particleStyle',
                  ],
                },
                motionStyle: {
                  type: Type.STRING,
                  enum: ['parallax-glide', 'hero-float', 'zoom-reveal', 'wave-drift', 'orbital-spin'],
                },
                animatedAccents: {
                  type: Type.STRING,
                  enum: [
                    'sunbeams',
                    'floating-sparks',
                    'water-ripples',
                    'starfield',
                    'wind-flow',
                    'pulse-rings',
                    'leaf-drift',
                  ],
                },
                palette: {
                  type: Type.OBJECT,
                  properties: {
                    bgTop: { type: Type.STRING },
                    bgBottom: { type: Type.STRING },
                    accent: { type: Type.STRING },
                    highlight: { type: Type.STRING },
                  },
                  required: ['bgTop', 'bgBottom', 'accent', 'highlight'],
                },
                artDirectionNote: { type: Type.STRING },
              },
              required: [
                'cgiImagePrompt',
                'wanMotionPrompt',
                'three3dSpec',
                'motionStyle',
                'animatedAccents',
                'palette',
                'artDirectionNote',
              ],
            },
          },
        };
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        cgiImagePrompt?: string;
        wanMotionPrompt?: string;
        three3dSpec?: {
          archetype?: string;
          lightingMood?: string;
          cameraRig?: string;
          heroTitleHint?: string;
          keyLightHex?: string;
          rimLightHex?: string;
          fogHex?: string;
          groundHex?: string;
          accentHex?: string;
          waterReflective?: boolean;
          particleStyle?: string;
        };
        motionStyle?: string;
        animatedAccents?: string;
        palette?: { bgTop?: string; bgBottom?: string; accent?: string; highlight?: string };
        artDirectionNote?: string;
      };

      const palette = {
        bgTop: safeHex(parsed.palette?.bgTop, '#0f172a'),
        bgBottom: safeHex(parsed.palette?.bgBottom, '#1e3a5f'),
        accent: safeHex(parsed.palette?.accent, '#38bdf8'),
        highlight: safeHex(parsed.palette?.highlight, '#fbbf24'),
      };

      const three3dSpec = {
        archetype: parsed.three3dSpec?.archetype || 'cinematic-studio',
        lightingMood: parsed.three3dSpec?.lightingMood || 'golden-hour',
        cameraRig: parsed.three3dSpec?.cameraRig || 'dolly-in',
        heroTitleHint: (parsed.three3dSpec?.heroTitleHint || exactVisualSubject || sceneTitle).slice(
          0,
          120
        ),
        keyLightHex: safeHex(parsed.three3dSpec?.keyLightHex, '#ffd6a5'),
        rimLightHex: safeHex(parsed.three3dSpec?.rimLightHex, palette.accent),
        fogHex: safeHex(parsed.three3dSpec?.fogHex, palette.bgTop),
        groundHex: safeHex(parsed.three3dSpec?.groundHex, '#1f2937'),
        accentHex: safeHex(parsed.three3dSpec?.accentHex, palette.highlight),
        waterReflective: Boolean(parsed.three3dSpec?.waterReflective),
        particleStyle: parsed.three3dSpec?.particleStyle || 'dust-motes',
      };

      const cgiImagePrompt = (
        parsed.cgiImagePrompt ||
        `Photorealistic 3D animated cinema film still, Unreal Engine 5 and Pixar Octane Render, ${exactVisualSubject || sceneTitle}, volumetric god rays, physically based PBR materials, cinematic 35mm depth of field, rich realistic shadows, no text, no watermark`
      ).slice(0, 520);

      const wanMotionPrompt = (
        parsed.wanMotionPrompt ||
        `Smooth cinematic 3D camera dolly forward, gentle atmospheric lighting shift, realistic volumetric motion and reflections, Unreal Engine 5 3D animated film`
      ).slice(0, 320);

      // Step 2: Generate free 3D CGI keyframe (FLUX.1-schnell) & animate via free Wan 2.2 / Wan 2.1 AI Video
      let cgiKeyframeUrl: string | undefined;
      let wanVideoUrl: string | undefined;
      let renderMode: 'wan-video' | 'cgi-3d-depth' | 'threejs-3d-pbr' = 'threejs-3d-pbr';
      let engineLabel = 'Three.js Real-Time 3D PBR Cinema';

      const keyframe = await generateFree3dCgiKeyframe(cgiImagePrompt);
      if (keyframe) {
        cgiKeyframeUrl = `/api/media/proxy?url=${encodeURIComponent(keyframe.url)}`;
        renderMode = 'cgi-3d-depth';
        engineLabel = `${keyframe.provider} + WebGL 3D Depth`;

        if (!skipRemoteVideo) {
          const wanResult = await generateFreeWan3dVideo(
            keyframe.buffer,
            keyframe.mimeType,
            wanMotionPrompt
          );
          if (wanResult?.videoUrl) {
            wanVideoUrl = `/api/media/proxy?url=${encodeURIComponent(wanResult.videoUrl)}`;
            renderMode = 'wan-video';
            engineLabel = `${wanResult.wanModelLabel} (3D CGI)`;
          }
        }
      }

      res.json({
        animatedMedia: {
          renderMode,
          wanVideoUrl,
          cgiKeyframeUrl,
          three3dSpec,
          wanMotionPrompt,
          cgiImagePrompt,
          motionStyle: parsed.motionStyle || 'parallax-glide',
          animatedAccents: parsed.animatedAccents || 'floating-sparks',
          palette,
          artDirectionNote: (
            parsed.artDirectionNote ||
            `Realistic 3D animated scene depicting ${exactVisualSubject || sceneTitle}.`
          ).slice(0, 180),
          modelUsed:
            renderMode === 'wan-video'
              ? `${engineLabel} + ${modelUsed}`
              : renderMode === 'cgi-3d-depth'
                ? `${engineLabel} + ${modelUsed}`
                : `Three.js 3D PBR + ${modelUsed}`,
          engineLabel,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // Shared Helpers: NVIDIA Nemotron 3 Director Agent + HF Identity Consistency
  // =========================================================================
  const parseSafeJsonObject = (raw: string): Record<string, unknown> | null => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Attempt to extract fenced or outer JSON object
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(trimmed.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  /**
   * Calls NVIDIA Nemotron 3 (via official NVIDIA NIM or OpenRouter :free) as the Lead Agentic
   * Character Continuity & Video Director Agent, returning strict JSON + exact active model label.
   * When optional NVIDIA_API_KEY / OPENROUTER_API_KEY are unset or busy, transparently falls back
   * to free-tier Gemini 4 Hydrogen / Gemini 3.5 Flash Lite so the feature always works out of the box.
   */
  const callNemotron3JsonDirector = async (params: {
    systemInstruction: string;
    userPrompt: string;
    geminiFallbackSchema: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'] extends {
      responseSchema?: infer S;
    }
      ? S
      : unknown;
  }): Promise<{ data: Record<string, unknown>; modelLabel: string }> => {
    const { systemInstruction, userPrompt, geminiFallbackSchema } = params;

    const nvidiaKey = process.env.NVIDIA_API_KEY?.trim();
    if (nvidiaKey) {
      const nimModels = [
        { id: 'nvidia/nemotron-3-super-120b-a12b', label: 'NVIDIA Nemotron 3 Super' },
        { id: 'nvidia/llama-3.3-nemotron-super-49b-v1.5', label: 'NVIDIA Nemotron Super 49B' },
        { id: 'nvidia/nemotron-3-nano-30b-a3b', label: 'NVIDIA Nemotron 3 Nano' },
      ];
      for (const m of nimModels) {
        try {
          const resp = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${nvidiaKey}`,
            },
            body: JSON.stringify({
              model: m.id,
              messages: [
                { role: 'system', content: `${systemInstruction} Respond with valid JSON only.` },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.35,
              max_tokens: 1400,
              response_format: { type: 'json_object' },
            }),
            signal: AbortSignal.timeout(18000),
          });
          if (!resp.ok) continue;
          const json = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = json.choices?.[0]?.message?.content || '';
          const parsed = parseSafeJsonObject(content);
          if (parsed) {
            return { data: parsed, modelLabel: m.label };
          }
        } catch {
          // Try next NVIDIA Nemotron 3 model
        }
      }
    }

    const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
    if (openRouterKey) {
      const orModels = [
        { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'NVIDIA Nemotron 3 Ultra (Free)' },
        { id: 'nvidia/nemotron-3.5-super-vl:free', label: 'NVIDIA Nemotron 3.5 Super (Free)' },
        {
          id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
          label: 'NVIDIA Nemotron 3 Nano Omni (Free)',
        },
      ];
      for (const m of orModels) {
        try {
          const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${openRouterKey}`,
              'HTTP-Referer': process.env.APP_URL || 'https://framecast.studio',
              'X-Title': 'FrameCast Studio',
            },
            body: JSON.stringify({
              model: m.id,
              messages: [
                { role: 'system', content: `${systemInstruction} Respond with strict JSON only.` },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.35,
              max_tokens: 1400,
            }),
            signal: AbortSignal.timeout(18000),
          });
          if (!resp.ok) continue;
          const json = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = json.choices?.[0]?.message?.content || '';
          const parsed = parseSafeJsonObject(content);
          if (parsed) {
            return { data: parsed, modelLabel: m.label };
          }
        } catch {
          // Try next free OpenRouter Nemotron 3 model
        }
      }
    }

    // Automatic out-of-the-box fallback to free Gemini 4 Hydrogen / Gemini 3.5 Flash Lite
    let usedGemini = PRIMARY_TEXT_MODEL;
    const response = await generateWithFreeTextModel((model, isFallback) => {
      usedGemini = model;
      return {
        model,
        contents: userPrompt,
        config: {
          systemInstruction,
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: geminiFallbackSchema,
        },
      };
    });
    const parsed = parseSafeJsonObject(response.text ?? '{}');
    if (!parsed) {
      throw new Error('Character director returned invalid JSON.');
    }
    return {
      data: parsed,
      modelLabel: `${usedGemini} (Nemotron 3 fallback)`,
    };
  };

  const getHfAuthHeaders = (): Record<string, string> => {
    const hfToken = process.env.HF_TOKEN?.trim();
    return hfToken ? { Authorization: `Bearer ${hfToken}` } : {};
  };

  const callPublicGradioSpaceWithStatus = async (
    host: string,
    endpoint: string,
    data: unknown[],
    timeoutMs: number
  ): Promise<{ data: unknown[] | null; errorHint?: string; elapsedMs: number }> => {
    const t0 = Date.now();
    try {
      const headers = getHfAuthHeaders();
      const postRes = await fetch(`https://${host}/gradio_api/call/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ data }),
        signal: AbortSignal.timeout(Math.min(10000, timeoutMs)),
      });
      if (!postRes.ok) {
        return {
          data: null,
          errorHint: `HTTP ${postRes.status} from ${host}`,
          elapsedMs: Date.now() - t0,
        };
      }
      const postJson = (await postRes.json()) as { event_id?: string };
      if (!postJson?.event_id) {
        return {
          data: null,
          errorHint: `Missing event_id from ${host}`,
          elapsedMs: Date.now() - t0,
        };
      }

      const sseRes = await fetch(
        `https://${host}/gradio_api/call/${endpoint}/${encodeURIComponent(postJson.event_id)}`,
        {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!sseRes.ok) {
        return {
          data: null,
          errorHint: `SSE HTTP ${sseRes.status} from ${host}`,
          elapsedMs: Date.now() - t0,
        };
      }
      const sseText = await sseRes.text();
      if (sseText.includes('event: error')) {
        const errIdx = sseText.indexOf('event: error');
        const errLine = sseText
          .slice(errIdx)
          .split('\n')
          .find((line) => line.trim().startsWith('data:'));
        const rawErr = errLine ? errLine.replace(/^data:\s*/, '').trim() : 'null';
        const elapsedMs = Date.now() - t0;
        const hint =
          rawErr === 'null' && elapsedMs < 4000
            ? 'Free ZeroGPU queue quota reached'
            : rawErr.slice(0, 140);
        return { data: null, errorHint: hint, elapsedMs };
      }

      const completeIdx = sseText.lastIndexOf('event: complete');
      if (completeIdx < 0) {
        return {
          data: null,
          errorHint: `Incomplete SSE response from ${host}`,
          elapsedMs: Date.now() - t0,
        };
      }
      const dataLine = sseText
        .slice(completeIdx)
        .split('\n')
        .find((line) => line.trim().startsWith('data:'));
      if (!dataLine) {
        return {
          data: null,
          errorHint: `Empty completion payload from ${host}`,
          elapsedMs: Date.now() - t0,
        };
      }
      const parsed = JSON.parse(dataLine.replace(/^data:\s*/, '').trim());
      return {
        data: Array.isArray(parsed) ? parsed : null,
        elapsedMs: Date.now() - t0,
      };
    } catch (err) {
      return {
        data: null,
        errorHint: err instanceof Error ? err.message.slice(0, 120) : 'timeout',
        elapsedMs: Date.now() - t0,
      };
    }
  };

  const callPublicGradioSpace = async (
    host: string,
    endpoint: string,
    data: unknown[],
    timeoutMs: number
  ): Promise<unknown[] | null> => {
    const res = await callPublicGradioSpaceWithStatus(host, endpoint, data, timeoutMs);
    return res.data;
  };

  const uploadFileToGradioSpace = async (
    host: string,
    fileBuffer: Buffer,
    mimeType: string,
    baseName: string
  ): Promise<string | null> => {
    try {
      const ext = mimeType.includes('png')
        ? 'png'
        : mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
      const fd = new FormData();
      fd.append(
        'files',
        new Blob([new Uint8Array(fileBuffer)], { type: mimeType }),
        `${baseName}.${ext}`
      );
      const upRes = await fetch(`https://${host}/gradio_api/upload`, {
        method: 'POST',
        headers: getHfAuthHeaders(),
        body: fd,
        signal: AbortSignal.timeout(10000),
      });
      if (!upRes.ok) return null;
      const upPaths = (await upRes.json()) as string[];
      return Array.isArray(upPaths) && upPaths[0] ? upPaths[0] : null;
    } catch {
      return null;
    }
  };

  const buildGradioFileData = (
    host: string,
    uploadedPath: string,
    mimeType: string,
    byteLength: number,
    baseName: string
  ) => {
    const ext = mimeType.includes('png')
      ? 'png'
      : mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
    return {
      path: uploadedPath,
      url: `https://${host}/gradio_api/file=${uploadedPath}`,
      orig_name: `${baseName}.${ext}`,
      size: byteLength,
      mime_type: mimeType,
      is_stream: false,
      meta: { _type: 'gradio.FileData' },
    };
  };

  const generateFreeCharacterAiVideo = async (opts: {
    startBuffer: Buffer;
    startMime: string;
    endBuffer?: Buffer | null;
    endMime?: string;
    motionPrompt: string;
    genDims: { w: number; h: number };
    lockedSeed: number;
    preferFlf: boolean;
  }): Promise<{
    videoUrl?: string;
    renderMode?: 'wan22-i2v-video' | 'wan21-i2v-video' | 'ltx-i2v-video' | 'wan-flf-video';
    spaceLabel?: string;
    errorNote?: string;
  }> => {
    const negPrompt =
      'blurry, static, frozen frame, distorted face, changing identity, deformed hands, extra fingers, cartoon, anime, text, watermark, low quality';
    const hasEnd =
      opts.preferFlf &&
      Boolean(opts.endBuffer) &&
      Boolean(opts.endMime) &&
      opts.endBuffer!.byteLength > 256;

    type VideoSpaceAttempt = {
      host: string;
      endpoint: string;
      label: string;
      renderMode: 'wan22-i2v-video' | 'wan21-i2v-video' | 'ltx-i2v-video' | 'wan-flf-video';
      needsEnd: boolean;
      buildArgs: (startFd: ReturnType<typeof buildGradioFileData>, endFd?: ReturnType<typeof buildGradioFileData>) => unknown[];
    };

    const attempts: VideoSpaceAttempt[] = [];
    if (hasEnd) {
      attempts.push({
        host: 'multimodalart-wan-2-2-first-last-frame.hf.space',
        endpoint: 'generate_video',
        label: 'Wan 2.2 First-Last Frame',
        renderMode: 'wan-flf-video',
        needsEnd: true,
        buildArgs: (s, e) => [
          s,
          e || s,
          opts.motionPrompt,
          negPrompt,
          2.5,
          6,
          1,
          1,
          opts.lockedSeed,
          false,
        ],
      });
    }

    attempts.push(
      {
        host: 'zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space',
        endpoint: 'generate_video',
        label: 'Wan 2.2 Fast',
        renderMode: 'wan22-i2v-video',
        needsEnd: false,
        buildArgs: (s) => [s, opts.motionPrompt, 4, negPrompt, 3.0, 1, 1, opts.lockedSeed, false],
      },
      {
        host: 'upsampler-wan-2-2-14b-image-to-video.hf.space',
        endpoint: 'generate_video',
        label: 'Wan 2.2 14B I2V',
        renderMode: 'wan22-i2v-video',
        needsEnd: false,
        buildArgs: (s) => [s, opts.motionPrompt, 4, negPrompt, 3.0, 1, 1, opts.lockedSeed, false, null],
      },
      {
        host: 'saravutw-wan2-2-i2v-lightning-4-8step-custom.hf.space',
        endpoint: 'generate_video',
        label: 'Wan 2.2 Lightning 4-Step',
        renderMode: 'wan22-i2v-video',
        needsEnd: false,
        buildArgs: (s) => [
          s,
          s,
          opts.motionPrompt,
          4,
          negPrompt,
          3.0,
          1,
          1,
          opts.lockedSeed,
          false,
          5,
          'UniPCMultistep',
          3,
          16,
          false,
          true,
        ],
      },
      {
        host: 'multimodalart-wan2-1-fast.hf.space',
        endpoint: 'generate_video',
        label: 'Wan 2.1 Fast',
        renderMode: 'wan21-i2v-video',
        needsEnd: false,
        buildArgs: (s) => [
          s,
          opts.motionPrompt,
          opts.genDims.h,
          opts.genDims.w,
          negPrompt,
          2.0,
          1,
          4,
          opts.lockedSeed,
          false,
        ],
      },
      {
        host: 'lightricks-ltx-video-distilled.hf.space',
        endpoint: 'image_to_video',
        label: 'LTX-Video Distilled',
        renderMode: 'ltx-i2v-video',
        needsEnd: false,
        buildArgs: (s) => [
          opts.motionPrompt,
          negPrompt,
          s,
          null,
          Math.min(704, opts.genDims.h),
          Math.min(704, opts.genDims.w),
          'image-to-video',
          2,
          9,
          opts.lockedSeed,
          false,
          1,
          true,
        ],
      }
    );

    const hasHfToken = Boolean(process.env.HF_TOKEN?.trim());
    let fastQuotaFailures = 0;
    let lastErrorNote = '';

    for (const space of attempts) {
      const uploadedStart = await uploadFileToGradioSpace(
        space.host,
        opts.startBuffer,
        opts.startMime,
        'char_start'
      );
      if (!uploadedStart) {
        lastErrorNote = `${space.label} upload unavailable`;
        continue;
      }
      const startFd = buildGradioFileData(
        space.host,
        uploadedStart,
        opts.startMime,
        opts.startBuffer.byteLength,
        'char_start'
      );

      let endFd: ReturnType<typeof buildGradioFileData> | undefined;
      if (space.needsEnd && opts.endBuffer && opts.endMime) {
        const uploadedEnd = await uploadFileToGradioSpace(
          space.host,
          opts.endBuffer,
          opts.endMime,
          'char_end'
        );
        if (uploadedEnd) {
          endFd = buildGradioFileData(
            space.host,
            uploadedEnd,
            opts.endMime,
            opts.endBuffer.byteLength,
            'char_end'
          );
        }
      }

      const callRes = await callPublicGradioSpaceWithStatus(
        space.host,
        space.endpoint,
        space.buildArgs(startFd, endFd),
        38000
      );

      if (callRes.data) {
        const first = callRes.data[0] as
          | { url?: string; video?: { url?: string } }
          | string
          | undefined;
        const rawVidUrl =
          typeof first === 'string' ? first : first?.video?.url || first?.url || '';
        if (typeof rawVidUrl === 'string' && rawVidUrl.startsWith('https://')) {
          try {
            const vp = new URL(rawVidUrl);
            if (vp.protocol === 'https:' && isAllowedProxyMediaHost(vp.hostname)) {
              return {
                videoUrl: `/api/media/proxy?url=${encodeURIComponent(rawVidUrl)}`,
                renderMode: space.renderMode,
                spaceLabel: space.label,
              };
            }
          } catch {
            // Continue to next Space
          }
        }
      } else {
        lastErrorNote = callRes.errorHint || `${space.label} unavailable`;
        if (
          callRes.elapsedMs < 4000 &&
          (lastErrorNote.toLowerCase().includes('quota') || !hasHfToken)
        ) {
          fastQuotaFailures += 1;
          // Fail fast if public anonymous ZeroGPU rejects consecutive calls so user gets instant animated video
          if (!hasHfToken && fastQuotaFailures >= 2) {
            return {
              errorNote:
                'Free public ZeroGPU queue is currently throttled for anonymous requests. Add optional server env HF_TOKEN for cloud Wan 2.2 / LTX AI video.',
            };
          }
        }
      }
    }

    return { errorNote: lastErrorNote || 'Free cloud video queue busy' };
  };

  const generateSeededFluxImage = async (
    prompt: string,
    width: number,
    height: number,
    seed: number,
    retryOnRateLimit = false
  ): Promise<{ url: string; buffer: Buffer; mimeType: string; provider: string } | null> => {
    const fluxSpaces = [
      'black-forest-labs-flux-1-schnell.hf.space',
      'evalstate-flux1-schnell.hf.space',
    ];
    for (const host of fluxSpaces) {
      const result = await callPublicGradioSpace(
        host,
        'infer',
        [prompt, seed, false, width, height, 4],
        13000
      );
      const firstItem = result?.[0] as { url?: string } | undefined;
      const rawUrl = firstItem?.url;
      if (typeof rawUrl === 'string' && rawUrl.startsWith('https://')) {
        try {
          const parsedUrl = new URL(rawUrl);
          if (!isAllowedProxyMediaHost(parsedUrl.hostname)) continue;
          const imgRes = await fetch(rawUrl, {
            headers: getHfAuthHeaders(),
            signal: AbortSignal.timeout(9000),
          });
          if (imgRes.ok) {
            const finalParsed = new URL(imgRes.url || rawUrl);
            if (finalParsed.protocol !== 'https:' || !isAllowedProxyMediaHost(finalParsed.hostname)) {
              continue;
            }
            const buf = Buffer.from(await imgRes.arrayBuffer());
            if (buf.byteLength > 2048) {
              return {
                url: rawUrl,
                buffer: buf,
                mimeType: (imgRes.headers.get('content-type') || 'image/webp').split(';')[0],
                provider: 'FLUX.1-schnell (Seed-Locked)',
              };
            }
          }
        } catch {
          // Try next FLUX Space
        }
      }
    }

    const attempts = retryOnRateLimit ? 3 : 1;
    const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 420))}?width=${width}&height=${height}&seed=${seed}&model=flux&nologo=true`;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const pollRes = await fetch(pollUrl, {
          headers: { Accept: 'image/*' },
          signal: AbortSignal.timeout(12000),
        });
        const ct = (pollRes.headers.get('content-type') || '').toLowerCase();
        if (pollRes.ok && ct.startsWith('image/')) {
          const buf = Buffer.from(await pollRes.arrayBuffer());
          if (buf.byteLength > 2048) {
            return {
              url: pollUrl,
              buffer: buf,
              mimeType: ct.split(';')[0],
              provider: 'Pollinations FLUX (Seed-Locked)',
            };
          }
        }
        if ((pollRes.status === 402 || pollRes.status === 429) && attempt + 1 < attempts) {
          await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 3500 : 5500));
          continue;
        }
      } catch {
        if (attempt + 1 < attempts) {
          await new Promise((resolve) => setTimeout(resolve, 2500));
          continue;
        }
      }
    }
    return null;
  };

  const fetchValidatedImageBuffer = async (
    rawClientUrl: string
  ): Promise<{ buffer: Buffer; mimeType: string; canonicalProxyUrl: string } | null> => {
    const trimmed = String(rawClientUrl || '').trim();
    if (!trimmed) return null;

    // Option A: Validated user-uploaded data URL (strict image MIME allowlist, <= 4MB)
    if (trimmed.startsWith('data:')) {
      const parsed = parseDataUrl(trimmed);
      if (!parsed) return null;
      const mime = parsed.mimeType.toLowerCase();
      if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') {
        return null;
      }
      const buffer = Buffer.from(parsed.base64, 'base64');
      if (buffer.byteLength < 256 || buffer.byteLength > 4 * 1024 * 1024) {
        return null;
      }
      return { buffer, mimeType: mime, canonicalProxyUrl: trimmed };
    }

    // Option B: Proxy URL or direct allowlisted HTTPS URL
    let targetHttpsUrl = trimmed;
    if (trimmed.startsWith('/api/media/proxy?')) {
      try {
        const localParsed = new URL(trimmed, 'https://framecast.local');
        const inner = localParsed.searchParams.get('url') || '';
        targetHttpsUrl = inner;
      } catch {
        return null;
      }
    }

    try {
      const parsed = new URL(targetHttpsUrl);
      if (parsed.protocol !== 'https:' || !isAllowedProxyMediaHost(parsed.hostname)) {
        return null;
      }
      const isHfHost =
        /^[a-z0-9][a-z0-9-]*\.hf\.space$/.test(parsed.hostname.toLowerCase()) ||
        parsed.hostname.toLowerCase() === 'cdn-uploads.huggingface.co';
      const resp = await fetch(parsed.toString(), {
        headers: {
          Accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8',
          ...(isHfHost ? getHfAuthHeaders() : {}),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) return null;
      const finalUrl = new URL(resp.url || parsed.toString());
      if (finalUrl.protocol !== 'https:' || !isAllowedProxyMediaHost(finalUrl.hostname)) {
        return null;
      }
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (!ct.startsWith('image/')) return null;
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.byteLength < 512 || buf.byteLength > 10 * 1024 * 1024) return null;
      return {
        buffer: buf,
        mimeType: ct.split(';')[0],
        canonicalProxyUrl: `/api/media/proxy?url=${encodeURIComponent(parsed.toString())}`,
      };
    } catch {
      return null;
    }
  };

  type ServerCharacter3DAppearance = {
    skinToneHex: string;
    hairColorHex: string;
    hairStyleType: 'short-cropped' | 'wavy-medium' | 'long' | 'bun-updo' | 'bald';
    hasBeard: boolean;
    beardColorHex?: string;
    hasGlasses: boolean;
    outfitColorHex: string;
    secondaryOutfitHex: string;
    outfitStyle: 'suit' | 'casual' | 'traditional' | 'sporty' | 'jacket';
    bodyBuild: 'slim' | 'average' | 'broad';
    faceCrop: { cx: number; cy: number; size: number };
  };

  const DEFAULT_CHAR_3D_APPEARANCE: ServerCharacter3DAppearance = {
    skinToneHex: '#b9835b',
    hairColorHex: '#1f1916',
    hairStyleType: 'short-cropped',
    hasBeard: false,
    hasGlasses: false,
    outfitColorHex: '#1e3a5f',
    secondaryOutfitHex: '#1f2937',
    outfitStyle: 'jacket',
    bodyBuild: 'average',
    faceCrop: { cx: 0.5, cy: 0.38, size: 0.58 },
  };

  const sanitizeHexColor = (val: unknown, fallback: string): string => {
    const s = String(val || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
  };

  const clampNum = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  const sanitizeCharacter3DAppearance = (
    raw: Record<string, unknown> | null | undefined
  ): ServerCharacter3DAppearance => {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_CHAR_3D_APPEARANCE };
    const hairStyles = new Set(['short-cropped', 'wavy-medium', 'long', 'bun-updo', 'bald']);
    const outfitStyles = new Set(['suit', 'casual', 'traditional', 'sporty', 'jacket']);
    const builds = new Set(['slim', 'average', 'broad']);
    const cropRaw = (raw.faceCrop || {}) as Record<string, unknown>;
    return {
      skinToneHex: sanitizeHexColor(raw.skinToneHex, DEFAULT_CHAR_3D_APPEARANCE.skinToneHex),
      hairColorHex: sanitizeHexColor(raw.hairColorHex, DEFAULT_CHAR_3D_APPEARANCE.hairColorHex),
      hairStyleType: (hairStyles.has(String(raw.hairStyleType || ''))
        ? String(raw.hairStyleType)
        : 'short-cropped') as ServerCharacter3DAppearance['hairStyleType'],
      hasBeard: Boolean(raw.hasBeard),
      beardColorHex: sanitizeHexColor(raw.beardColorHex, sanitizeHexColor(raw.hairColorHex, '#1f1916')),
      hasGlasses: Boolean(raw.hasGlasses),
      outfitColorHex: sanitizeHexColor(raw.outfitColorHex, DEFAULT_CHAR_3D_APPEARANCE.outfitColorHex),
      secondaryOutfitHex: sanitizeHexColor(raw.secondaryOutfitHex, DEFAULT_CHAR_3D_APPEARANCE.secondaryOutfitHex),
      outfitStyle: (outfitStyles.has(String(raw.outfitStyle || ''))
        ? String(raw.outfitStyle)
        : 'jacket') as ServerCharacter3DAppearance['outfitStyle'],
      bodyBuild: (builds.has(String(raw.bodyBuild || ''))
        ? String(raw.bodyBuild)
        : 'average') as ServerCharacter3DAppearance['bodyBuild'],
      faceCrop: {
        cx: clampNum(cropRaw.cx, 0.15, 0.85, 0.5),
        cy: clampNum(cropRaw.cy, 0.15, 0.78, 0.42),
        size: clampNum(cropRaw.size, 0.25, 0.96, 0.62),
      },
    };
  };

  const analyzeCharacterPortraitWithVision = async (
    buffer: Buffer,
    mimeType: string
  ): Promise<ServerCharacter3DAppearance> => {
    try {
      const response = await generateWithFreeTextModel(
        (model) => ({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: mimeType.includes('png')
                      ? 'image/png'
                      : mimeType.includes('webp')
                        ? 'image/webp'
                        : 'image/jpeg',
                    data: buffer.toString('base64'),
                  },
                },
                {
                  text: `Analyze this portrait photo for a 3D animated character rig. Return strict JSON:
- skinToneHex: exact #RRGGBB warm/cool mid-tone skin color visible on cheeks/forehead
- hairColorHex: exact #RRGGBB hair color
- hairStyleType: one of "short-cropped" | "wavy-medium" | "long" | "bun-updo" | "bald"
- hasBeard: boolean (true if noticeable beard or thick mustache)
- beardColorHex: #RRGGBB color
- hasGlasses: boolean
- outfitColorHex: #RRGGBB primary shirt/jacket color visible (or a flattering dark-blue/neutral #1e3a5f if no clothing visible)
- secondaryOutfitHex: #RRGGBB matching trousers/bottom color (#1e293b if unknown)
- outfitStyle: one of "suit" | "casual" | "traditional" | "sporty" | "jacket"
- bodyBuild: one of "slim" | "average" | "broad"
- faceCrop: { cx: number (0..1 horizontal center of face between ears), cy: number (0..1 vertical center between forehead and chin), size: number (0.25..0.95 square width fraction covering forehead to chin & cheek to cheek tightly) }`,
                },
              ],
            },
          ],
          config: {
            systemInstruction:
              'You are a 3D character artist scanning a real person portrait to build an accurate articulated 3D character rig. Estimate exact natural colors (hex) and normalized face bounding box coordinates so the person\'s real face maps dead-center onto the 3D head mesh.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                skinToneHex: { type: Type.STRING },
                hairColorHex: { type: Type.STRING },
                hairStyleType: {
                  type: Type.STRING,
                  enum: ['short-cropped', 'wavy-medium', 'long', 'bun-updo', 'bald'],
                },
                hasBeard: { type: Type.BOOLEAN },
                beardColorHex: { type: Type.STRING },
                hasGlasses: { type: Type.BOOLEAN },
                outfitColorHex: { type: Type.STRING },
                secondaryOutfitHex: { type: Type.STRING },
                outfitStyle: {
                  type: Type.STRING,
                  enum: ['suit', 'casual', 'traditional', 'sporty', 'jacket'],
                },
                bodyBuild: {
                  type: Type.STRING,
                  enum: ['slim', 'average', 'broad'],
                },
                faceCrop: {
                  type: Type.OBJECT,
                  properties: {
                    cx: { type: Type.NUMBER },
                    cy: { type: Type.NUMBER },
                    size: { type: Type.NUMBER },
                  },
                  required: ['cx', 'cy', 'size'],
                },
              },
              required: [
                'skinToneHex',
                'hairColorHex',
                'hairStyleType',
                'hasBeard',
                'hasGlasses',
                'outfitColorHex',
                'secondaryOutfitHex',
                'outfitStyle',
                'bodyBuild',
                'faceCrop',
              ],
            },
          },
        }),
        { preferFastFirst: true, primaryTimeoutMs: 12000, fallbackTimeoutMs: 9000 }
      );
      const parsed = JSON.parse(response.text || '{}') as Record<string, unknown>;
      return sanitizeCharacter3DAppearance(parsed);
    } catch {
      return { ...DEFAULT_CHAR_3D_APPEARANCE };
    }
  };

  // Stage 4A-Character Step 1: Design Locked Character Bible + Vision-Analyzed 3D Character Rigs
  router.post('/agents/design-character-bible', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle = 'Untitled Film',
        storySummary = '',
        characterNameHint = '',
        characterDescriptionHint = '',
        referenceImageDataUrl = '',
        attachedCharacters = [],
        directAnimateMode = true,
        aspectRatio = '9:16',
        language = 'en',
        seedHint,
      }: {
        projectTitle?: string;
        storySummary?: string;
        characterNameHint?: string;
        characterDescriptionHint?: string;
        referenceImageDataUrl?: string;
        attachedCharacters?: {
          id?: string;
          name?: string;
          role?: string;
          imageDataUrl?: string;
        }[];
        directAnimateMode?: boolean;
        aspectRatio?: string;
        language?: string;
        seedHint?: number;
      } = req.body ?? {};

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const safeSeed =
        typeof seedHint === 'number' && Number.isFinite(seedHint) && seedHint > 0
          ? Math.floor(seedHint % 999999)
          : Math.floor(100000 + crypto.randomInt(899999));

      // Validate up to 4 attached character portraits (strict JPEG/PNG/WebP, <= 4 MB each)
      const validatedAttached: {
        id: string;
        name: string;
        role: string;
        portraitUrl: string;
        appearance3d?: ServerCharacter3DAppearance;
      }[] = [];
      if (Array.isArray(attachedCharacters)) {
        for (const item of attachedCharacters.slice(0, 4)) {
          if (!item?.imageDataUrl || typeof item.imageDataUrl !== 'string') continue;
          const checked = await fetchValidatedImageBuffer(item.imageDataUrl);
          if (!checked) {
            res.status(400).json({
              error: 'Every attached character image must be a valid JPEG, PNG, or WebP under 4 MB.',
            });
            return;
          }
          const appearance3d = await analyzeCharacterPortraitWithVision(
            checked.buffer,
            checked.mimeType
          );
          validatedAttached.push({
            id: String(item.id || `char-${validatedAttached.length + 1}`).slice(0, 40),
            name: String(item.name || `Character ${validatedAttached.length + 1}`).slice(0, 64),
            role: String(item.role || (validatedAttached.length === 0 ? 'Lead' : 'Supporting Cast')).slice(0, 64),
            portraitUrl: checked.canonicalProxyUrl,
            appearance3d,
          });
        }
      }

      // Legacy single-portrait compatibility
      if (
        validatedAttached.length === 0 &&
        referenceImageDataUrl &&
        typeof referenceImageDataUrl === 'string'
      ) {
        const checked = await fetchValidatedImageBuffer(referenceImageDataUrl);
        if (!checked) {
          res.status(400).json({
            error: 'Reference portrait must be a valid JPEG, PNG, or WebP image under 4 MB.',
          });
          return;
        }
        const appearance3d = await analyzeCharacterPortraitWithVision(
          checked.buffer,
          checked.mimeType
        );
        validatedAttached.push({
          id: 'char-1',
          name: String(characterNameHint || 'Lead Character').slice(0, 64),
          role: 'Lead',
          portraitUrl: checked.canonicalProxyUrl,
          appearance3d,
        });
      }

      const validUserPortrait = validatedAttached[0]?.portraitUrl;
      const castRosterSummary =
        validatedAttached.length > 0
          ? validatedAttached.map((c, i) => `${i + 1}. ${c.name} (${c.role})`).join('; ')
          : 'None uploaded';

      const directorRes = await callNemotron3JsonDirector({
        systemInstruction:
          'You are NVIDIA Nemotron 3 Casting & Character Continuity Supervisor for photorealistic AI animated videos. Design a cohesive cast Bible matching the story and any attached character portraits verbatim.',
        userPrompt: `Design a locked Character Bible for a multi-scene animated video starring our character(s).

Project Title: ${projectTitle}
Story Summary: ${String(storySummary || projectTitle).slice(0, 1200)}
Language Context: ${langMeta.name}
Attached Characters (${validatedAttached.length}): ${castRosterSummary}
Requested Lead Name (if given): ${String(characterNameHint || validatedAttached[0]?.name || '').slice(0, 80) || 'Choose a fitting realistic name'}
Requested Appearance / Outfit Notes (if given): ${String(characterDescriptionHint || '').slice(0, 400) || 'Design an authentic, relatable cinematic lead matching the story'}
Direct Animate Attached Portraits?: ${validUserPortrait ? (directAnimateMode ? 'Yes — animate the exact attached character photos directly into video clips.' : 'No — re-stage portraits into scene environments first, then animate.') : 'No attached portraits.'}

Return strict JSON with:
- name (string)
- role (string, 2-5 words)
- ageRange (string, e.g. "Early 30s")
- appearanceSummary (string, 1 crisp sentence)
- facialFeatures (string, exact locked face details)
- hairStyle (string, exact hair style)
- wardrobeLock (string, exact clothing items/colors)
- voiceToneHint (string, 4-8 words)
- basePortraitPrompt (string, 35-55 word ENGLISH photorealistic 85mm studio portrait prompt, no text, no watermark)
- continuityRules (array of 3-4 short strict visual rules to animate these characters consistently across all scenes).`,
        geminiFallbackSchema: {
          type: Type.OBJECT,
          properties: {
            name: { type: Type.STRING },
            role: { type: Type.STRING },
            ageRange: { type: Type.STRING },
            appearanceSummary: { type: Type.STRING },
            facialFeatures: { type: Type.STRING },
            hairStyle: { type: Type.STRING },
            wardrobeLock: { type: Type.STRING },
            voiceToneHint: { type: Type.STRING },
            basePortraitPrompt: { type: Type.STRING },
            continuityRules: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: [
            'name',
            'role',
            'ageRange',
            'appearanceSummary',
            'facialFeatures',
            'hairStyle',
            'wardrobeLock',
            'basePortraitPrompt',
            'continuityRules',
          ],
        },
      });

      const d = directorRes.data;
      const basePortraitPrompt = String(
        d.basePortraitPrompt ||
          `Photorealistic 85mm cinematic portrait of ${String(d.name || 'lead character')}, ${String(d.ageRange || 'early 30s')}, ${String(d.facialFeatures || 'warm expressive eyes, natural skin texture')}, ${String(d.hairStyle || 'dark wavy hair')}, wearing ${String(d.wardrobeLock || 'dark linen jacket')}, soft neutral studio lighting, facing camera, shallow depth of field, raw photography, no text, no watermark`
      ).slice(0, 520);

      let masterPortraitUrl = validUserPortrait;
      let portraitProvider =
        validatedAttached.length > 1
          ? `${validatedAttached.length} Attached Characters`
          : validUserPortrait
            ? 'Attached Character Portrait'
            : undefined;

      if (!masterPortraitUrl) {
        const portraitDims = aspectRatio === '16:9' ? { w: 768, h: 768 } : { w: 640, h: 832 };
        const generated = await generateSeededFluxImage(
          basePortraitPrompt,
          portraitDims.w,
          portraitDims.h,
          safeSeed
        );
        if (generated) {
          masterPortraitUrl = `/api/media/proxy?url=${encodeURIComponent(generated.url)}`;
          portraitProvider = generated.provider;
        }
      }

      const rawRules = Array.isArray(d.continuityRules)
        ? d.continuityRules.filter((x): x is string => typeof x === 'string').slice(0, 4)
        : [];

      res.json({
        characterBible: {
          name: String(
            validatedAttached[0]?.name || d.name || characterNameHint || 'Lead Protagonist'
          ).slice(0, 64),
          role: String(validatedAttached[0]?.role || d.role || 'Video Lead').slice(0, 64),
          ageRange: String(d.ageRange || 'Early 30s').slice(0, 40),
          appearanceSummary: String(
            d.appearanceSummary || 'Natural, authentic cinematic lead.'
          ).slice(0, 220),
          facialFeatures: String(
            d.facialFeatures || 'Warm expressive eyes, natural skin texture, balanced jawline.'
          ).slice(0, 260),
          hairStyle: String(d.hairStyle || 'Natural styled dark hair').slice(0, 140),
          wardrobeLock: String(
            d.wardrobeLock || characterDescriptionHint || 'Consistent signature outfit'
          ).slice(0, 220),
          voiceToneHint: String(d.voiceToneHint || 'Warm, grounded natural delivery').slice(0, 80),
          seed: safeSeed,
          basePortraitPrompt,
          continuityRules:
            rawRules.length > 0
              ? rawRules
              : [
                  'Animate directly from attached character portrait(s) to preserve exact face & outfit.',
                  'Maintain consistent lighting, natural breathing motion, and stabilized camera movement.',
                  'Cycle smoothly across all attached characters for cohesive storytelling.',
                ],
          masterPortraitUrl,
          portraitProvider: portraitProvider || 'Identity Descriptor Lock',
          directorModelLabel: directorRes.modelLabel,
          userUploadedReference: Boolean(validUserPortrait),
          directAnimateMode: Boolean(directAnimateMode),
          appearance3d: validatedAttached[0]?.appearance3d,
          attachedCharacters: validatedAttached.length > 0 ? validatedAttached : undefined,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 4A-Character Step 2: Per-Scene Animated Video from Attached Character(s)
  // Pipeline:
  //   1. Pick the matching attached character (round-robin or Nemotron 3 choice across 1-4 attached portraits)
  //   2. NVIDIA Nemotron 3 Director (free Gemini fallback) crafts motion & optional scene-staging prompts
  //   3. If directAnimateMode is ON with attached portrait(s): animate EXACT attached photo directly!
  //      Otherwise: FLUX.1-Kontext -> PuLID-FLUX -> Seed-Locked FLUX -> Attached portrait fallback
  //   4. Video Synthesis: Verified Free Wan 2.2 / Wan 2.1 / LTX-Video / First-Last-Frame I2V Spaces
  //      -> Honest local FFmpeg H.264 animated motion MP4 synthesis (never returns a dead static image!)
  router.post('/agents/generate-character-scene', async (req: Request, res: Response) => {
    try {
      const {
        sceneTitle = 'Character Scene',
        exactVisualSubject = '',
        shotPrompt = '',
        narration = '',
        colorGrade = 'cinematic-teal',
        aspectRatio = '9:16',
        sceneIndex = 0,
        characterBible,
        attachedCharacters = [],
        directAnimateMode,
        preferredCharacterIndex,
        forceCloudVideo = false,
        skipRemoteVideo = false,
      }: {
        sceneTitle?: string;
        exactVisualSubject?: string;
        shotPrompt?: string;
        narration?: string;
        colorGrade?: string;
        aspectRatio?: string;
        sceneIndex?: number;
        characterBible?: {
          name?: string;
          role?: string;
          ageRange?: string;
          appearanceSummary?: string;
          facialFeatures?: string;
          hairStyle?: string;
          wardrobeLock?: string;
          seed?: number;
          masterPortraitUrl?: string;
          basePortraitPrompt?: string;
          directAnimateMode?: boolean;
          appearance3d?: ServerCharacter3DAppearance;
          attachedCharacters?: {
            id?: string;
            name?: string;
            role?: string;
            portraitUrl?: string;
            appearance3d?: ServerCharacter3DAppearance;
          }[];
        };
        attachedCharacters?: { id?: string; name?: string; role?: string; imageDataUrl?: string }[];
        directAnimateMode?: boolean;
        preferredCharacterIndex?: number;
        forceCloudVideo?: boolean;
        skipRemoteVideo?: boolean;
      } = req.body ?? {};

      const genDimsMap: Record<string, { w: number; h: number }> = {
        '16:9': { w: 832, h: 480 },
        '9:16': { w: 480, h: 832 },
        '1:1': { w: 640, h: 640 },
        '4:5': { w: 576, h: 720 },
      };
      const genDims = genDimsMap[aspectRatio] || genDimsMap['9:16'];
      const lockedSeed =
        typeof characterBible?.seed === 'number' &&
        Number.isFinite(characterBible.seed) &&
        characterBible.seed > 0
          ? Math.floor(characterBible.seed % 999999)
          : 424242;

      // Gather validated attached character images + 3D appearance descriptors
      const castList: {
        name: string;
        role: string;
        buffer: Buffer;
        mimeType: string;
        canonicalProxyUrl: string;
        appearance3d?: ServerCharacter3DAppearance;
      }[] = [];

      const bibleCast = Array.isArray(characterBible?.attachedCharacters)
        ? characterBible!.attachedCharacters
        : [];

      const rawCast =
        Array.isArray(attachedCharacters) && attachedCharacters.length > 0
          ? attachedCharacters.slice(0, 4).map((c, idx) => ({
              name: c.name,
              role: c.role,
              url: c.imageDataUrl,
              appearance3d: bibleCast[idx]?.appearance3d,
            }))
          : bibleCast.slice(0, 4).map((c) => ({
              name: c.name,
              role: c.role,
              url: c.portraitUrl,
              appearance3d: c.appearance3d,
            }));

      for (const entry of rawCast) {
        if (!entry.url || typeof entry.url !== 'string') continue;
        const checked = await fetchValidatedImageBuffer(entry.url);
        if (checked) {
          castList.push({
            name: String(entry.name || `Character ${castList.length + 1}`).slice(0, 64),
            role: String(entry.role || 'Cast').slice(0, 64),
            buffer: checked.buffer,
            mimeType: checked.mimeType,
            canonicalProxyUrl: checked.canonicalProxyUrl,
            appearance3d: entry.appearance3d,
          });
        }
      }

      // Legacy single masterPortraitUrl fallback
      if (castList.length === 0 && characterBible?.masterPortraitUrl) {
        const checked = await fetchValidatedImageBuffer(characterBible.masterPortraitUrl);
        if (checked) {
          castList.push({
            name: String(characterBible.name || 'Lead Character').slice(0, 64),
            role: String(characterBible.role || 'Lead').slice(0, 64),
            buffer: checked.buffer,
            mimeType: checked.mimeType,
            canonicalProxyUrl: checked.canonicalProxyUrl,
            appearance3d: characterBible.appearance3d,
          });
        }
      }

      const useDirectAnimate =
        castList.length > 0 &&
        (typeof directAnimateMode === 'boolean'
          ? directAnimateMode
          : characterBible?.directAnimateMode !== false);

      const defaultCharIdx =
        typeof preferredCharacterIndex === 'number' &&
        preferredCharacterIndex >= 0 &&
        preferredCharacterIndex < castList.length
          ? preferredCharacterIndex
          : castList.length > 0
            ? Math.abs(Number(sceneIndex)) % castList.length
            : -1;

      const castDescription =
        castList.length > 0
          ? castList.map((c, idx) => `[${idx}] ${c.name} (${c.role})`).join(', ')
          : String(characterBible?.name || 'the protagonist');

      const charDesc = [
        characterBible?.ageRange,
        characterBible?.appearanceSummary,
        characterBible?.facialFeatures,
        characterBible?.hairStyle,
        characterBible?.wardrobeLock ? `wearing ${characterBible.wardrobeLock}` : '',
      ]
        .filter(Boolean)
        .join(', ');

      // Step 1: NVIDIA Nemotron 3 Director Agent (automatic Gemini fallback) directs full 3D character action + 3D world!
      const directorRes = await callNemotron3JsonDirector({
        systemInstruction:
          'You are NVIDIA Nemotron 3 3D Animation Director creating real-time articulated 3D animated character scenes. Match each character\'s physical action, facial expression, camera shot, and 3D world environment precisely to the story narration.',
        userPrompt: `Direct 3D Animated Character Shot #${Number(sceneIndex) + 1}.

AVAILABLE CAST: ${castDescription}
${charDesc ? `LEAD DESCRIPTION: ${charDesc}` : ''}
SCENE TITLE: ${sceneTitle}
VISUAL SETTING: ${exactVisualSubject || sceneTitle}
SHOT NOTE: ${shotPrompt || sceneTitle}
NARRATION: "${narration || sceneTitle}"
COLOR GRADE: ${colorGrade}
ASPECT RATIO: ${aspectRatio}

Return strict JSON with:
- characterIndex: integer index from AVAILABLE CAST (default ${Math.max(0, defaultCharIdx)})
- framing: one of "close-up" | "medium-shot" | "over-shoulder" | "wide-establishing" | "two-shot"
- storyAction: one of "walk-and-talk" | "present-explain" | "wave-greet" | "hero-stride" | "point-reveal" | "thoughtful-nod" | "celebrate" | "dialogue-two-shot"
- cameraShot: one of "medium-hero" | "close-up-dialogue" | "full-body-walk" | "orbit-showcase" | "two-shot"
- expression: one of "confident" | "warm-smile" | "serious" | "excited" | "thoughtful"
- archetype: 3D world setting matching the story, one of "royal-palace" | "nature-water" | "futuristic-city" | "space-cosmos" | "cyber-network" | "green-energy" | "bio-science" | "mountain-journey" | "epic-battlefield-fire" | "cinematic-studio"
- lightingMood: one of "golden-hour" | "twilight-glow" | "night-neon" | "sunlit-day" | "dramatic-ember"
- cameraRig: one of "dolly-in" | "orbit-hero" | "crane-reveal" | "flythrough" | "low-angle-pan"
- particleStyle: one of "embers" | "dust-motes" | "stars" | "rain-sparks" | "fireflies" | "data-nodes"
- keyLightHex: #RRGGBB
- rimLightHex: #RRGGBB
- fogHex: #RRGGBB
- groundHex: #RRGGBB
- accentHex: #RRGGBB
- kontextEditPrompt: 30-45 word ENGLISH edit prompt preserving exact face/outfit for optional cloud AI video.
- fullPhotorealPrompt: 35-55 word ENGLISH photorealistic film prompt matching character and setting.
- wanMotionPrompt: 20-35 word ENGLISH motion prompt describing the character's animated action.
- directorNote: 1 short sentence describing the 3D character performance and setting.`,
        geminiFallbackSchema: {
          type: Type.OBJECT,
          properties: {
            characterIndex: { type: Type.INTEGER },
            framing: {
              type: Type.STRING,
              enum: ['close-up', 'medium-shot', 'over-shoulder', 'wide-establishing', 'two-shot'],
            },
            storyAction: {
              type: Type.STRING,
              enum: [
                'walk-and-talk',
                'present-explain',
                'wave-greet',
                'hero-stride',
                'point-reveal',
                'thoughtful-nod',
                'celebrate',
                'dialogue-two-shot',
              ],
            },
            cameraShot: {
              type: Type.STRING,
              enum: ['medium-hero', 'close-up-dialogue', 'full-body-walk', 'orbit-showcase', 'two-shot'],
            },
            expression: {
              type: Type.STRING,
              enum: ['confident', 'warm-smile', 'serious', 'excited', 'thoughtful'],
            },
            archetype: {
              type: Type.STRING,
              enum: [
                'royal-palace',
                'nature-water',
                'futuristic-city',
                'space-cosmos',
                'cyber-network',
                'green-energy',
                'bio-science',
                'mountain-journey',
                'epic-battlefield-fire',
                'cinematic-studio',
              ],
            },
            lightingMood: {
              type: Type.STRING,
              enum: ['golden-hour', 'twilight-glow', 'night-neon', 'sunlit-day', 'dramatic-ember'],
            },
            cameraRig: {
              type: Type.STRING,
              enum: ['dolly-in', 'orbit-hero', 'crane-reveal', 'flythrough', 'low-angle-pan'],
            },
            particleStyle: {
              type: Type.STRING,
              enum: ['embers', 'dust-motes', 'stars', 'rain-sparks', 'fireflies', 'data-nodes'],
            },
            keyLightHex: { type: Type.STRING },
            rimLightHex: { type: Type.STRING },
            fogHex: { type: Type.STRING },
            groundHex: { type: Type.STRING },
            accentHex: { type: Type.STRING },
            kontextEditPrompt: { type: Type.STRING },
            fullPhotorealPrompt: { type: Type.STRING },
            wanMotionPrompt: { type: Type.STRING },
            directorNote: { type: Type.STRING },
          },
          required: [
            'characterIndex',
            'framing',
            'storyAction',
            'cameraShot',
            'expression',
            'archetype',
            'lightingMood',
            'cameraRig',
            'particleStyle',
            'directorNote',
          ],
        },
      });

      const dir = directorRes.data;
      const framingValues = new Set([
        'close-up',
        'medium-shot',
        'over-shoulder',
        'wide-establishing',
        'two-shot',
      ]);
      const framing = framingValues.has(String(dir.framing || ''))
        ? (String(dir.framing) as
            | 'close-up'
            | 'medium-shot'
            | 'over-shoulder'
            | 'wide-establishing'
            | 'two-shot')
        : 'medium-shot';

      const storyActions = new Set([
        'walk-and-talk',
        'present-explain',
        'wave-greet',
        'hero-stride',
        'point-reveal',
        'thoughtful-nod',
        'celebrate',
        'dialogue-two-shot',
      ]);
      const cameraShots = new Set([
        'medium-hero',
        'close-up-dialogue',
        'full-body-walk',
        'orbit-showcase',
        'two-shot',
      ]);
      const expressions = new Set(['confident', 'warm-smile', 'serious', 'excited', 'thoughtful']);

      const dirIdx = Number(dir.characterIndex);
      const selectedIdx =
        castList.length === 0
          ? -1
          : Number.isInteger(dirIdx) && dirIdx >= 0 && dirIdx < castList.length
            ? dirIdx
            : Math.max(0, defaultCharIdx);

      const primaryChar = selectedIdx >= 0 ? castList[selectedIdx] : null;
      const secondaryChar =
        castList.length >= 2 &&
        (framing === 'two-shot' ||
          String(dir.storyAction) === 'dialogue-two-shot' ||
          Number(sceneIndex) % 2 === 1)
          ? castList[(selectedIdx + 1) % castList.length]
          : null;

      // Ensure 3D appearance & face crop exist (analyze with Vision only if missing)
      const primaryAppearance3d =
        primaryChar?.appearance3d ||
        (primaryChar
          ? await analyzeCharacterPortraitWithVision(primaryChar.buffer, primaryChar.mimeType)
          : characterBible?.appearance3d || { ...DEFAULT_CHAR_3D_APPEARANCE });
      const secondaryAppearance3d = secondaryChar
        ? secondaryChar.appearance3d ||
          (await analyzeCharacterPortraitWithVision(secondaryChar.buffer, secondaryChar.mimeType))
        : undefined;

      const defaultActions = [
        'wave-greet',
        'walk-and-talk',
        'present-explain',
        'point-reveal',
        'hero-stride',
        'celebrate',
      ] as const;
      const storyAction = (
        storyActions.has(String(dir.storyAction || ''))
          ? String(dir.storyAction)
          : secondaryChar
            ? 'dialogue-two-shot'
            : defaultActions[Math.abs(Number(sceneIndex)) % defaultActions.length]
      ) as
        | 'walk-and-talk'
        | 'present-explain'
        | 'wave-greet'
        | 'hero-stride'
        | 'point-reveal'
        | 'thoughtful-nod'
        | 'celebrate'
        | 'dialogue-two-shot';

      const cameraShot = (
        cameraShots.has(String(dir.cameraShot || ''))
          ? String(dir.cameraShot)
          : secondaryChar
            ? 'two-shot'
            : storyAction === 'walk-and-talk' || storyAction === 'hero-stride'
              ? 'full-body-walk'
              : 'medium-hero'
      ) as 'medium-hero' | 'close-up-dialogue' | 'full-body-walk' | 'orbit-showcase' | 'two-shot';

      const expression = (
        expressions.has(String(dir.expression || '')) ? String(dir.expression) : 'confident'
      ) as 'confident' | 'warm-smile' | 'serious' | 'excited' | 'thoughtful';

      const archetypeSet = new Set([
        'royal-palace',
        'nature-water',
        'futuristic-city',
        'space-cosmos',
        'cyber-network',
        'green-energy',
        'bio-science',
        'mountain-journey',
        'epic-battlefield-fire',
        'cinematic-studio',
      ]);
      const lightingSet = new Set([
        'golden-hour',
        'twilight-glow',
        'night-neon',
        'sunlit-day',
        'dramatic-ember',
      ]);
      const rigSet = new Set(['dolly-in', 'orbit-hero', 'crane-reveal', 'flythrough', 'low-angle-pan']);
      const particleSet = new Set(['embers', 'dust-motes', 'stars', 'rain-sparks', 'fireflies', 'data-nodes']);

      const three3dSpec = {
        archetype: (archetypeSet.has(String(dir.archetype || ''))
          ? String(dir.archetype)
          : 'cinematic-studio') as
          | 'royal-palace'
          | 'nature-water'
          | 'futuristic-city'
          | 'space-cosmos'
          | 'cyber-network'
          | 'green-energy'
          | 'bio-science'
          | 'mountain-journey'
          | 'epic-battlefield-fire'
          | 'cinematic-studio',
        lightingMood: (lightingSet.has(String(dir.lightingMood || ''))
          ? String(dir.lightingMood)
          : 'golden-hour') as
          | 'golden-hour'
          | 'twilight-glow'
          | 'night-neon'
          | 'sunlit-day'
          | 'dramatic-ember',
        cameraRig: (rigSet.has(String(dir.cameraRig || ''))
          ? String(dir.cameraRig)
          : 'orbit-hero') as 'dolly-in' | 'orbit-hero' | 'crane-reveal' | 'flythrough' | 'low-angle-pan',
        heroTitleHint: sceneTitle.slice(0, 60),
        keyLightHex: sanitizeHexColor(dir.keyLightHex, '#ffd6a1'),
        rimLightHex: sanitizeHexColor(dir.rimLightHex, '#38bdf8'),
        fogHex: sanitizeHexColor(dir.fogHex, '#182436'),
        groundHex: sanitizeHexColor(dir.groundHex, '#1f2937'),
        accentHex: sanitizeHexColor(dir.accentHex, '#3b82f6'),
        waterReflective: String(dir.archetype) === 'nature-water' || String(dir.archetype) === 'royal-palace',
        particleStyle: (particleSet.has(String(dir.particleStyle || ''))
          ? String(dir.particleStyle)
          : 'dust-motes') as 'embers' | 'dust-motes' | 'stars' | 'rain-sparks' | 'fireflies' | 'data-nodes',
      };

      const selectedCharName =
        primaryChar?.name || String(characterBible?.name || 'Lead Character').slice(0, 64);
      const selectedCharRole =
        primaryChar?.role || String(characterBible?.role || 'Lead').slice(0, 64);

      const kontextPrompt = String(
        dir.kontextEditPrompt ||
          `Keep the exact same person from the reference image (identical face, hair, age, skin tone, and outfit) and place them in ${exactVisualSubject || sceneTitle}, natural candid pose, 35mm cinema lighting, no text, no watermark`
      ).slice(0, 520);

      const fullPhotorealPrompt = String(
        dir.fullPhotorealPrompt ||
          `Photorealistic 35mm cinema film still of ${selectedCharName}, ${charDesc}, inside ${exactVisualSubject || sceneTitle}, ${framing}, natural film lighting, raw photography, no text, no watermark`
      ).slice(0, 560);

      const wanMotionPrompt = String(
        dir.wanMotionPrompt ||
          `3D animated character performing ${storyAction} inside ${three3dSpec.archetype}, expressive eyes, natural breathing, smooth camera movement`
      ).slice(0, 320);

      // Step 2: Select start keyframe (either exact attached portrait in direct-animate mode, or staged via Kontext/PuLID/FLUX)
      let keyframeUrl: string | undefined;
      let keyframeBuf: Buffer | null = null;
      let keyframeMime = 'image/jpeg';
      let identitySource = 'Seed-Locked Character Bible';
      let usedAttachedPortrait = false;
      let imageTier: 'kontext' | 'pulid' | 'seed-flux' | 'reference' = 'reference';

      if (useDirectAnimate && primaryChar) {
        keyframeUrl = primaryChar.canonicalProxyUrl;
        keyframeBuf = primaryChar.buffer;
        keyframeMime = primaryChar.mimeType;
        identitySource = `Attached Portrait · ${primaryChar.name}`;
        usedAttachedPortrait = true;
        imageTier = 'reference';
      } else {
        // Re-stage character into new scene environment first (optional mode)
        if (primaryChar) {
          const kontextHost = 'black-forest-labs-flux-1-kontext-dev.hf.space';
          const uploadedPath = await uploadFileToGradioSpace(
            kontextHost,
            primaryChar.buffer,
            primaryChar.mimeType,
            'character_ref'
          );
          if (uploadedPath) {
            const kontextFd = buildGradioFileData(
              kontextHost,
              uploadedPath,
              primaryChar.mimeType,
              primaryChar.buffer.byteLength,
              'character_ref'
            );
            const result = await callPublicGradioSpace(
              kontextHost,
              'infer',
              [kontextFd, kontextPrompt, lockedSeed, false, 2.5, 20],
              22000
            );
            const outItem = result?.[0] as { url?: string } | undefined;
            const outUrl = outItem?.url;
            if (typeof outUrl === 'string' && outUrl.startsWith('https://')) {
              const downloaded = await fetchValidatedImageBuffer(outUrl);
              if (downloaded) {
                keyframeUrl = downloaded.canonicalProxyUrl;
                keyframeBuf = downloaded.buffer;
                keyframeMime = downloaded.mimeType;
                identitySource = 'FLUX.1-Kontext Identity Lock';
                imageTier = 'kontext';
              }
            }
          }
        }

        if (!keyframeUrl && primaryChar) {
          const pulidHost = 'yanze-pulid-flux.hf.space';
          const uploadedPath = await uploadFileToGradioSpace(
            pulidHost,
            primaryChar.buffer,
            primaryChar.mimeType,
            'character_id'
          );
          if (uploadedPath) {
            const pulidFd = buildGradioFileData(
              pulidHost,
              uploadedPath,
              primaryChar.mimeType,
              primaryChar.buffer.byteLength,
              'character_id'
            );
            const result = await callPublicGradioSpace(
              pulidHost,
              'generate_image',
              [
                fullPhotorealPrompt,
                pulidFd,
                1,
                4,
                String(lockedSeed),
                1,
                genDims.w,
                genDims.h,
                18,
                0.95,
                'bad quality, worst quality, text, signature, watermark, extra limbs, distorted face, cartoon, anime',
                1,
                512,
              ],
              22000
            );
            const outItem = result?.[0] as { url?: string } | undefined;
            const outUrl = outItem?.url;
            if (typeof outUrl === 'string' && outUrl.startsWith('https://')) {
              const downloaded = await fetchValidatedImageBuffer(outUrl);
              if (downloaded) {
                keyframeUrl = downloaded.canonicalProxyUrl;
                keyframeBuf = downloaded.buffer;
                keyframeMime = downloaded.mimeType;
                identitySource = 'PuLID-FLUX Face ID Lock';
                imageTier = 'pulid';
              }
            }
          }
        }

        if (!keyframeUrl) {
          const seeded = await generateSeededFluxImage(
            fullPhotorealPrompt,
            genDims.w,
            genDims.h,
            lockedSeed
          );
          if (seeded) {
            keyframeUrl = `/api/media/proxy?url=${encodeURIComponent(seeded.url)}`;
            keyframeBuf = seeded.buffer;
            keyframeMime = seeded.mimeType;
            identitySource = seeded.provider;
            imageTier = 'seed-flux';
          }
        }

        if (!keyframeUrl && primaryChar) {
          keyframeUrl = primaryChar.canonicalProxyUrl;
          keyframeBuf = primaryChar.buffer;
          keyframeMime = primaryChar.mimeType;
          identitySource = `Attached Portrait · ${primaryChar.name}`;
          usedAttachedPortrait = true;
          imageTier = 'reference';
        }
      }

      // Step 3: Real-time 3D Articulated Character Performance (plus optional cloud Wan 2.2 / LTX AI video when HF_TOKEN is configured or explicitly forced!)
      let videoUrl: string | undefined;
      let isRealAiVideo = false;
      let videoStatusNote = '';
      let renderMode:
        | 'threejs-3d-character'
        | 'kontext-wan-video'
        | 'pulid-wan-video'
        | 'wan22-i2v-video'
        | 'wan21-i2v-video'
        | 'ltx-i2v-video'
        | 'wan-flf-video'
        | 'motion-video-local'
        | 'kontext-depth-3d'
        | 'pulid-depth-3d'
        | 'seed-flux-depth-3d'
        | 'reference-depth-3d' = 'threejs-3d-character';

      let engineLabel = `3D Animated Character · ${selectedCharName}${secondaryChar ? ` & ${secondaryChar.name}` : ''}`;

      const hasHfToken = Boolean(process.env.HF_TOKEN?.trim());
      if (keyframeBuf && !skipRemoteVideo && (hasHfToken || forceCloudVideo)) {
        const aiVid = await generateFreeCharacterAiVideo({
          startBuffer: keyframeBuf,
          startMime: keyframeMime,
          endBuffer: secondaryChar?.buffer || null,
          endMime: secondaryChar?.mimeType,
          motionPrompt: wanMotionPrompt,
          genDims,
          lockedSeed,
          preferFlf: Boolean(secondaryChar && framing === 'two-shot'),
        });

        if (aiVid.videoUrl && aiVid.renderMode) {
          videoUrl = aiVid.videoUrl;
          isRealAiVideo = true;
          renderMode =
            imageTier === 'pulid'
              ? 'pulid-wan-video'
              : imageTier === 'kontext'
                ? 'kontext-wan-video'
                : aiVid.renderMode;
          engineLabel = `${usedAttachedPortrait ? 'Attached Cast' : identitySource} + ${aiVid.spaceLabel}`;
          videoStatusNote = `Cloud AI video generated by ${aiVid.spaceLabel}${secondaryChar ? ` (${selectedCharName} → ${secondaryChar.name})` : ` (${selectedCharName})`}.`;
        } else {
          videoStatusNote = `Built full 3D animated character (${storyAction.replace(/-/g, ' ')}) inside ${three3dSpec.archetype.replace(/-/g, ' ')} using exact attached face. (${aiVid.errorNote || 'Cloud queue busy'})`;
        }
      } else {
        videoStatusNote = `3D animated ${selectedCharName}${secondaryChar ? ` & ${secondaryChar.name}` : ''} performing "${storyAction.replace(/-/g, ' ')}" inside a 3D ${three3dSpec.archetype.replace(/-/g, ' ')} world using exact attached face.`;
      }

      res.json({
        characterMedia: {
          renderMode,
          videoUrl,
          keyframeUrl,
          secondaryFaceUrl: secondaryChar?.canonicalProxyUrl,
          framing,
          seed: lockedSeed,
          kontextPrompt,
          wanMotionPrompt,
          directorNote: String(
            dir.directorNote ||
              `3D character ${selectedCharName} performs ${storyAction.replace(/-/g, ' ')} inside ${three3dSpec.archetype.replace(/-/g, ' ')}.`
          ).slice(0, 220),
          directorModelLabel: directorRes.modelLabel,
          engineLabel,
          identitySource,
          characterName: selectedCharName,
          characterRole: selectedCharRole,
          usedAttachedPortrait,
          isRealAiVideo,
          videoStatusNote,
          storyAction,
          cameraShot,
          expression,
          appearance3d: primaryAppearance3d,
          secondaryAppearance3d,
          three3dSpec,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // Stage 4A-HumanActors: Realistic Human-Look AI Video & Actors (100% Free AI)
  //   1. Casting Director: Free Gemini / Nemotron designs a photorealistic cast sheet
  //   2. Keyframe Engine: Free FLUX.1-schnell (seed-locked per actor, 35mm film realism)
  //   3. Video Motion Engine: Free Lightricks/ltx-video-distilled I2V (real H.264 30fps MP4)
  //      -> Fallback T2V on LTX-Video -> Optional HF_TOKEN Wan 2.2 -> Dual-Shot FLUX Cinema
  // ---------------------------------------------------------------------------
  const runFreeLtxHumanVideo = async (opts: {
    mode: 'i2v' | 't2v';
    prompt: string;
    negativePrompt: string;
    keyframeBuf?: Buffer | null;
    keyframeMime?: string;
    width: number;
    height: number;
    seed: number;
  }): Promise<{ videoUrl?: string; errorNote?: string }> => {
    const ltxHost = 'lightricks-ltx-video-distilled.hf.space';
    const safeW = Math.max(320, Math.min(768, Math.round(opts.width / 32) * 32));
    const safeH = Math.max(320, Math.min(768, Math.round(opts.height / 32) * 32));
    const safeSeed = Math.abs(Math.floor(opts.seed || 42)) % 999999;

    const extractLtxVideoUrl = (data: unknown[] | null): string | undefined => {
      if (!data || !data[0]) return undefined;
      const first = data[0] as { video?: { url?: string }; url?: string };
      const rawUrl = first?.video?.url || first?.url;
      if (typeof rawUrl === 'string' && rawUrl.startsWith('https://')) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'https:' && isAllowedProxyMediaHost(parsed.hostname)) {
            return `/api/media/proxy?url=${encodeURIComponent(rawUrl)}`;
          }
        } catch {
          return undefined;
        }
      }
      return undefined;
    };

    if (opts.mode === 'i2v' && opts.keyframeBuf && opts.keyframeBuf.byteLength > 1024) {
      const mime = opts.keyframeMime || 'image/webp';
      const uploadedPath = await uploadFileToGradioSpace(ltxHost, opts.keyframeBuf, mime, 'human_actor');
      if (!uploadedPath) {
        return { errorNote: 'Could not upload keyframe to free LTX-Video Space' };
      }
      const fileData = buildGradioFileData(
        ltxHost,
        uploadedPath,
        mime,
        opts.keyframeBuf.byteLength,
        'human_actor'
      );
      const res = await callPublicGradioSpaceWithStatus(
        ltxHost,
        'image_to_video',
        [
          opts.prompt,
          opts.negativePrompt,
          fileData,
          null,
          safeH,
          safeW,
          'image-to-video',
          4,
          9,
          safeSeed,
          false,
          1.0,
          true,
        ],
        36000
      );
      const videoUrl = extractLtxVideoUrl(res.data);
      if (videoUrl) return { videoUrl };
      return { errorNote: res.errorHint || 'LTX-Video I2V returned no video' };
    }

    const res = await callPublicGradioSpaceWithStatus(
      ltxHost,
      'text_to_video',
      [
        opts.prompt,
        opts.negativePrompt,
        null,
        null,
        safeH,
        safeW,
        'text-to-video',
        4,
        9,
        safeSeed,
        false,
        1.0,
        true,
      ],
      32000
    );
    const videoUrl = extractLtxVideoUrl(res.data);
    if (videoUrl) return { videoUrl };
    return { errorNote: res.errorHint || 'LTX-Video T2V returned no video' };
  };

  // Free InsightFace face-swap on cpu-basic (zero ZeroGPU quota, zero HF_TOKEN required)
  const swapFaceWithFreeInsightFace = async (
    srcFaceBuf: Buffer,
    srcFaceMime: string,
    destSceneBuf: Buffer,
    destSceneMime: string
  ): Promise<{ buffer: Buffer; mimeType: string; proxyUrl: string } | null> => {
    const swapHost = 'tonyassi-face-swap.hf.space';
    try {
      const [srcPath, dstPath] = await Promise.all([
        uploadFileToGradioSpace(swapHost, srcFaceBuf, srcFaceMime || 'image/jpeg', 'actor_face'),
        uploadFileToGradioSpace(swapHost, destSceneBuf, destSceneMime || 'image/jpeg', 'scene_frame'),
      ]);
      if (!srcPath || !dstPath) return null;
      const srcFd = buildGradioFileData(
        swapHost,
        srcPath,
        srcFaceMime || 'image/jpeg',
        srcFaceBuf.byteLength,
        'actor_face'
      );
      const dstFd = buildGradioFileData(
        swapHost,
        dstPath,
        destSceneMime || 'image/jpeg',
        destSceneBuf.byteLength,
        'scene_frame'
      );
      const swapRes = await callPublicGradioSpaceWithStatus(
        swapHost,
        'swap_faces',
        [srcFd, dstFd],
        32000
      );
      const first = swapRes.data?.[0] as { url?: string } | undefined;
      const rawUrl = first?.url;
      if (typeof rawUrl === 'string' && rawUrl.startsWith('https://')) {
        const downloaded = await fetchValidatedImageBuffer(rawUrl);
        if (downloaded) {
          return {
            buffer: downloaded.buffer,
            mimeType: downloaded.mimeType,
            proxyUrl: downloaded.canonicalProxyUrl,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  // Try free identity-preserving generators (FLUX.1-Kontext-Dev -> PuLID-FLUX) using locked reference portrait
  const tryFreeIdentityEditImage = async (opts: {
    refBuf: Buffer;
    refMime: string;
    kontextEditPrompt: string;
    fullPrompt: string;
    width: number;
    height: number;
    seed: number;
  }): Promise<{ buffer: Buffer; mimeType: string; proxyUrl: string; engineLabel: string } | null> => {
    const kontextHost = 'black-forest-labs-flux-1-kontext-dev.hf.space';
    try {
      const uploadedPath = await uploadFileToGradioSpace(
        kontextHost,
        opts.refBuf,
        opts.refMime || 'image/jpeg',
        'human_actor_ref'
      );
      if (uploadedPath) {
        const kontextFd = buildGradioFileData(
          kontextHost,
          uploadedPath,
          opts.refMime || 'image/jpeg',
          opts.refBuf.byteLength,
          'human_actor_ref'
        );
        const result = await callPublicGradioSpace(
          kontextHost,
          'infer',
          [kontextFd, opts.kontextEditPrompt, opts.seed, false, 2.5, 20],
          20000
        );
        const outItem = result?.[0] as { url?: string } | undefined;
        if (typeof outItem?.url === 'string' && outItem.url.startsWith('https://')) {
          const downloaded = await fetchValidatedImageBuffer(outItem.url);
          if (downloaded) {
            return {
              buffer: downloaded.buffer,
              mimeType: downloaded.mimeType,
              proxyUrl: downloaded.canonicalProxyUrl,
              engineLabel: 'FLUX.1-Kontext Identity Lock',
            };
          }
        }
      }
    } catch {
      // Fall through to PuLID-FLUX
    }

    const pulidHost = 'yanze-pulid-flux.hf.space';
    try {
      const uploadedPath = await uploadFileToGradioSpace(
        pulidHost,
        opts.refBuf,
        opts.refMime || 'image/jpeg',
        'human_actor_id'
      );
      if (uploadedPath) {
        const pulidFd = buildGradioFileData(
          pulidHost,
          uploadedPath,
          opts.refMime || 'image/jpeg',
          opts.refBuf.byteLength,
          'human_actor_id'
        );
        const result = await callPublicGradioSpace(
          pulidHost,
          'generate_image',
          [
            opts.fullPrompt,
            pulidFd,
            1,
            4,
            String(opts.seed),
            1,
            opts.width,
            opts.height,
            18,
            0.95,
            'bad quality, worst quality, text, signature, watermark, extra limbs, distorted face, cartoon, anime',
            1,
            512,
          ],
          20000
        );
        const outItem = result?.[0] as { url?: string } | undefined;
        if (typeof outItem?.url === 'string' && outItem.url.startsWith('https://')) {
          const downloaded = await fetchValidatedImageBuffer(outItem.url);
          if (downloaded) {
            return {
              buffer: downloaded.buffer,
              mimeType: downloaded.mimeType,
              proxyUrl: downloaded.canonicalProxyUrl,
              engineLabel: 'PuLID-FLUX Face ID Lock',
            };
          }
        }
      }
    } catch {
      // Fall through to FLUX + InsightFace swap
    }
    return null;
  };

  router.post('/agents/cast-human-actors', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle = 'Untitled Film',
        storySummary = '',
        tone = 'cinematic documentary',
        language = 'en',
        castingStyleHint = '',
        scenes: inputScenes = [],
        seedHint,
      }: {
        projectTitle?: string;
        storySummary?: string;
        tone?: string;
        language?: string;
        castingStyleHint?: string;
        scenes?: Array<{
          title?: string;
          narration?: string;
          exactVisualSubject?: string;
        }>;
        seedHint?: number;
      } = req.body ?? {};

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const masterSeed =
        typeof seedHint === 'number' && Number.isFinite(seedHint) && seedHint > 0
          ? Math.floor(seedHint % 999999)
          : Math.floor(100000 + crypto.randomInt(899999));

      const safeScenes = Array.isArray(inputScenes) ? inputScenes.slice(0, 12) : [];
      const sceneDigest = safeScenes.length
        ? safeScenes
            .map(
              (s, i) =>
                `Scene ${i + 1}: ${String(s?.title || '').slice(0, 90)} | Visual: ${String(s?.exactVisualSubject || '').slice(0, 120)} | Narration: ${String(s?.narration || '').slice(0, 180)}`
            )
            .join('\n')
        : 'No pre-split scenes provided yet; design a cohesive cast for the story summary.';

      const castPrompt = `You are a veteran film casting director & script supervisor. Build a STRICT Character Continuity Cast & Scene Assignment Script from this story (NO uploaded photos — every character is generated automatically and must look identical every time they appear in the full video).

Project title: ${String(projectTitle).slice(0, 140)}
Story summary: ${String(storySummary).slice(0, 1000)}
Tone: ${String(tone).slice(0, 80)}
Language / cultural context: ${langMeta.name}
Optional style note: ${String(castingStyleHint).slice(0, 220) || 'Natural, authentic, believable real-world live-action characters.'}

Scenes in script:
${sceneDigest}

Tasks:
1. Cast 2 or 3 distinct realistic human characters who match the script authentically (match cultural context naturally — e.g. South Asian actors for Malayalam/Indian stories, European actors for German stories, diverse natural actors for global English stories). Use role-based character ids: "actor-1", "actor-2", "actor-3".
2. Give EACH character a unique, unmistakable look and a concise verbatim lockedIdentityTag (16-24 words specifying exact age, ethnicity, face shape, skin tone, hair style/color, and exact signature wardrobe color/garment so every scene repeats the identical appearance). Never describe cartoons, anime, or 3D CGI.
3. Produce sceneAssignments assigning EVERY scene above (by 0-based sceneIndex) to the exact character(s) who appear in that scene: primaryActorId (the main visible character), actorIds (array of 1 or 2 ids), location, continuityBeat (1 short line explaining action/emotion), and shotFraming ("close-up" | "medium-shot" | "two-shot" | "wide-establishing"). Keep every character strictly consistent in wardrobe, age, and face across the entire video.
Return strict JSON.`;

      const directorRes = await callNemotron3JsonDirector({
        systemInstruction:
          'You are a Hollywood casting director & script continuity supervisor creating a locked character bible and scene-by-scene character assignment script for realistic live-action AI video. Output valid JSON only.',
        userPrompt: castPrompt,
        geminiFallbackSchema: {
          type: Type.OBJECT,
          properties: {
            castingStyle: { type: Type.STRING },
            continuityRules: { type: Type.ARRAY, items: { type: Type.STRING } },
            actors: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  name: { type: Type.STRING },
                  role: { type: Type.STRING },
                  ageRange: { type: Type.STRING },
                  ethnicityAndLook: { type: Type.STRING },
                  hairAndStyle: { type: Type.STRING },
                  wardrobe: { type: Type.STRING },
                  expressionStyle: { type: Type.STRING },
                  lockedIdentityTag: { type: Type.STRING },
                  voiceHint: { type: Type.STRING },
                },
                required: [
                  'name',
                  'role',
                  'ageRange',
                  'ethnicityAndLook',
                  'hairAndStyle',
                  'wardrobe',
                  'expressionStyle',
                  'lockedIdentityTag',
                ],
              },
            },
            sceneAssignments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sceneIndex: { type: Type.NUMBER },
                  primaryActorId: { type: Type.STRING },
                  actorIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                  location: { type: Type.STRING },
                  continuityBeat: { type: Type.STRING },
                  shotFraming: {
                    type: Type.STRING,
                    enum: ['close-up', 'medium-shot', 'two-shot', 'wide-establishing'],
                  },
                },
                required: ['sceneIndex', 'primaryActorId', 'actorIds', 'location', 'continuityBeat', 'shotFraming'],
              },
            },
          },
          required: ['castingStyle', 'continuityRules', 'actors'],
        },
      });

      const parsed = directorRes.data as {
        castingStyle?: string;
        continuityRules?: string[];
        actors?: Array<{
          id?: string;
          name?: string;
          role?: string;
          ageRange?: string;
          ethnicityAndLook?: string;
          hairAndStyle?: string;
          wardrobe?: string;
          expressionStyle?: string;
          lockedIdentityTag?: string;
          voiceHint?: string;
        }>;
        sceneAssignments?: Array<{
          sceneIndex?: number;
          primaryActorId?: string;
          actorIds?: string[];
          location?: string;
          continuityBeat?: string;
          shotFraming?: string;
        }>;
      };

      const rawActors = Array.isArray(parsed.actors) && parsed.actors.length > 0
        ? parsed.actors.slice(0, 3)
        : [
            {
              name: langKey === 'ml' ? 'Ananya Nair' : langKey === 'de' ? 'Lukas Weber' : 'Maya Lin',
              role: 'Lead Protagonist',
              ageRange: 'early 30s',
              ethnicityAndLook:
                langKey === 'ml'
                  ? 'South Indian woman with natural warm brown skin, oval face, expressive dark eyes'
                  : langKey === 'de'
                    ? 'European man with natural fair skin, defined jawline, light stubble, warm eyes'
                    : 'woman in her early 30s with natural warm skin texture, oval face, expressive dark eyes',
              hairAndStyle: 'natural dark hair neatly styled',
              wardrobe: 'tailored dark navy blazer over crisp off-white cotton shirt',
              expressionStyle: 'calm, sincere, engaging eye contact',
              lockedIdentityTag:
                langKey === 'ml'
                  ? 'early 30s South Indian woman, warm brown skin, oval face, dark hair in neat low bun, navy blazer over white cotton shirt'
                  : langKey === 'de'
                    ? 'early 30s European man, light stubble, short textured brown hair, tailored dark navy blazer over crisp white shirt'
                    : 'early 30s woman, natural warm skin, dark shoulder-length hair, tailored dark navy blazer over crisp white shirt',
              voiceHint: 'Warm, grounded storyteller',
            },
            {
              name: langKey === 'ml' ? 'Arjun Menon' : langKey === 'de' ? 'Hannah Becker' : 'David Rivera',
              role: 'Co-Star / Mentor',
              ageRange: 'mid 30s',
              ethnicityAndLook:
                langKey === 'ml'
                  ? 'South Indian man with natural wheatish-brown skin, short neat beard, thoughtful gaze'
                  : langKey === 'de'
                    ? 'European woman with light brown hair, natural makeup, confident posture'
                    : 'approachable man in his mid 30s with realistic features and relaxed posture',
              hairAndStyle: 'short textured dark hair',
              wardrobe: 'olive linen overshirt over charcoal tee',
              expressionStyle: 'attentive, authentic, conversational',
              lockedIdentityTag:
                langKey === 'ml'
                  ? 'mid 30s South Indian man, short neat beard, wheatish-brown skin, olive linen overshirt over charcoal tee'
                  : langKey === 'de'
                    ? 'mid 30s European woman, light brown hair, natural makeup, olive linen blazer over charcoal top'
                    : 'mid 30s man, short dark hair, light beard, olive linen overshirt over charcoal tee',
              voiceHint: 'Clear, calm expert tone',
            },
          ];

      const actors = rawActors.map((a, idx) => {
        const ageRange = String(a.ageRange || 'early 30s').slice(0, 32);
        const ethnicityAndLook = String(
          a.ethnicityAndLook || 'realistic natural human features, visible natural skin texture'
        ).slice(0, 220);
        const hairAndStyle = String(a.hairAndStyle || 'natural neatly styled hair').slice(0, 120);
        const wardrobe = String(a.wardrobe || 'smart casual cinematic wardrobe').slice(0, 180);
        const lockedIdentityTag = String(
          a.lockedIdentityTag || `${ageRange}, ${ethnicityAndLook}, ${hairAndStyle}, wearing ${wardrobe}`
        ).slice(0, 220);
        return {
          id: `actor-${idx + 1}`,
          name: String(a.name || `Character ${idx + 1}`).slice(0, 56),
          role: String(a.role || (idx === 0 ? 'Lead Character' : 'Supporting Character')).slice(0, 64),
          ageRange,
          ethnicityAndLook,
          hairAndStyle,
          wardrobe,
          expressionStyle: String(a.expressionStyle || 'natural authentic human emotion').slice(0, 120),
          lockedIdentityTag,
          referencePortraitUrl: undefined as string | undefined,
          faceLockSource: undefined as string | undefined,
          voiceHint: String(a.voiceHint || 'Natural documentary voice').slice(0, 100),
          seed: (masterSeed + idx * 4327) % 999999,
        };
      });

      const validActorIds = new Set(actors.map((a) => a.id));
      const allowedFramings = new Set(['close-up', 'medium-shot', 'two-shot', 'wide-establishing']);

      // Build normalized Scene-by-Scene Continuity Script assignments
      const sceneAssignments = safeScenes.map((s, idx) => {
        const match = Array.isArray(parsed.sceneAssignments)
          ? parsed.sceneAssignments.find((item) => Math.floor(Number(item?.sceneIndex)) === idx)
          : undefined;
        const primaryCandidate = String(match?.primaryActorId || '').trim();
        const primaryActorId = validActorIds.has(primaryCandidate)
          ? primaryCandidate
          : actors[idx % actors.length].id;
        const rawIds = Array.isArray(match?.actorIds)
          ? match!.actorIds.map((x) => String(x).trim()).filter((x) => validActorIds.has(x))
          : [];
        const dedupedIds = Array.from(new Set([primaryActorId, ...rawIds])).slice(0, 2);
        const framingRaw = String(match?.shotFraming || '');
        const shotFraming = (
          dedupedIds.length > 1
            ? 'two-shot'
            : allowedFramings.has(framingRaw)
              ? framingRaw
              : 'medium-shot'
        ) as 'close-up' | 'medium-shot' | 'two-shot' | 'wide-establishing';
        return {
          sceneIndex: idx,
          sceneTitle: String(s?.title || `Scene ${idx + 1}`).slice(0, 100),
          primaryActorId,
          actorIds: dedupedIds,
          location: String(match?.location || s?.exactVisualSubject || s?.title || 'Story Location').slice(0, 120),
          continuityBeat: String(match?.continuityBeat || 'Keep exact locked face, hair, and wardrobe from cast sheet.').slice(0, 180),
          shotFraming,
        };
      });

      // Automatically generate a crisp front-facing Master Reference Portrait for EVERY character in the script
      let usedPollinationsLast = false;
      for (let i = 0; i < actors.length; i++) {
        const actor = actors[i];
        if (usedPollinationsLast) {
          await new Promise((resolve) => setTimeout(resolve, 2800));
        }
        const masterPortraitPrompt = `Front-facing studio headshot portrait of ONE real human actor: ${actor.lockedIdentityTag}. Centered face looking directly at camera, eyes clearly visible, calm natural expression, plain soft neutral studio backdrop, even daylight across face, realistic skin pores, 85mm cinema portrait lens, photorealistic live-action photography, no sunglasses, no hat, no hand near face, no text, no watermark`;
        const portraitImg = await generateSeededFluxImage(
          masterPortraitPrompt,
          512,
          640,
          actor.seed,
          true
        );
        if (portraitImg) {
          actor.referencePortraitUrl = `/api/media/proxy?url=${encodeURIComponent(portraitImg.url)}`;
          actor.faceLockSource = portraitImg.provider.includes('Pollinations')
            ? 'Auto Cast Portrait (FLUX)'
            : 'Auto Cast Portrait (FLUX.1-schnell)';
          usedPollinationsLast = portraitImg.provider.includes('Pollinations');
        }
      }

      // Format readable Master Character Continuity Script
      const actorNameById = new Map(actors.map((a) => [a.id, `${a.name} (${a.role})`]));
      const scriptLines: string[] = [
        `CHARACTER CONTINUITY SCRIPT — ${String(projectTitle).slice(0, 100).toUpperCase()}`,
        `Style: ${String(parsed.castingStyle || '35mm Cinema Live-Action Realism').slice(0, 80)}`,
        '',
        'LOCKED CAST SHEET',
        ...actors.map(
          (a) =>
            `• [${a.id.toUpperCase()}] ${a.name} — ${a.role} (${a.ageRange})\n  Identity Lock: ${a.lockedIdentityTag}\n  Wardrobe Lock: ${a.wardrobe} | Seed: #${a.seed}${a.referencePortraitUrl ? ' | Portrait: LOCKED' : ' | Portrait: Pending Scene Lock'}`
        ),
      ];
      if (sceneAssignments.length > 0) {
        scriptLines.push('', 'SCENE-BY-SCENE CONTINUITY BREAKDOWN');
        for (const sa of sceneAssignments) {
          const castNames = sa.actorIds.map((id) => actorNameById.get(id) || id).join(' + ');
          scriptLines.push(
            `SC ${String(sa.sceneIndex + 1).padStart(2, '0')} — ${sa.sceneTitle}\n  Cast: ${castNames} | Framing: ${sa.shotFraming} | Location: ${sa.location}\n  Continuity Beat: ${sa.continuityBeat}`
          );
        }
      }
      const continuityScriptText = scriptLines.join('\n');

      res.json({
        castBible: {
          projectTitle: String(projectTitle).slice(0, 140),
          castingStyle: String(parsed.castingStyle || '35mm Cinema Live-Action Realism').slice(0, 80),
          seed: masterSeed,
          actors,
          sceneAssignments,
          continuityScriptText,
          continuityRules:
            Array.isArray(parsed.continuityRules) && parsed.continuityRules.length > 0
              ? parsed.continuityRules.slice(0, 5).map((r) => String(r).slice(0, 140))
              : [
                  'Each script character has their own locked reference portrait, seed, and wardrobe',
                  'Every scene locks the assigned character via Kontext / PuLID / InsightFace face swap',
                  'Video animation uses image-to-video strictly from each face-locked frame',
                ],
          directorModelLabel: directorRes.modelLabel,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  router.post('/agents/generate-human-actor-scene', async (req: Request, res: Response) => {
    try {
      const {
        sceneTitle = 'Actor Scene',
        exactVisualSubject = '',
        shotPrompt = '',
        narration = '',
        colorGrade = 'cinematic-teal',
        aspectRatio = '9:16',
        sceneIndex = 0,
        castBible,
        activeActorId = '',
        characterRefUrls = {},
        skipRemoteVideo = false,
      }: {
        sceneTitle?: string;
        exactVisualSubject?: string;
        shotPrompt?: string;
        narration?: string;
        colorGrade?: string;
        aspectRatio?: string;
        sceneIndex?: number;
        castBible?: {
          castingStyle?: string;
          seed?: number;
          actors?: Array<{
            id?: string;
            name?: string;
            role?: string;
            ageRange?: string;
            ethnicityAndLook?: string;
            hairAndStyle?: string;
            wardrobe?: string;
            expressionStyle?: string;
            lockedIdentityTag?: string;
            referencePortraitUrl?: string;
            seed?: number;
          }>;
          sceneAssignments?: Array<{
            sceneIndex?: number;
            primaryActorId?: string;
            actorIds?: string[];
            location?: string;
            continuityBeat?: string;
            shotFraming?: string;
          }>;
        };
        activeActorId?: string;
        characterRefUrls?: Record<string, string>;
        skipRemoteVideo?: boolean;
      } = req.body ?? {};

      const fluxDimsMap: Record<string, { w: number; h: number }> = {
        '16:9': { w: 832, h: 480 },
        '9:16': { w: 480, h: 832 },
        '1:1': { w: 640, h: 640 },
        '4:5': { w: 576, h: 720 },
      };
      const ltxDimsMap: Record<string, { w: number; h: number }> = {
        '16:9': { w: 704, h: 448 },
        '9:16': { w: 448, h: 704 },
        '1:1': { w: 576, h: 576 },
        '4:5': { w: 512, h: 640 },
      };
      const fluxDims = fluxDimsMap[aspectRatio] || fluxDimsMap['9:16'];
      const ltxDims = ltxDimsMap[aspectRatio] || ltxDimsMap['9:16'];

      // Look up the EXACT character assigned to this scene by the Continuity Script
      const cast = Array.isArray(castBible?.actors) ? castBible!.actors.slice(0, 3) : [];
      const sceneAssignment = Array.isArray(castBible?.sceneAssignments)
        ? castBible!.sceneAssignments.find((sa) => Math.floor(Number(sa?.sceneIndex)) === sceneIndex)
        : undefined;

      const requestedPrimaryId = String(activeActorId || sceneAssignment?.primaryActorId || '').trim();
      const leadActor =
        cast.find((a) => a.id === requestedPrimaryId) ||
        cast[0] || {
          id: 'actor-1',
          name: 'Lead Character',
          role: 'Protagonist',
          ageRange: 'early 30s',
          ethnicityAndLook: 'realistic natural human with authentic skin texture and expressive eyes',
          hairAndStyle: 'natural neatly styled dark hair',
          wardrobe: 'tailored cinematic smart-casual attire',
          expressionStyle: 'sincere, composed, engaging',
          lockedIdentityTag: 'early 30s realistic human, natural skin texture, neatly styled dark hair, tailored navy blazer over white shirt',
          seed: 424242,
        };

      const assignedIds = Array.isArray(sceneAssignment?.actorIds) ? sceneAssignment!.actorIds : [];
      const coActorId = assignedIds.find((id) => id && id !== leadActor.id);
      const coActor = coActorId ? cast.find((a) => a.id === coActorId) || null : null;

      const primaryActorId = String(leadActor.id || 'actor-1');
      const leadIdentityTag = String(
        leadActor.lockedIdentityTag ||
          `${leadActor.ageRange || 'early 30s'}, ${leadActor.ethnicityAndLook || 'natural human features'}, ${leadActor.hairAndStyle || 'neat hair'}, wearing ${leadActor.wardrobe || 'smart-casual blazer'}`
      ).slice(0, 220);

      const lockedSeed =
        typeof leadActor.seed === 'number' && Number.isFinite(leadActor.seed) && leadActor.seed > 0
          ? Math.floor(leadActor.seed % 999999)
          : typeof castBible?.seed === 'number' && Number.isFinite(castBible.seed) && castBible.seed > 0
            ? Math.floor(castBible.seed % 999999)
            : 424242;

      const gradeMoodMap: Record<string, string> = {
        'cinematic-teal': 'subtle teal shadows and warm skin highlights, anamorphic 35mm cinema grade',
        'warm-documentary': 'warm golden natural sunlight, documentary handheld realism',
        'editorial-clean': 'crisp natural daylight, clean balanced color grading, editorial cinema',
        'natural-emerald': 'rich natural greens, soft diffused daylight, organic film look',
        'nocturne-gold': 'moody twilight bokeh, warm practical tungsten lamps, cinema film grain',
      };
      const gradeMood = gradeMoodMap[colorGrade] || gradeMoodMap['cinematic-teal'];

      // Resolve THIS character's validated master reference portrait URL
      const mapRefUrl =
        characterRefUrls && typeof characterRefUrls === 'object'
          ? String(characterRefUrls[primaryActorId] || '').trim()
          : '';
      const candidateRefUrl = mapRefUrl || String(leadActor.referencePortraitUrl || '').trim();
      const validatedLeadRef = candidateRefUrl
        ? await fetchValidatedImageBuffer(candidateRefUrl)
        : null;

      const coActorIdentityTag = coActor
        ? String(
            coActor.lockedIdentityTag ||
              `${coActor.ageRange || 'mid 30s'}, ${coActor.ethnicityAndLook || 'natural human'}, ${coActor.wardrobe || 'smart casual'}`
          ).slice(0, 180)
        : '';

      const dirRes = await callNemotron3JsonDirector({
        systemInstruction:
          'You are a live-action film director shooting a photorealistic human character strictly following the Continuity Script. Keep EACH character face, age, hair, and wardrobe 100% consistent across the full video with faces clearly visible toward camera. Output valid JSON only.',
        userPrompt: `Direct Scene #${sceneIndex + 1} following the locked Continuity Script.
Scene #${sceneIndex + 1}: ${String(sceneTitle).slice(0, 120)}
Location: ${String(sceneAssignment?.location || exactVisualSubject || sceneTitle).slice(0, 180)}
Continuity Beat: ${String(sceneAssignment?.continuityBeat || shotPrompt || sceneTitle).slice(0, 220)}
Narration: ${String(narration).slice(0, 500)}
Lighting / color grade: ${gradeMood}
PRIMARY ASSIGNED CHARACTER (face locked): ${leadActor.name} (${leadActor.role}) — ${leadIdentityTag}. Expression: ${leadActor.expressionStyle}.
${coActor ? `CO-STAR ASSIGNED IN THIS SCENE: ${coActor.name} (${coActor.role}) — ${coActorIdentityTag}. Frame both clearly with ${leadActor.name} foregrounded.` : 'Solo shot featuring this assigned character clearly facing toward camera.'}

Return strict JSON:
- includeCoActor: boolean (${coActor ? 'true' : 'false'})
- framing: "close-up" | "medium-shot" | "two-shot" | "wide-establishing" | "over-shoulder" (prefer "medium-shot" or "close-up" or "two-shot" with face clearly visible)
- cameraMovement: short film direction (e.g., "Slow 35mm dolly-in")
- cinemaPrompt: 40-65 word photorealistic film-still prompt showing the EXACT locked character(s) (${leadIdentityTag}${coActor ? ` alongside ${coActorIdentityTag}` : ''}) in the narration's setting, face clearly visible, natural candid pose, visible skin texture, ARRI Alexa 35mm lens, NO sunglasses/masks/back-of-head/cartoon/CGI/text
- kontextEditPrompt: 28-45 word edit instruction: "Keep the exact same person from the reference photo (identical face, age, hair, skin tone, and wardrobe) and place them in ..."
- secondaryAnglePrompt: 30-45 word complementary close-up / 3/4 shot keeping the exact same character & exact same outfit
- motionPrompt: 25-35 word subtle natural human motion prompt for LTX-Video I2V (natural blinking, gentle breathing, subtle speaking expression, soft camera push-in, KEEP FACE & WARDROBE STEADY)
- directorNote: 1 concise sentence explaining the shot & continuity choice.`,
        geminiFallbackSchema: {
          type: Type.OBJECT,
          properties: {
            includeCoActor: { type: Type.BOOLEAN },
            framing: {
              type: Type.STRING,
              enum: ['close-up', 'medium-shot', 'two-shot', 'wide-establishing', 'over-shoulder'],
            },
            cameraMovement: { type: Type.STRING },
            cinemaPrompt: { type: Type.STRING },
            kontextEditPrompt: { type: Type.STRING },
            secondaryAnglePrompt: { type: Type.STRING },
            motionPrompt: { type: Type.STRING },
            directorNote: { type: Type.STRING },
          },
          required: ['includeCoActor', 'framing', 'cameraMovement', 'cinemaPrompt', 'kontextEditPrompt', 'motionPrompt', 'directorNote'],
        },
      });

      const dir = dirRes.data as {
        includeCoActor?: boolean;
        framing?: 'close-up' | 'medium-shot' | 'two-shot' | 'wide-establishing' | 'over-shoulder';
        cameraMovement?: string;
        cinemaPrompt?: string;
        kontextEditPrompt?: string;
        secondaryAnglePrompt?: string;
        motionPrompt?: string;
        directorNote?: string;
      };

      const useTwoActors = Boolean(coActor && dir.includeCoActor !== false);
      const framingSet = new Set(['close-up', 'medium-shot', 'two-shot', 'wide-establishing', 'over-shoulder']);
      const framing = (
        useTwoActors
          ? 'two-shot'
          : framingSet.has(String(dir.framing || '')) && dir.framing !== 'over-shoulder'
            ? String(dir.framing)
            : sceneAssignment?.shotFraming && sceneAssignment.shotFraming !== 'two-shot'
              ? sceneAssignment.shotFraming
              : 'medium-shot'
      ) as 'close-up' | 'medium-shot' | 'two-shot' | 'wide-establishing' | 'over-shoulder';

      const rawDirPrompt = String(
        dir.cinemaPrompt ||
          `in ${sceneAssignment?.location || exactVisualSubject || sceneTitle}, ${gradeMood}, face clearly visible toward camera, natural skin texture, shallow depth of field, shot on ARRI Alexa, no text, no watermark`
      );
      const castLockHeader = useTwoActors && coActor
        ? `two realistic people: foreground ${leadIdentityTag}, alongside ${coActorIdentityTag}`
        : `the same person: ${leadIdentityTag}`;
      const cinemaPrompt = `Photorealistic 35mm cinema ${framing} of ${castLockHeader}. ${rawDirPrompt}. Faces clearly visible in natural light, sharp focus on eyes, no sunglasses, no text, no watermark.`.slice(0, 560);

      const kontextEditPrompt = String(
        dir.kontextEditPrompt ||
          `Keep the exact same person from the reference photo (identical face, age, hair, skin tone, and wardrobe: ${leadActor.wardrobe}) and place them in ${sceneAssignment?.location || exactVisualSubject || sceneTitle}, ${gradeMood}, candid natural pose looking slightly toward camera, 35mm cinema lighting, no text, no watermark`
      ).slice(0, 420);

      const motionPrompt = String(
        dir.motionPrompt ||
          `Subtle natural live-action 35mm film shot keeping the character's face and outfit completely identical. Gentle breathing, natural eye blinks, slight warm head nod, subtle cinema dolly-in, steady lighting.`
      ).slice(0, 360);

      const negativePrompt =
        'different person, face morphing, changing age, changing hair, worst quality, blurry, jittery, distorted face, extra fingers, deformed hands, cartoon, anime, 3d render, cgi, wax skin, plastic face, watermark, text, logo, subtitles';

      const actorIds = useTwoActors && coActor
        ? [primaryActorId, String(coActor.id || 'actor-2')]
        : [primaryActorId];
      const actorNames = useTwoActors && coActor
        ? [String(leadActor.name || 'Character 1'), String(coActor.name || 'Character 2')]
        : [String(leadActor.name || 'Lead Character')];

      let keyframeUrl: string | undefined;
      let keyframeBuf: Buffer | null = null;
      let keyframeMime = 'image/jpeg';
      let secondaryKeyframeUrl: string | undefined;
      let videoUrl: string | undefined;
      let renderMode: 'ltx-i2v-video' | 'ltx-t2v-video' | 'wan22-i2v-video' | 'flux-cinema-2shot' =
        'flux-cinema-2shot';
      let engineLabel = 'FLUX Photorealistic Characters';
      let identityLocked = false;
      let identityEngineLabel = 'Seed + Continuity Prompt';
      let isRealAiVideo = false;
      let videoStatusNote = '';

      // Step 2A: For solo scenes with a locked portrait, try FLUX.1-Kontext / PuLID identity editors first
      if (validatedLeadRef && !useTwoActors) {
        const idEdited = await tryFreeIdentityEditImage({
          refBuf: validatedLeadRef.buffer,
          refMime: validatedLeadRef.mimeType,
          kontextEditPrompt,
          fullPrompt: cinemaPrompt,
          width: fluxDims.w,
          height: fluxDims.h,
          seed: lockedSeed,
        });
        if (idEdited) {
          keyframeUrl = idEdited.proxyUrl;
          keyframeBuf = idEdited.buffer;
          keyframeMime = idEdited.mimeType;
          identityLocked = true;
          identityEngineLabel = idEdited.engineLabel;
          engineLabel = idEdited.engineLabel;
        }
      }

      // Step 2B: Seed-locked FLUX with verbatim identity tag + REAL InsightFace face-swap (cpu-basic, free!)
      if (!keyframeUrl) {
        const baseImg = await generateSeededFluxImage(
          cinemaPrompt,
          fluxDims.w,
          fluxDims.h,
          lockedSeed,
          true
        );
        if (baseImg) {
          keyframeUrl = `/api/media/proxy?url=${encodeURIComponent(baseImg.url)}`;
          keyframeBuf = baseImg.buffer;
          keyframeMime = baseImg.mimeType;
          engineLabel = baseImg.provider.includes('Pollinations')
            ? 'FLUX Photorealistic Characters'
            : 'FLUX.1-schnell Photorealistic Characters';

          if (validatedLeadRef) {
            const swapped = await swapFaceWithFreeInsightFace(
              validatedLeadRef.buffer,
              validatedLeadRef.mimeType,
              baseImg.buffer,
              baseImg.mimeType
            );
            if (swapped) {
              keyframeUrl = swapped.proxyUrl;
              keyframeBuf = swapped.buffer;
              keyframeMime = swapped.mimeType;
              identityLocked = true;
              identityEngineLabel = 'InsightFace Swap Lock (Free)';
              engineLabel = 'FLUX + InsightFace Lock (Free)';
            }
          }
        }
      }

      // Step 3: Animate ONLY via Image-to-Video from the face-locked keyframe (never T2V)
      if (!skipRemoteVideo && keyframeBuf) {
        if (process.env.HF_TOKEN?.trim()) {
          const wanRes = await generateFreeCharacterAiVideo({
            startBuffer: keyframeBuf,
            startMime: keyframeMime,
            motionPrompt,
            genDims: fluxDims,
            lockedSeed,
            preferFlf: false,
          });
          if (wanRes.videoUrl) {
            videoUrl = wanRes.videoUrl;
            renderMode = 'wan22-i2v-video';
            engineLabel = `${identityLocked ? 'Face-Locked + ' : ''}${wanRes.spaceLabel || 'Wan 2.2 AI Video'}`;
            isRealAiVideo = true;
            videoStatusNote = `Face-locked live-action video animated by ${wanRes.spaceLabel || 'Wan 2.2'} (${actorNames.join(' & ')}).`;
          }
        }

        if (!videoUrl) {
          const ltxI2v = await runFreeLtxHumanVideo({
            mode: 'i2v',
            prompt: motionPrompt,
            negativePrompt,
            keyframeBuf,
            keyframeMime,
            width: ltxDims.w,
            height: ltxDims.h,
            seed: lockedSeed,
          });
          if (ltxI2v.videoUrl) {
            videoUrl = ltxI2v.videoUrl;
            renderMode = 'ltx-i2v-video';
            engineLabel = identityLocked
              ? `${identityEngineLabel} + LTX-Video I2V`
              : 'FLUX + LTX-Video I2V (Free)';
            isRealAiVideo = true;
            videoStatusNote = identityLocked
              ? `Face-locked 30fps AI video animated directly from ${leadActor.name}'s consistent keyframe (${identityEngineLabel}).`
              : `Real 30fps AI video animated directly from scene keyframe via LTX-Video I2V.`;
          } else {
            videoStatusNote = ltxI2v.errorNote || 'Free LTX-Video queue temporarily busy';
          }
        }
      }

      // Step 4: If video queue was transiently busy, add a face-locked secondary reaction/angle shot for the SAME character
      if (!videoUrl && keyframeBuf) {
        const secondaryPrompt = `Photorealistic 35mm cinema close-up of the same person: ${leadIdentityTag}. ${String(
          dir.secondaryAnglePrompt ||
            `Warm natural 3/4 portrait expression inside ${sceneAssignment?.location || exactVisualSubject || sceneTitle}, ${gradeMood}`
        )}. Face clearly visible toward camera, sharp eyes, no text, no watermark.`.slice(0, 520);

        const secondaryImg = await generateSeededFluxImage(
          secondaryPrompt,
          fluxDims.w,
          fluxDims.h,
          (lockedSeed + 97) % 999999,
          false
        );
        if (secondaryImg) {
          let secUrl = `/api/media/proxy?url=${encodeURIComponent(secondaryImg.url)}`;
          const faceRefForSec = validatedLeadRef || {
            buffer: keyframeBuf,
            mimeType: keyframeMime,
          };
          const secSwapped = await swapFaceWithFreeInsightFace(
            faceRefForSec.buffer,
            faceRefForSec.mimeType,
            secondaryImg.buffer,
            secondaryImg.mimeType
          );
          if (secSwapped) {
            secUrl = secSwapped.proxyUrl;
          }
          secondaryKeyframeUrl = secUrl;
          engineLabel = identityLocked
            ? `${identityEngineLabel} · 2-Shot`
            : 'FLUX Photorealistic 2-Shot (Free)';
        }
        const fallbackLabel = secondaryKeyframeUrl
          ? identityLocked
            ? `face-locked 2-shot (${identityEngineLabel})`
            : 'photorealistic FLUX 2-shot characters'
          : identityLocked
            ? `face-locked keyframe (${identityEngineLabel})`
            : 'photorealistic FLUX character keyframe';
        videoStatusNote = videoStatusNote
          ? `Using ${fallbackLabel} to keep ${leadActor.name} consistent (${videoStatusNote}). Click Re-Shoot Actor to retry I2V video.`
          : `Using ${fallbackLabel} to keep ${leadActor.name} consistent.`;
      }

      if (!keyframeUrl && !videoUrl) {
        res.status(502).json({
          error: 'Free AI image and video queues are temporarily busy. Please retry this scene in a few seconds.',
        });
        return;
      }

      res.json({
        humanActorMedia: {
          renderMode,
          videoUrl,
          keyframeUrl,
          secondaryKeyframeUrl,
          referencePortraitUrl: validatedLeadRef?.canonicalProxyUrl || keyframeUrl,
          primaryActorId,
          actorIds,
          actorNames,
          framing,
          cameraMovement: String(dir.cameraMovement || 'Slow 35mm dolly-in').slice(0, 80),
          cinemaPrompt,
          motionPrompt,
          seed: lockedSeed,
          engineLabel,
          identityLocked,
          identityEngineLabel,
          directorNote: String(dir.directorNote || `Consistent live-action shot of ${actorNames.join(' & ')}.`).slice(0, 220),
          directorModelLabel: dirRes.modelLabel,
          isRealAiVideo,
          videoStatusNote,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Cinema 3D Engine (9-Pass WebGL) Director Agent — Free Google Gemini models ONLY (never Claude)
  router.post('/agents/direct-cinema-webgl-scene', async (req: Request, res: Response) => {
    const ALLOWED_ENVS = new Set([
      'spice-coast-harbor',
      'royal-palace-courtyard',
      'spice-market-bazaar',
      'futuristic-skyline',
      'deep-forest-sanctuary',
      'desert-caravan-dunes',
      'mountain-summit-camp',
      'rainy-highway-bus',
      'night-city-avenue',
      'misty-mountain-road',
      'coastal-bridge-storm',
      'neon-market-rain',
      'rural-temple-lane',
    ]);
    const ALLOWED_TIMES = new Set(['night', 'blue-hour', 'rainy-dusk', 'dawn-mist']);
    const ALLOWED_HEROES = new Set([
      'wooden-sailing-ship',
      'traditional-boat',
      'royal-pavilion',
      'ancient-chariot',
      'futuristic-monolith',
      'mountain-camp',
      'spice-stall',
      'vintage-bus',
      'modern-coach',
      'train-carriage',
      'car-convoy',
      'tram',
      'pedestrian-lantern',
    ]);
    const ALLOWED_CAMERAS = new Set([
      'low-wet-road-track',
      'hero-front-3q',
      'side-dolly-forest',
      'rear-tail-lights',
      'aerial-pullback',
      'window-pass-by',
    ]);

    const sanitizeHex = (raw: unknown, fallback: string): string => {
      const s = String(raw || '').trim();
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
    };
    const clampNum = (raw: unknown, min: number, max: number, fallback: number): number => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.min(max, n));
    };
    const clampInt = (raw: unknown, min: number, max: number, fallback: number): number => {
      return Math.round(clampNum(raw, min, max, fallback));
    };

    try {
      const {
        sceneTitle = '',
        narration = '',
        exactVisualSubject = '',
        projectTitle = '',
        sceneNumber = 1,
        language = 'en',
        totalScenes = 4,
      } = (req.body || {}) as {
        sceneTitle?: string;
        narration?: string;
        exactVisualSubject?: string;
        projectTitle?: string;
        sceneNumber?: number;
        language?: string;
        totalScenes?: number;
      };

      const safeTitle = String(sceneTitle || '').slice(0, 180).trim();
      const safeNarration = String(narration || '').slice(0, 1200).trim();
      const safeSubject = String(exactVisualSubject || '').slice(0, 260).trim();
      const safeProject = String(projectTitle || '').slice(0, 160).trim();
      const safeSceneNum = clampInt(sceneNumber, 1, 50, 1);
      const safeTotal = clampInt(totalScenes, 1, 50, 4);

      const defaultCameras = [
        'hero-front-3q',
        'low-wet-road-track',
        'side-dolly-forest',
        'aerial-pullback',
      ];
      const defaultCam = defaultCameras[(safeSceneNum - 1) % defaultCameras.length];

      const buildFallbackSpec = () => {
        const lower = `${safeProject} ${safeTitle} ${safeNarration} ${safeSubject}`.toLowerCase();
        const isCoast =
          /coast|shore|sea|ocean|harbor|harbour|port|malabar|kochi|calicut|kozhikode|beach|wave|sail|ship|dhow|voyage|island|fragrant|spice route|bay|lighthouse|boat|ferry|kettuvallam|തീര|തീരം|തീരത്തേക്ക്|കടൽ|തുറമുഖ|കപ്പൽ|വള്ളം|മണമുള്ള|സുഗന്ധ|കൊച്ചി|കോഴിക്കോട്|മലബാർ|തിര|കടലോരം|küste|meer|hafen|schiff|segel|strand|ozean|duft/.test(
            lower
          );
        const isPalace =
          /palace|king|queen|royal|empire|throne|history|ancient|myth|temple|fort|citadel|kingdom|warrior|crown|dynasty|kaikesi|ravana|ramayana|mahabharata|epic|heritage|castle|sanctum|battle|war|കൊട്ടാരം|രാജാവ്|രാജ്ഞി|ക്ഷേത്രം|ചരിത്രം|ഇതിഹാസം|യുദ്ധം|കൈകേസി|രാവണൻ|കുംഭകർണ്ണൻ|കോട്ട|palast|könig|königin|reich|geschichte|tempel|burg|schlacht/.test(
            lower
          );
        const isMarket =
          /market|bazaar|spice|pepper|cardamom|cinnamon|turmeric|chili|coffee|tea|cook|food|recipe|festival|shop|merchant|silk|craft|ചന്ത|സുഗന്ധവ്യഞ്ജന|കുരുമുളക്|ഏലക്ക|കറി|ഭക്ഷണം|ഉത്സവം|കച്ചവടം|വ്യാപാര|markt|gewürz|basar|handel|essen|fest/.test(
            lower
          );
        const isTech =
          /ai\b|tech|robot|cyber|future|futuristic|data|network|cloud|software|chip|digital|quantum|science|space|rocket|orbit|planet|startup|finance|stock|economy|code|algorithm|innovation|satellite|സാങ്കേതിക|റോക്കറ്റ്|ബഹിരാകാശ|കമ്പ്യൂട്ടർ|ശാസ്ത്രം|zukunft|technik|digital|wissenschaft|weltraum|daten/.test(
            lower
          );
        const isDesert =
          /desert|dune|oasis|caravan|camel|sand|arab|egypt|pyramid|silk road|sahara|മരുഭൂമി|മണൽ|ഒട്ടകം|wüste|düne|oase|karawane/.test(
            lower
          );
        const isMountain =
          /summit|peak|himalaya|everest|climb|trek|snow|glacier|alpine|ridge|mountain|മല|കൊടുമുടി|ഹിമാലയം|മഞ്ഞ്|പർവ്വതം|gipfel|berg|alpen|schnee/.test(
            lower
          );
        const isBus =
          /\bbus\b|highway|coach|road trip|express 407|motorway|ബസ്|ഹൈവേ|യാത്രാബസ്|autobahn|reisebus/.test(
            lower
          );
        const isTrain =
          /\btrain\b|railway|locomotive|metro rail|ട്രെയിൻ|തീവണ്ടി|റയിൽ|zug|bahnhof/.test(lower);
        const isCity =
          /city|urban|downtown|skyscraper|avenue|traffic|neon|tokyo|നഗരം|ടവർ|stadt|hochhaus/.test(
            lower
          );

        let environment = 'deep-forest-sanctuary';
        let heroVehicleOrSubject = 'royal-pavilion';
        let skyTopHex = '#06151c';
        let skyHorizonHex = '#1d3c3f';
        let fogHex = '#112628';
        let lampColorHex = '#ffbd69';
        let warmHighlightHex = '#ffd08f';
        let coolShadowHex = '#18324c';
        let rainIntensity = 0.25;

        if (isCoast) {
          environment = 'spice-coast-harbor';
          heroVehicleOrSubject = /boat|canoe|kettuvallam|ferry|backwater|വള്ളം|കായൽ|boot/.test(lower)
            ? 'traditional-boat'
            : 'wooden-sailing-ship';
          skyTopHex = '#071429';
          skyHorizonHex = '#2c4866';
          fogHex = '#152a40';
          rainIntensity = /storm|rain|monsoon|മഴ|sturm/.test(lower) ? 0.55 : 0.14;
        } else if (isPalace) {
          environment = 'royal-palace-courtyard';
          heroVehicleOrSubject = /chariot|battle|war|army|യുദ്ധ|രഥം/.test(lower)
            ? 'ancient-chariot'
            : 'royal-pavilion';
          skyTopHex = '#140c1f';
          skyHorizonHex = '#4a2a38';
          fogHex = '#231628';
          lampColorHex = '#ffaa44';
          coolShadowHex = '#2b1f40';
          rainIntensity = 0.1;
        } else if (isMarket) {
          environment = 'spice-market-bazaar';
          heroVehicleOrSubject = 'spice-stall';
          skyTopHex = '#0e1424';
          skyHorizonHex = '#3b2b2c';
          fogHex = '#1e1920';
          rainIntensity = 0.18;
        } else if (isTech) {
          environment = 'futuristic-skyline';
          heroVehicleOrSubject = 'futuristic-monolith';
          skyTopHex = '#040a18';
          skyHorizonHex = '#0c2748';
          fogHex = '#07162a';
          lampColorHex = '#38bdf8';
          warmHighlightHex = '#8be9fd';
          rainIntensity = 0.14;
        } else if (isDesert) {
          environment = 'desert-caravan-dunes';
          heroVehicleOrSubject = 'royal-pavilion';
          skyTopHex = '#10142a';
          skyHorizonHex = '#59342b';
          fogHex = '#2a1d1f';
          rainIntensity = 0.0;
        } else if (isMountain) {
          environment = 'mountain-summit-camp';
          heroVehicleOrSubject = 'mountain-camp';
          skyTopHex = '#081428';
          skyHorizonHex = '#2c4a6e';
          fogHex = '#1b2e47';
          rainIntensity = 0.08;
        } else if (isTrain) {
          environment = 'coastal-bridge-storm';
          heroVehicleOrSubject = 'train-carriage';
          rainIntensity = 0.5;
        } else if (isBus) {
          environment = 'rainy-highway-bus';
          heroVehicleOrSubject = /modern|luxury/.test(lower) ? 'modern-coach' : 'vintage-bus';
          rainIntensity = 0.55;
        } else if (isCity) {
          environment = 'night-city-avenue';
          heroVehicleOrSubject = 'car-convoy';
          rainIntensity = 0.35;
        }

        return {
          environment,
          timeOfDay: safeSceneNum === safeTotal ? 'dawn-mist' : 'blue-hour',
          heroVehicleOrSubject,
          instancing: { trees: 700, bushes: 1500, grassTufts: 5000 },
          weather: {
            rainIntensity,
            mistDensity: 0.44,
            puddleCoverage: 0.72,
            windStrength: 0.55,
          },
          lighting: {
            lampColorHex,
            headlightColorHex: '#fff0cc',
            tailLightHex: '#ff3b30',
            windowGlowHex: '#ffcb77',
            skyTopHex,
            skyHorizonHex,
            fogHex,
            coolShadowHex,
            warmHighlightHex,
          },
          cameraPreset: defaultCam,
          seed: 1000 + safeSceneNum * 137,
          physics: {
            verletWindStrength: 0.6,
            suspensionStiffness: 0.72,
            motionBlurStrength: isBus || isCity || isTrain ? 0.5 : 0.32,
          },
          directorNote: `9-pass ${environment.replace(/-/g, ' ')} featuring sculpted 3D ${heroVehicleOrSubject.replace(/-/g, ' ')}, Verlet physics cloth/banners/sails, planar mirror reflections, balanced bloom, volumetric rays, depth motion blur, and ACES grading.`,
        };
      };

      let parsed: Record<string, unknown> | null = null;
      let modelLabel = `Free Gemini (${PRIMARY_TEXT_MODEL})`;

      try {
        const prompt = `You are a photorealistic 3D WebGL cinematography director designing Scene ${safeSceneNum} of ${safeTotal} for a real-time 9-pass Three.js rendering engine.
Understand the narration in ANY language (English, Malayalam, German, etc.) — translate its true setting mentally before choosing!

Project: "${safeProject || 'Untitled Film'}"
Scene Title: "${safeTitle || `Scene ${safeSceneNum}`}"
Visual Subject: "${safeSubject || safeTitle}"
Narration (${String(language || 'en').slice(0, 10)}): "${safeNarration || safeTitle}"

CRITICAL RULE — MATCH THE STORY CONTENT EXACTLY:
- NEVER pick "rainy-highway-bus" or "vintage-bus" UNLESS the scene explicitly talks about a bus, coach, or highway road trip!
- Coast / fragrant shore / Malabar / ocean / harbor / port / voyage / sea trade / backwaters -> environment: "spice-coast-harbor", hero: "wooden-sailing-ship" or "traditional-boat"
- Ancient history / kings / queens / Kerala epics / mythology / palace / temple / fort -> environment: "royal-palace-courtyard", hero: "royal-pavilion" or "ancient-chariot"
- Spices / market / food / merchants / bazaar / festival / culture -> environment: "spice-market-bazaar", hero: "spice-stall"
- Technology / AI / science / finance / space / future / digital -> environment: "futuristic-skyline", hero: "futuristic-monolith"
- Nature / forest / river / Ayurveda / herbs / wildlife / jungle -> environment: "deep-forest-sanctuary", hero: "royal-pavilion" or "pedestrian-lantern"
- Desert / Silk Road / caravan / dunes / oasis -> environment: "desert-caravan-dunes", hero: "royal-pavilion"
- Mountains / trek / summit / Himalayas / climb -> environment: "mountain-summit-camp", hero: "mountain-camp"
- City streets / cars / urban commute -> environment: "night-city-avenue", hero: "car-convoy"
- Trains / railway -> environment: "coastal-bridge-storm", hero: "train-carriage"
- Bus / highway road trip ONLY -> environment: "rainy-highway-bus", hero: "vintage-bus" or "modern-coach"

The 9 fixed engine passes are:
1. Procedural instancing (palms, cypresses, pines, bushes, grass tufts)
2. Real 3D models (sculpted beveled ships, boats, palace domes, monoliths, stalls, camps, vehicles)
3. PBR textures (wood planks, carved stone, woven sails, cracked asphalt, metal + env map)
4. Verlet physics (billowing sails, silk banners, awnings, prayer flags, cables, mudflaps)
5. Planar reflections (mirrored-camera ocean waves, marble courtyards, rivers, wet roads)
6. Emissive bloom (balanced lamps, flames, lighthouse, cabin windows)
7. Volumetric light (lighthouse sweep, palace moonbeams, campfire mist, gentle headlight beams)
8. Motion blur (depth-reprojected cinematic velocity smear)
9. Colour grading (ACES tone mapping, cool shadows, warm highlights, vignette, light film grain)

Prefer moody blue-hour, rainy-dusk, dawn-mist, or night so reflections and emissive lights look rich and balanced without blowing out highlights.
Return STRICT JSON only.`;

        const aiResp = await generateWithFreeTextModel(
          (model, isFallback) => {
            modelLabel = `Free Gemini (${model})`;
            return {
              model,
              contents: prompt,
              config: {
                temperature: 0.55,
                maxOutputTokens: 820,
                responseMimeType: 'application/json',
                ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    environment: {
                      type: Type.STRING,
                      enum: Array.from(ALLOWED_ENVS),
                    },
                    timeOfDay: {
                      type: Type.STRING,
                      enum: Array.from(ALLOWED_TIMES),
                    },
                    heroVehicleOrSubject: {
                      type: Type.STRING,
                      enum: Array.from(ALLOWED_HEROES),
                    },
                    cameraPreset: {
                      type: Type.STRING,
                      enum: Array.from(ALLOWED_CAMERAS),
                    },
                    instancing: {
                      type: Type.OBJECT,
                      properties: {
                        trees: { type: Type.INTEGER },
                        bushes: { type: Type.INTEGER },
                        grassTufts: { type: Type.INTEGER },
                      },
                      required: ['trees', 'bushes', 'grassTufts'],
                    },
                    weather: {
                      type: Type.OBJECT,
                      properties: {
                        rainIntensity: { type: Type.NUMBER },
                        mistDensity: { type: Type.NUMBER },
                        puddleCoverage: { type: Type.NUMBER },
                        windStrength: { type: Type.NUMBER },
                      },
                      required: ['rainIntensity', 'mistDensity', 'puddleCoverage', 'windStrength'],
                    },
                    physics: {
                      type: Type.OBJECT,
                      properties: {
                        verletWindStrength: { type: Type.NUMBER },
                        suspensionStiffness: { type: Type.NUMBER },
                        motionBlurStrength: { type: Type.NUMBER },
                      },
                      required: ['verletWindStrength', 'suspensionStiffness', 'motionBlurStrength'],
                    },
                    lighting: {
                      type: Type.OBJECT,
                      properties: {
                        lampColorHex: { type: Type.STRING },
                        headlightColorHex: { type: Type.STRING },
                        tailLightHex: { type: Type.STRING },
                        windowGlowHex: { type: Type.STRING },
                        skyTopHex: { type: Type.STRING },
                        skyHorizonHex: { type: Type.STRING },
                        fogHex: { type: Type.STRING },
                        coolShadowHex: { type: Type.STRING },
                        warmHighlightHex: { type: Type.STRING },
                      },
                      required: [
                        'lampColorHex',
                        'headlightColorHex',
                        'tailLightHex',
                        'windowGlowHex',
                        'skyTopHex',
                        'skyHorizonHex',
                        'fogHex',
                        'coolShadowHex',
                        'warmHighlightHex',
                      ],
                    },
                    directorNote: { type: Type.STRING },
                  },
                  required: [
                    'environment',
                    'timeOfDay',
                    'heroVehicleOrSubject',
                    'cameraPreset',
                    'instancing',
                    'weather',
                    'physics',
                    'lighting',
                    'directorNote',
                  ],
                },
              },
            };
          },
          { preferFastFirst: true, primaryTimeoutMs: 14000, fallbackTimeoutMs: 12000 }
        );

        const rawText = aiResp.text?.trim() || '';
        if (rawText) {
          parsed = JSON.parse(rawText) as Record<string, unknown>;
        }
      } catch {
        modelLabel = 'Free Gemini Director (Fallback Preset)';
      }

      const fallback = buildFallbackSpec();
      const rawInst = (parsed?.instancing || {}) as Record<string, unknown>;
      const rawWeather = (parsed?.weather || {}) as Record<string, unknown>;
      const rawPhysics = (parsed?.physics || {}) as Record<string, unknown>;
      const rawLight = (parsed?.lighting || {}) as Record<string, unknown>;

      const environment = ALLOWED_ENVS.has(String(parsed?.environment || ''))
        ? String(parsed?.environment)
        : fallback.environment;
      const timeOfDay = ALLOWED_TIMES.has(String(parsed?.timeOfDay || ''))
        ? String(parsed?.timeOfDay)
        : fallback.timeOfDay;
      const heroVehicleOrSubject = ALLOWED_HEROES.has(String(parsed?.heroVehicleOrSubject || ''))
        ? String(parsed?.heroVehicleOrSubject)
        : fallback.heroVehicleOrSubject;
      const cameraPreset = ALLOWED_CAMERAS.has(String(parsed?.cameraPreset || ''))
        ? String(parsed?.cameraPreset)
        : fallback.cameraPreset;

      const spec = {
        environment,
        timeOfDay,
        heroVehicleOrSubject,
        instancing: {
          trees: clampInt(rawInst.trees, 120, 700, 700),
          bushes: clampInt(rawInst.bushes, 250, 1500, 1500),
          grassTufts: clampInt(rawInst.grassTufts, 800, 5000, 5000),
        },
        weather: {
          rainIntensity: clampNum(rawWeather.rainIntensity, 0.25, 1, fallback.weather.rainIntensity),
          mistDensity: clampNum(rawWeather.mistDensity, 0.15, 0.95, fallback.weather.mistDensity),
          puddleCoverage: clampNum(rawWeather.puddleCoverage, 0.25, 0.95, fallback.weather.puddleCoverage),
          windStrength: clampNum(rawWeather.windStrength, 0.1, 1, fallback.weather.windStrength),
        },
        physics: {
          verletWindStrength: clampNum(rawPhysics.verletWindStrength, 0.15, 1, fallback.physics.verletWindStrength),
          suspensionStiffness: clampNum(rawPhysics.suspensionStiffness, 0.25, 1, fallback.physics.suspensionStiffness),
          motionBlurStrength: clampNum(rawPhysics.motionBlurStrength, 0.1, 1, fallback.physics.motionBlurStrength),
        },
        lighting: {
          lampColorHex: sanitizeHex(rawLight.lampColorHex, fallback.lighting.lampColorHex),
          headlightColorHex: sanitizeHex(rawLight.headlightColorHex, fallback.lighting.headlightColorHex),
          tailLightHex: sanitizeHex(rawLight.tailLightHex, fallback.lighting.tailLightHex),
          windowGlowHex: sanitizeHex(rawLight.windowGlowHex, fallback.lighting.windowGlowHex),
          skyTopHex: sanitizeHex(rawLight.skyTopHex, fallback.lighting.skyTopHex),
          skyHorizonHex: sanitizeHex(rawLight.skyHorizonHex, fallback.lighting.skyHorizonHex),
          fogHex: sanitizeHex(rawLight.fogHex, fallback.lighting.fogHex),
          coolShadowHex: sanitizeHex(rawLight.coolShadowHex, fallback.lighting.coolShadowHex),
          warmHighlightHex: sanitizeHex(rawLight.warmHighlightHex, fallback.lighting.warmHighlightHex),
        },
        cameraPreset,
        seed:
          Math.abs(
            `${safeProject}:${safeSceneNum}:${environment}:${heroVehicleOrSubject}`
              .split('')
              .reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 17)
          ) % 999999,
      };

      const passSummary = [
        `1. Procedural instancing: ${spec.instancing.trees} trees, ${spec.instancing.bushes.toLocaleString()} bushes, ${spec.instancing.grassTufts.toLocaleString()} grass tufts`,
        '2. Real 3D models: sculpted beveled body, arches, interior seats, roof luggage & tubular gooseneck lamps',
        '3. PBR textures: cracked asphalt, mud splatter, rusted steel, tire tread + env map',
        '4. Verlet physics: swaying power cables, hanging mudflaps, flapping straps & suspension',
        '5. Planar reflections: mirrored-camera wet road & rain-rippled puddles',
        '6. Emissive bloom: lamps, windows & tail lights + UnrealBloomPass',
        '7. Volumetric light: depth-buffer raymarched rain & mist beams',
        '8. Motion blur: depth-reprojected velocity & radial camera smear',
        '9. Colour grading: ACES tone map, cool shadows, warm highlights, vignette & grain',
      ];

      res.json({
        cinemaWebglMedia: {
          spec,
          directorNote: String(parsed?.directorNote || fallback.directorNote).slice(0, 260),
          directorModelLabel: modelLabel,
          engineLabel: 'Three.js 9-Pass WebGL Cinema Engine',
          passSummary,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 4B: Voice Generation Agent (Free Gemini 3.8 TTS via v1beta with automatic fallback)
  router.post('/agents/generate-voice', async (req: Request, res: Response) => {
    try {
      const {
        text,
        voiceName = 'Kore',
        style = 'Clear, natural broadcast presenter',
        expressive = false,
        language = 'en',
      }: {
        text?: string;
        voiceName?: string;
        style?: string;
        expressive?: boolean;
        language?: string;
      } = req.body ?? {};

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Narration text is required for Voice Generation.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const combinedStyle = `${langMeta.ttsDirective}; ${style}`.slice(0, 180);
      const safeVoice = ALLOWED_VOICES.has(voiceName) ? voiceName : 'Kore';
      const ttsAttempts = expressive
        ? [
            { model: TTS_EXPRESSIVE_MODEL, delayAfterMs: 1200 },
            { model: TTS_LITE_MODEL, delayAfterMs: 2200 },
            { model: TTS_EXPRESSIVE_MODEL, delayAfterMs: 0 },
          ]
        : [
            { model: TTS_LITE_MODEL, delayAfterMs: 1200 },
            { model: TTS_EXPRESSIVE_MODEL, delayAfterMs: 2200 },
            { model: TTS_LITE_MODEL, delayAfterMs: 0 },
          ];

      const ttsClient = getTtsClient();
      let response;
      let modelUsed = ttsAttempts[0].model;
      let lastErr: unknown;

      for (let i = 0; i < ttsAttempts.length; i++) {
        modelUsed = ttsAttempts[i].model;
        try {
          response = await ttsClient.models.generateContent({
            model: modelUsed,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: text.trim().slice(0, 2000),
                    speechMetadata: {
                      style: combinedStyle,
                    },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: safeVoice },
                },
              },
            },
          });
          break;
        } catch (err) {
          lastErr = err;
          if (i < ttsAttempts.length - 1 && shouldFallbackModel(err)) {
            const jitter = Math.floor(Math.random() * 300);
            await new Promise((r) => setTimeout(r, ttsAttempts[i].delayAfterMs + jitter));
            continue;
          }
          throw err;
        }
      }

      if (!response) {
        throw lastErr || new Error('Voice synthesis failed.');
      }

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'Voice model returned empty audio data.' });
        return;
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      const durationSec = readWavDurationSec(wavBuffer);

      res.json({
        audioDataUrl: `data:audio/wav;base64,${base64Audio}`,
        durationSec,
        modelUsed,
        voiceName: safeVoice,
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 6: Quality Director Review Agent (Footage Continuity, Narration Pacing & Cinematography)
  router.post('/agents/quality-review', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle,
        scenes = [],
        language = 'en',
        aspectRatio = '16:9',
        videoStyle = 'realistic',
      }: {
        projectTitle?: string;
        scenes?: Array<{
          sceneNumber: number;
          title: string;
          narration: string;
          estimatedDurationSec: number;
          actualAudioDurationSec?: number;
          hasAudio?: boolean;
          mediaKind?: string;
          hasAnimatedMedia?: boolean;
          hasCharacterMedia?: boolean;
          cameraMotion?: string;
          overlayStyle?: string;
        }>;
        language?: string;
        aspectRatio?: string;
        videoStyle?: 'realistic' | 'animated' | 'character';
      } = req.body ?? {};

      if (!Array.isArray(scenes) || scenes.length === 0) {
        res.status(400).json({ error: 'No scenes provided for Quality Review.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const safeAspect = ['16:9', '9:16', '1:1', '4:5'].includes(aspectRatio) ? aspectRatio : '16:9';
      const isAnimatedMode = videoStyle === 'animated';
      const isCharacterMode = videoStyle === 'character';

      const totalWords = scenes.reduce(
        (sum, s) => sum + (s.narration?.trim().split(/\s+/).filter(Boolean).length || 0),
        0
      );
      const totalDurationSec = Number(
        scenes
          .reduce((sum, s) => sum + (s.actualAudioDurationSec || s.estimatedDurationSec || 6), 0)
          .toFixed(1)
      );
      const averageWpm =
        totalDurationSec > 0 ? Math.round((totalWords / totalDurationSec) * 60) : langMeta.wpmTarget;
      const audioReadyCount = scenes.filter((s) => s.hasAudio).length;
      const readyVisualCount = isCharacterMode
        ? scenes.filter((s) => Boolean(s.hasCharacterMedia)).length
        : isAnimatedMode
          ? scenes.filter((s) => Boolean(s.hasAnimatedMedia)).length
          : scenes.filter((s) => s.mediaKind === 'video' || s.mediaKind === 'animated-image').length;

      const visualModeLabel = isCharacterMode
        ? 'Character-Consistent Scenes (Nemotron 3 Director + Kontext/PuLID + Wan)'
        : isAnimatedMode
          ? 'Realistic 3D Animated Scenes (Wan 2.2 / 3D CGI / PBR)'
          : 'Real HD Footage / Photography';

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Perform a structured film Quality Review for this AI-directed full-screen ${isCharacterMode ? 'realistic character-consistent' : isAnimatedMode ? 'realistic 3D animated' : 'realistic cinema'} video.

Project: ${projectTitle || 'Untitled Video'}
Output Mode: ${visualModeLabel}
Output Language: ${langMeta.name} (natural target cadence ~${langMeta.wpmTarget} WPM)
Video Aspect Ratio: ${safeAspect}
Total Scenes: ${scenes.length}
Measured Duration: ${totalDurationSec}s
Measured Voiceover Pace: ${averageWpm} words per minute
Scenes with Synthesized WAV Voiceover: ${audioReadyCount}/${scenes.length}
Scenes with ${visualModeLabel}: ${readyVisualCount}/${scenes.length}

Scene Breakdown:
${scenes
  .map(
    (s) =>
      `Scene ${s.sceneNumber} (${s.title}) | Visual: ${isAnimatedMode ? (s.hasAnimatedMedia ? 'animated-2.5d' : 'missing-animation') : s.mediaKind || 'procedural'} | Camera: ${s.cameraMotion || 'dolly-in'} | Overlay: ${s.overlayStyle || 'lower-third'} | Duration: ${s.actualAudioDurationSec || s.estimatedDurationSec}s\nNarration: "${s.narration}"`
  )
  .join('\n\n')}

Evaluate exactly three checks:
1. id: "footage-continuity" (${isAnimatedMode ? `Animated Art Continuity across ${readyVisualCount}/${scenes.length} illustrated scenes` : `HD Footage Relevance & Visual Continuity across ${readyVisualCount}/${scenes.length} real media scenes`})
2. id: "narration" (Voiceover Clarity & Documentary Pacing in ${langMeta.name} at ${averageWpm} WPM)
3. id: "cinematography" (Shot Variety, Camera Movement & ${safeAspect} Composition Balance)

Also suggest up to 2 concise script polish improvements if any scene narration feels wordy or awkward — write any revisedNarration strictly in ${langMeta.name}.`,
        config: {
          systemInstruction:
            'You are a Senior Film & Documentary Quality Director. Ground your audit strictly in the actual measured metrics, footage coverage, and scene voiceover scripts provided. Be practical, honest, and concise.',
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              overallVerdict: {
                type: Type.STRING,
                enum: ['ready', 'needs-tuning'],
              },
              editorSummary: { type: Type.STRING },
              checks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: {
                      type: Type.STRING,
                      enum: ['footage-continuity', 'narration', 'cinematography'],
                    },
                    title: { type: Type.STRING },
                    status: {
                      type: Type.STRING,
                      enum: ['passed', 'attention'],
                    },
                    metricLabel: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    recommendation: { type: Type.STRING },
                  },
                  required: ['id', 'title', 'status', 'metricLabel', 'summary', 'recommendation'],
                },
              },
              suggestedScriptPolish: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sceneNumber: { type: Type.INTEGER },
                    revisedNarration: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['sceneNumber', 'revisedNarration', 'reason'],
                },
              },
            },
            required: ['overallVerdict', 'editorSummary', 'checks', 'suggestedScriptPolish'],
          },
        },
      }));

      const review = JSON.parse((response.text ?? '{}').trim());
      res.json({
        ...review,
        averageWpm,
        totalDurationSec,
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 6: FFmpeg Assembly - Produce strict Instagram/Reels/Mobile-compatible H.264 Main 4.0 + AAC-LC MP4
  router.post(
    '/video/transcode-mp4',
    express.raw({
      type: [
        'video/webm',
        'video/mp4',
        'application/octet-stream',
        'application/vnd.framecast.av-bundle',
      ],
      limit: '150mb',
    }),
    async (req: Request, res: Response) => {
      if (!checkFfmpegAvailable()) {
        res.status(501).json({ error: 'FFmpeg is unavailable on this host.' });
        return;
      }

      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length < 1024) {
        res.status(400).json({ error: 'Invalid or empty video payload for MP4 assembly.' });
        return;
      }

      const contentType = (req.headers['content-type'] || '').toLowerCase();
      const isAvBundle = contentType.includes('application/vnd.framecast.av-bundle');
      const inputExt = contentType.includes('video/mp4') || isAvBundle ? 'mp4' : 'webm';

      const tmpBase = path.resolve(os.tmpdir());
      const jobId = crypto.randomUUID();
      const inputPath = path.resolve(tmpBase, `framecast-in-${jobId}.${inputExt}`);
      const audioPath = path.resolve(tmpBase, `framecast-aud-${jobId}.wav`);
      const outputPath = path.resolve(tmpBase, `framecast-out-${jobId}.mp4`);

      if (
        !inputPath.startsWith(tmpBase + path.sep) ||
        !audioPath.startsWith(tmpBase + path.sep) ||
        !outputPath.startsWith(tmpBase + path.sep)
      ) {
        res.status(400).json({ error: 'Invalid temporary file path.' });
        return;
      }

      let hasSeparateAudio = false;

      try {
        if (isAvBundle) {
          if (rawBody.length < 16) {
            res.status(400).json({ error: 'Invalid video/audio bundle payload.' });
            return;
          }
          const videoLen = rawBody.readUInt32BE(0);
          if (videoLen < 512 || 4 + videoLen > rawBody.length) {
            res.status(400).json({ error: 'Corrupt video/audio bundle length header.' });
            return;
          }
          const videoBuf = rawBody.subarray(4, 4 + videoLen);
          const wavBuf = rawBody.subarray(4 + videoLen);
          await fs.promises.writeFile(inputPath, videoBuf);
          if (wavBuf.length > 44) {
            await fs.promises.writeFile(audioPath, wavBuf);
            hasSeparateAudio = true;
          }
        } else {
          await fs.promises.writeFile(inputPath, rawBody);
        }

        // Check whether input video already has an audio track so Instagram NEVER receives a silent/audio-less MP4
        let inputHasAudio = false;
        if (!hasSeparateAudio) {
          try {
            const probeOut = await execFileAsync(
              '/usr/bin/ffprobe',
              [
                '-v',
                'error',
                '-select_streams',
                'a',
                '-show_entries',
                'stream=codec_type',
                '-of',
                'csv=p=0',
                inputPath,
              ],
              { timeout: 10000 }
            );
            inputHasAudio = Boolean(probeOut.stdout && probeOut.stdout.trim().includes('audio'));
          } catch {
            inputHasAudio = false;
          }
        }

        // Strict Instagram Reels / Stories / Feed & Universal Mobile H.264/AAC MP4 specification:
        // - Video: H.264 Main Profile Level 4.0, 8-bit yuv420p, SAR 1:1, CFR 30fps, 2s GOP, 0 B-frames, BT.709 SDR, <= 3.5 Mbps
        // - Audio: AAC-LC (mp4a.40.2), 48 kHz, Stereo (2ch), 128 kbps (always present)
        // - Container: ISO MP4 v2 (mp42), non-fragmented, +faststart (moov atom at front)
        const ffmpegArgs: string[] = ['-y', '-i', inputPath];

        if (hasSeparateAudio) {
          ffmpegArgs.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0');
        } else if (inputHasAudio) {
          ffmpegArgs.push('-map', '0:v:0', '-map', '0:a:0');
        } else {
          ffmpegArgs.push(
            '-f',
            'lavfi',
            '-i',
            'anullsrc=channel_layout=stereo:sample_rate=48000',
            '-map',
            '0:v:0',
            '-map',
            '1:a:0'
          );
        }

        ffmpegArgs.push(
          '-c:v',
          'libx264',
          '-profile:v',
          'main',
          '-level:v',
          '4.0',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-maxrate',
          '3500k',
          '-bufsize',
          '7000k',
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
          '-keyint_min',
          '60',
          '-sc_threshold',
          '0',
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
          outputPath
        );

        await execFileAsync('/usr/bin/ffmpeg', ffmpegArgs, { timeout: 120000 });

        const mp4Buffer = await fs.promises.readFile(outputPath);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'attachment; filename="framecast-instagram-ready.mp4"');
        res.send(mp4Buffer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'FFmpeg MP4 assembly failed.';
        res.status(500).json({ error: msg });
      } finally {
        await fs.promises.unlink(inputPath).catch(() => {});
        await fs.promises.unlink(audioPath).catch(() => {});
        await fs.promises.unlink(outputPath).catch(() => {});
      }
    }
  );

  // Express JSON error boundary so clients always receive structured error messages
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const { status, message } = formatApiError(err);
    res.status(status).json({ error: message });
  });

  return router;
}

// Self-contained Express app default export for Vercel Serverless Function (/api/index.ts)
const vercelApp: Express = express();
const sharedRouter = createApiRouter();
vercelApp.use('/api', sharedRouter);
vercelApp.use('/', sharedRouter);

export default vercelApp;
