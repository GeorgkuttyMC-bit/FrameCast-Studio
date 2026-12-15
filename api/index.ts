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
      models: {
        text: PRIMARY_TEXT_MODEL,
        fallbackText: FALLBACK_TEXT_MODEL,
        tts: TTS_LITE_MODEL,
        expressiveTts: TTS_EXPRESSIVE_MODEL,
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
          cameraMotion?: string;
          overlayStyle?: string;
        }>;
        language?: string;
        aspectRatio?: string;
        videoStyle?: 'realistic' | 'animated';
      } = req.body ?? {};

      if (!Array.isArray(scenes) || scenes.length === 0) {
        res.status(400).json({ error: 'No scenes provided for Quality Review.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const safeAspect = ['16:9', '9:16', '1:1', '4:5'].includes(aspectRatio) ? aspectRatio : '16:9';
      const isAnimatedMode = videoStyle === 'animated';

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
      const readyVisualCount = isAnimatedMode
        ? scenes.filter((s) => Boolean(s.hasAnimatedMedia)).length
        : scenes.filter((s) => s.mediaKind === 'video' || s.mediaKind === 'animated-image').length;

      const visualModeLabel = isAnimatedMode
        ? 'Realistic 3D Animated Scenes (Wan 2.2 / 3D CGI / PBR)'
        : 'Real HD Footage / Photography';

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Perform a structured film Quality Review for this AI-directed full-screen ${isAnimatedMode ? 'realistic 3D animated' : 'realistic cinema'} video.

Project: ${projectTitle || 'Untitled Video'}
Output Mode: ${isAnimatedMode ? 'Realistic 3D Animated Video (Wan 2.2 / FLUX 3D CGI / Three.js 3D PBR)' : 'Realistic HD Cinema'}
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
