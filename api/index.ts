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
export const FALLBACK_TEXT_MODEL = 'gemini-3.1-flash-lite';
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
    msg.includes('500') ||
    msg.includes('404') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED')
  );
}

/**
 * Runs a free-tier text/vision Gemini request with exponential backoff across
 * gemini-4-hydrogen and gemini-3.1-flash-lite so temporary 503 demand spikes
 * recover automatically without failing the workflow.
 */
async function generateWithFreeTextModel(
  buildParams: (model: string, isFallback: boolean) => Parameters<GoogleGenAI['models']['generateContent']>[0]
) {
  const ai = getAiClient();
  const attempts: Array<{ model: string; isFallback: boolean; delayAfterMs: number }> = [
    { model: PRIMARY_TEXT_MODEL, isFallback: false, delayAfterMs: 1200 },
    { model: FALLBACK_TEXT_MODEL, isFallback: true, delayAfterMs: 2400 },
    { model: PRIMARY_TEXT_MODEL, isFallback: false, delayAfterMs: 3600 },
    { model: FALLBACK_TEXT_MODEL, isFallback: true, delayAfterMs: 0 },
  ];

  let lastError: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const { model, isFallback, delayAfterMs } = attempts[i];
    try {
      return await ai.models.generateContent(buildParams(model, isFallback));
    } catch (err) {
      lastError = err;
      if (i < attempts.length - 1 && shouldFallbackModel(err)) {
        const jitter = Math.floor(Math.random() * 350);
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
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || clean.toLowerCase().includes('high demand')) {
    return {
      status: 503,
      message:
        'Free Gemini models are temporarily experiencing a high-demand spike (503). Your video is still ready—click Retry Quality Review in a few seconds.',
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

  // If a serverless host (e.g. Vercel) pre-parsed JSON into req.body, mark _body so express.json skips re-reading the stream
  router.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      (req as Request & { _body?: boolean })._body = true;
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
          const pdfResp = await generateWithFreeTextModel((model, isFallback) => ({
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
                  text: 'Extract all meaningful text, headings, key numbers, and main concepts from this PDF document verbatim in clean plain text suitable for preparing a presenter video script.',
                },
              ],
            },
            config: isFallback
              ? undefined
              : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
          }));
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
        const urlResp = await generateWithFreeTextModel((model, isFallback) => ({
          model,
          contents: `Read the web page at ${cleanUrl} and extract the main topic, key facts, statistics, and structured talking points in clean plain text.`,
          config: {
            tools: [{ urlContext: {} }],
            ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          },
        }));
        if (urlResp.text) {
          segments.push(`Web Source (${cleanUrl}):\n${urlResp.text.trim()}`);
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

  // Stage 2: Content Processing Agent - Gemini Analysis, Summary & Presentation Script
  router.post('/agents/analyze-and-script', async (req: Request, res: Response) => {
    try {
      const {
        extractedText,
        targetDurationSec = 45,
        tone = 'Clear executive briefing',
        audience = 'General professional audience',
      }: {
        extractedText?: string;
        targetDurationSec?: number;
        tone?: string;
        audience?: string;
      } = req.body ?? {};

      if (!extractedText || typeof extractedText !== 'string' || !extractedText.trim()) {
        res.status(400).json({ error: 'Missing extractedText for Content Processing Agent.' });
        return;
      }

      const clampedDuration = Math.min(120, Math.max(20, Number(targetDurationSec) || 45));
      const targetWords = Math.round((clampedDuration / 60) * 145);

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Analyze the following source material and produce a concise executive summary plus a spoken presenter video script.

Target video length: ~${clampedDuration} seconds (~${targetWords} spoken words total).
Target tone: ${tone}
Target audience: ${audience}

Source material:
${extractedText.slice(0, 24000)}`,
        config: {
          systemInstruction:
            'You are a senior broadcast scriptwriter and content strategist. Write natural, engaging spoken narration meant to be delivered on camera by a talking presenter. Avoid stage brackets, markdown symbols, or robotic jargon in the spoken script.',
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

  // Stage 3: Storyboard Agent & Visual Asset Agent
  router.post('/agents/storyboard', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle,
        summary,
        presentationScript,
        keyTakeaways = [],
        sceneCount = 4,
        preferredFraming = 'split',
      }: {
        projectTitle?: string;
        summary?: string;
        presentationScript?: string;
        keyTakeaways?: string[];
        sceneCount?: number;
        preferredFraming?: 'split' | 'pip' | 'full';
      } = req.body ?? {};

      if (!presentationScript || typeof presentationScript !== 'string') {
        res.status(400).json({ error: 'Missing presentationScript for Storyboard Agent.' });
        return;
      }

      const clampedScenes = Math.min(6, Math.max(3, Number(sceneCount) || 4));

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Break this presentation into exactly ${clampedScenes} sequential video scenes and design a distinct visual asset (slide, data chart, architecture diagram, timeline, comparison, or editorial spotlight) for every scene.

Project Title: ${projectTitle || 'Untitled Presentation'}
Summary: ${summary || ''}
Key Takeaways: ${Array.isArray(keyTakeaways) ? keyTakeaways.join(' | ') : ''}
Default Framing Preference: ${preferredFraming}

Full Presentation Script:
${presentationScript.slice(0, 12000)}

Rules:
- Keep every scene's spoken narration concise (18 to 38 words per scene) so voice synthesis and lip-sync feel punchy and rhythmic.
- Vary visual.kind across scenes so the video feels visually dynamic (do not repeat the same visual kind back-to-back).
- Populate visual.chartData (3-5 items with numeric values) when kind is 'data-chart', visual.flowNodes (3-4 steps) when kind is 'architecture-flow' or 'timeline-roadmap', and visual.bullets (3 short items) + visual.metrics (2 concise items) for slides and comparisons.
- Use clean editorial hex accents like #3B82F6, #10B981, #F59E0B, #38BDF8, or #6366F1.`,
        config: {
          systemInstruction:
            'You are an AI Storyboard & Motion-Graphics Director. Output strict JSON describing synchronized narration scenes and HD visual slide/B-roll layouts.',
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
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
                    framing: {
                      type: Type.STRING,
                      enum: ['split', 'pip', 'full'],
                    },
                    estimatedDurationSec: { type: Type.NUMBER },
                    visual: {
                      type: Type.OBJECT,
                      properties: {
                        kind: {
                          type: Type.STRING,
                          enum: [
                            'slide-bullets',
                            'data-chart',
                            'architecture-flow',
                            'timeline-roadmap',
                            'comparison-grid',
                            'editorial-quote',
                          ],
                        },
                        kicker: { type: Type.STRING },
                        headline: { type: Type.STRING },
                        subheadline: { type: Type.STRING },
                        accentHex: { type: Type.STRING },
                        backgroundMood: {
                          type: Type.STRING,
                          enum: ['midnight', 'slate', 'cobalt', 'emerald', 'warm-graphite'],
                        },
                        bullets: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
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
                        chartData: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              label: { type: Type.STRING },
                              value: { type: Type.NUMBER },
                              unit: { type: Type.STRING },
                            },
                            required: ['label', 'value'],
                          },
                        },
                        flowNodes: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              title: { type: Type.STRING },
                              subtitle: { type: Type.STRING },
                            },
                            required: ['title', 'subtitle'],
                          },
                        },
                        bRollMotion: {
                          type: Type.STRING,
                          enum: ['pan-zoom', 'parallax-grid', 'pulse-flow', 'rise-bars'],
                        },
                        captionHighlight: { type: Type.STRING },
                      },
                      required: [
                        'kind',
                        'kicker',
                        'headline',
                        'subheadline',
                        'accentHex',
                        'backgroundMood',
                        'bullets',
                        'metrics',
                        'chartData',
                        'flowNodes',
                        'bRollMotion',
                        'captionHighlight',
                      ],
                    },
                  },
                  required: [
                    'sceneNumber',
                    'title',
                    'narration',
                    'emotion',
                    'framing',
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

  // Stage 4A: Presenter Face Landmark Vision Agent (Free Gemini Vision)
  router.post('/agents/analyze-face', async (req: Request, res: Response) => {
    try {
      const {
        imageDataUrl,
        localAssetPath,
      }: {
        imageDataUrl?: string;
        localAssetPath?: string;
      } = req.body ?? {};

      let mimeType = 'image/jpeg';
      let base64 = '';

      if (typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/')) {
        const parsed = parseDataUrl(imageDataUrl);
        if (!parsed) {
          res.status(400).json({ error: 'Invalid face image data URL.' });
          return;
        }
        mimeType = parsed.mimeType;
        base64 = parsed.base64;
      } else if (
        typeof localAssetPath === 'string' &&
        localAssetPath.startsWith('/src/assets/images/')
      ) {
        const target = resolveSafePresetImage(localAssetPath);
        if (!target) {
          res.status(400).json({ error: 'Invalid preset presenter image path.' });
          return;
        }
        base64 = fs.readFileSync(target).toString('base64');
        mimeType = target.endsWith('.png') ? 'image/png' : 'image/jpeg';
      } else {
        res.status(400).json({ error: 'Provide a presenter face image.' });
        return;
      }

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64,
              },
            },
            {
              text: `Locate the presenter's facial landmarks in this portrait image using normalized coordinates where x=0 is the left edge, x=1 is the right edge, y=0 is the top edge, and y=1 is the bottom edge of the full image.
Be extremely accurate on mouthCenter (exact center where upper and lower lips meet), mouthWidth (width from left mouth corner to right mouth corner), upperLipY, lowerLipY, chinY (bottom edge of chin), leftEye (viewer's left eye center & bounding width/height), rightEye (viewer's right eye center & width/height), and sampled natural hex colors for skinToneHex, lipToneHex, shadowToneHex (darker skin shadow), and backgroundToneHex.`,
            },
          ],
        },
        config: {
          ...(isFallback ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              faceDetected: { type: Type.BOOLEAN },
              confidence: { type: Type.NUMBER },
              faceBox: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width', 'height'],
              },
              leftEye: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width', 'height'],
              },
              rightEye: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width', 'height'],
              },
              leftEyebrow: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width'],
              },
              rightEyebrow: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width'],
              },
              mouthCenter: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                },
                required: ['x', 'y'],
              },
              mouthWidth: { type: Type.NUMBER },
              mouthHeight: { type: Type.NUMBER },
              upperLipY: { type: Type.NUMBER },
              lowerLipY: { type: Type.NUMBER },
              chinY: { type: Type.NUMBER },
              skinToneHex: { type: Type.STRING },
              lipToneHex: { type: Type.STRING },
              shadowToneHex: { type: Type.STRING },
              backgroundToneHex: { type: Type.STRING },
              presenterStyleNote: { type: Type.STRING },
            },
            required: [
              'faceDetected',
              'confidence',
              'faceBox',
              'leftEye',
              'rightEye',
              'leftEyebrow',
              'rightEyebrow',
              'mouthCenter',
              'mouthWidth',
              'mouthHeight',
              'upperLipY',
              'lowerLipY',
              'chinY',
              'skinToneHex',
              'lipToneHex',
              'shadowToneHex',
              'backgroundToneHex',
              'presenterStyleNote',
            ],
          },
        },
      }));

      const landmarks = JSON.parse((response.text ?? '{}').trim());
      res.json({ landmarks });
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
      }: {
        text?: string;
        voiceName?: string;
        style?: string;
        expressive?: boolean;
      } = req.body ?? {};

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Narration text is required for Voice Generation.' });
        return;
      }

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
                      style: style.slice(0, 140),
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

  // Stage 5: Quality Review Agent (Gemini Validation: Lip Sync, Narration, Visual Quality)
  router.post('/agents/quality-review', async (req: Request, res: Response) => {
    try {
      const {
        projectTitle,
        scenes = [],
        faceLandmarks,
      }: {
        projectTitle?: string;
        scenes?: Array<{
          sceneNumber: number;
          title: string;
          narration: string;
          framing: string;
          estimatedDurationSec: number;
          actualAudioDurationSec?: number;
          hasAudio?: boolean;
          visualKind?: string;
        }>;
        faceLandmarks?: {
          faceDetected?: boolean;
          confidence?: number;
          presenterStyleNote?: string;
        };
      } = req.body ?? {};

      if (!Array.isArray(scenes) || scenes.length === 0) {
        res.status(400).json({ error: 'No scenes provided for Quality Review.' });
        return;
      }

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
        totalDurationSec > 0 ? Math.round((totalWords / totalDurationSec) * 60) : 140;
      const audioReadyCount = scenes.filter((s) => s.hasAudio).length;

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Perform a structured broadcast Quality Review for this generated talking-presenter video.

Project: ${projectTitle || 'Untitled Video'}
Total Scenes: ${scenes.length}
Measured Duration: ${totalDurationSec}s
Measured Speaking Pace: ${averageWpm} words per minute
Scenes with Synthesized WAV Audio: ${audioReadyCount}/${scenes.length}
Face Landmark Tracking: detected=${Boolean(faceLandmarks?.faceDetected)}, confidence=${faceLandmarks?.confidence ?? 0.92}

Scene Breakdown:
${scenes
  .map(
    (s) =>
      `Scene ${s.sceneNumber} (${s.title}) | Framing: ${s.framing} | Visual: ${s.visualKind || 'slide'} | Duration: ${s.actualAudioDurationSec || s.estimatedDurationSec}s\nNarration: "${s.narration}"`
  )
  .join('\n\n')}

Evaluate exactly three checks:
1. id: "lip-sync" (Lip Sync & Facial Landmark Alignment)
2. id: "narration" (Narration Clarity & Pacing at ${averageWpm} WPM)
3. id: "visual-quality" (Visual Variety, Framing Contrast & Slide Density)

Also suggest up to 2 concise script polish improvements if any scene narration feels wordy or awkward.`,
        config: {
          systemInstruction:
            'You are a broadcast Video Quality Review Agent. Ground your audit strictly in the actual measured metrics and scene scripts provided. Be practical, honest, and concise.',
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
                      enum: ['lip-sync', 'narration', 'visual-quality'],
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

  // Stage 6: FFmpeg Assembly - Convert recorded WebM stream into universal H.264/AAC MP4
  router.post(
    '/video/transcode-mp4',
    express.raw({
      type: ['video/webm', 'video/mp4', 'application/octet-stream'],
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

      const tmpBase = path.resolve(os.tmpdir());
      const jobId = crypto.randomUUID();
      const inputPath = path.resolve(tmpBase, `framecast-in-${jobId}.webm`);
      const outputPath = path.resolve(tmpBase, `framecast-out-${jobId}.mp4`);

      if (
        !inputPath.startsWith(tmpBase + path.sep) ||
        !outputPath.startsWith(tmpBase + path.sep)
      ) {
        res.status(400).json({ error: 'Invalid temporary file path.' });
        return;
      }

      try {
        await fs.promises.writeFile(inputPath, rawBody);
        await execFileAsync(
          '/usr/bin/ffmpeg',
          [
            '-y',
            '-i',
            inputPath,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { timeout: 120000 }
        );

        const mp4Buffer = await fs.promises.readFile(outputPath);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'attachment; filename="framecast-presenter-video.mp4"');
        res.send(mp4Buffer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'FFmpeg MP4 assembly failed.';
        res.status(500).json({ error: msg });
      } finally {
        await fs.promises.unlink(inputPath).catch(() => {});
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
