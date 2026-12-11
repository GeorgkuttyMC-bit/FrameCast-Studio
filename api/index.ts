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
        contents: `Direct this story into exactly ${clampedScenes} sequential full-screen cinematic video scenes backed by REALISTIC HD footage and photography (NO presenter on screen, NO VR interfaces, NO text slides).

Output Language for Voiceover Narration & Minimal Titles: ${langMeta.name} (${langMeta.nativeScriptNote})
Project Title: ${projectTitle || 'Untitled Film'}
Summary: ${summary || ''}
Key Takeaways: ${Array.isArray(keyTakeaways) ? keyTakeaways.join(' | ') : ''}
Preferred Color Grade: ${preferredColorGrade}
Preferred Overlay Style: ${preferredOverlayStyle}

Full Voiceover Script:
${presentationScript.slice(0, 12000)}

Cinematography Rules:
- Write every scene's title, spoken narration, visual.headline, visual.subheadline, visual.kicker, and visual.captionHighlight strictly in ${langMeta.name}.
- Keep each scene's narration rhythmic and documentary-grade (${langKey === 'ml' ? '14 to 28' : '18 to 36'} words per scene).
- CRITICAL: Keep visual.videoSearchQuery, visual.secondaryShotQuery, and visual.fallbackVideoQuery strictly in concrete, real-world ENGLISH photography/video nouns so free HD public-domain video & photo search finds breathtaking realistic scenes!
  - visual.videoSearchQuery: 2 to 3 vivid real-world English visual nouns for the primary HD footage (e.g., "solar power farm", "wind turbine ocean", "earth orbit space", "kerala houseboat backwaters", "city skyline sunset", "tea plantation hills"). NEVER use abstract words like "efficiency", "strategy", "workflow", or "synergy"!
  - visual.secondaryShotQuery: a DIFFERENT complementary 2 to 3 word real-world English visual query for the mid-scene montage cut (e.g., "electric train city", "astronaut space station", "tropical waterfall forest").
  - visual.fallbackVideoQuery: broader 1 to 2 word concrete English visual fallback (e.g., "solar energy", "nature landscape", "city night", "space earth").
  - visual.shotPrompt: 1-sentence director's cinematography note describing lighting, lens, and motion.
  - visual.cameraMotion: vary across scenes ('dolly-in', 'pan-right', 'pan-left', 'crane-up', 'orbit-zoom').
  - visual.overlayStyle: use '${preferredOverlayStyle}' primarily (scene 1 may use 'title-card' if appropriate, and 1 scene with a strong stat may use 'metric-callout').
  - visual.colorGrade: honor '${preferredColorGrade}' (or subtly match the scene's mood from 'cinematic-teal', 'warm-documentary', 'editorial-clean', 'natural-emerald', 'nocturne-gold').
  - Keep visual.headline short (3 to 6 words in ${langMeta.name}).`,
        config: {
          systemInstruction:
            `You are an award-winning Documentary Film Director & Cinematographer. Output strict JSON for full-screen realistic AI-directed videos in ${langMeta.name}, using concrete English visual search terms for real HD footage scouting.`,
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
                        videoSearchQuery: { type: Type.STRING },
                        secondaryShotQuery: { type: Type.STRING },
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
                        'videoSearchQuery',
                        'secondaryShotQuery',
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

  // Stage 4A: Realistic HD Video & Photography Scout Agent
  // Searches free public-domain HD sources: Wikimedia Commons CC0 Videos, NASA HD Media Library,
  // and Wikimedia High-Res Editorial Photography (with secondary montage cut shot!).
  router.post('/agents/generate-broll', async (req: Request, res: Response) => {
    try {
      const {
        videoSearchQuery = '',
        secondaryShotQuery = '',
        fallbackVideoQuery = '',
        sceneTitle = 'Cinematic Footage',
        sceneIndex = 0,
      }: {
        videoSearchQuery?: string;
        secondaryShotQuery?: string;
        fallbackVideoQuery?: string;
        sceneTitle?: string;
        sceneIndex?: number;
      } = req.body ?? {};

      const sanitizeQuery = (raw: string) =>
        String(raw || '')
          .replace(/[^a-zA-Z0-9\s-]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);

      const primaryQueries = [
        sanitizeQuery(videoSearchQuery),
        sanitizeQuery(fallbackVideoQuery),
        sanitizeQuery(sceneTitle),
      ].filter((q) => q.length > 1);

      const secondaryQueries = [
        sanitizeQuery(secondaryShotQuery),
        sanitizeQuery(fallbackVideoQuery),
        sanitizeQuery(videoSearchQuery),
      ].filter((q) => q.length > 1);

      const isAllowedMediaUrl = (u?: string): u is string =>
        typeof u === 'string' &&
        (u.startsWith('https://upload.wikimedia.org/') ||
          u.startsWith('https://thumb.wikimedia.org/') ||
          u.startsWith('https://images-assets.nasa.gov/'));

      const isNonPhotoTitle = (title: string): boolean =>
        /\b(logo|icon|map|diagram|chart|flag|coat of arms|emblem|seal|signature|poster|stamp|svg|graph|plan|blueprint|schematic|screenshot)\b/i.test(
          title
        );

      const searchWikiVideos = async (q: string) => {
        const apiUrl = new URL('https://commons.wikimedia.org/w/api.php');
        apiUrl.searchParams.set('action', 'query');
        apiUrl.searchParams.set('generator', 'search');
        apiUrl.searchParams.set('gsrnamespace', '6');
        apiUrl.searchParams.set('gsrsearch', `filetype:video ${q}`);
        apiUrl.searchParams.set('gsrlimit', '8');
        apiUrl.searchParams.set('prop', 'videoinfo');
        apiUrl.searchParams.set('viprop', 'url|mime|size|derivatives|thumburl');
        apiUrl.searchParams.set('iiurlwidth', '1280');
        apiUrl.searchParams.set('format', 'json');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/2.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return null;
        const json = (await r.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                title?: string;
                videoinfo?: Array<{
                  url?: string;
                  mime?: string;
                  size?: number;
                  thumburl?: string;
                  derivatives?: Array<{ src?: string; type?: string; shortside?: number }>;
                }>;
              }
            >;
          };
        };

        const pages = Object.values(json.query?.pages || {});
        if (pages.length === 0) return null;

        for (let offset = 0; offset < pages.length; offset++) {
          const page = pages[(offset + Number(sceneIndex || 0)) % pages.length];
          const rawTitle = page.title || sceneTitle;
          if (isNonPhotoTitle(rawTitle)) continue;
          const info = page.videoinfo?.[0];
          if (!info) continue;

          const derivs = Array.isArray(info.derivatives) ? info.derivatives : [];
          const pickDeriv =
            derivs.find(
              (d) =>
                isAllowedMediaUrl(d.src) &&
                d.src.includes('.720p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            ) ||
            derivs.find(
              (d) =>
                isAllowedMediaUrl(d.src) &&
                d.src.includes('.1080p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            ) ||
            derivs.find(
              (d) =>
                isAllowedMediaUrl(d.src) &&
                d.src.includes('.480p.') &&
                (d.type?.includes('webm') || d.type?.includes('mp4'))
            ) ||
            derivs.find(
              (d) =>
                isAllowedMediaUrl(d.src) &&
                (d.type?.includes('vp9') || d.type?.includes('webm'))
            );

          const rawVideo =
            isAllowedMediaUrl(info.url) &&
            (info.mime === 'video/webm' || info.mime === 'video/mp4') &&
            (info.size || 0) < 32_000_000
              ? info.url.split('?')[0]
              : undefined;

          const videoUrl = pickDeriv?.src || rawVideo;
          if (videoUrl && isAllowedMediaUrl(videoUrl)) {
            const cleanTitle = rawTitle
              .replace(/^File:/i, '')
              .replace(/\.[^.]+$/, '')
              .replace(/_/g, ' ')
              .slice(0, 72);
            return {
              mediaKind: 'video' as const,
              videoUrl,
              posterUrl: isAllowedMediaUrl(info.thumburl) ? info.thumburl : undefined,
              title: cleanTitle,
              sourceLabel: 'Wikimedia CC0 HD Video',
              searchQueryUsed: q,
            };
          }
        }
        return null;
      };

      const searchNasaPhoto = async (q: string) => {
        const apiUrl = new URL('https://images-api.nasa.gov/search');
        apiUrl.searchParams.set('q', q);
        apiUrl.searchParams.set('media_type', 'image');
        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/2.0' },
          signal: AbortSignal.timeout(5500),
        });
        if (!r.ok) return null;
        const json = (await r.json()) as {
          collection?: {
            items?: Array<{
              data?: Array<{ title?: string }>;
              links?: Array<{ href?: string; rel?: string }>;
            }>;
          };
        };
        const items = json.collection?.items || [];
        for (let offset = 0; offset < Math.min(items.length, 6); offset++) {
          const item = items[(offset + Number(sceneIndex || 0)) % items.length];
          const href = item.links?.find((l) => l.rel === 'preview')?.href;
          if (href && isAllowedMediaUrl(href)) {
            return {
              mediaKind: 'animated-image' as const,
              imageUrl: href,
              title: (item.data?.[0]?.title || sceneTitle).slice(0, 72),
              sourceLabel: 'NASA Public Domain Cinema',
              searchQueryUsed: q,
            };
          }
        }
        return null;
      };

      const searchWikiPhotos = async (q: string, skipUrl?: string) => {
        const apiUrl = new URL('https://commons.wikimedia.org/w/api.php');
        apiUrl.searchParams.set('action', 'query');
        apiUrl.searchParams.set('generator', 'search');
        apiUrl.searchParams.set('gsrnamespace', '6');
        apiUrl.searchParams.set('gsrsearch', `filetype:bitmap ${q}`);
        apiUrl.searchParams.set('gsrlimit', '10');
        apiUrl.searchParams.set('prop', 'imageinfo');
        apiUrl.searchParams.set('iiprop', 'url|mime|size|dimensions');
        apiUrl.searchParams.set('iiurlwidth', '1600');
        apiUrl.searchParams.set('format', 'json');

        const r = await fetch(apiUrl.toString(), {
          headers: { 'User-Agent': 'FrameCastStudio/2.0 (https://framecast.studio)' },
          signal: AbortSignal.timeout(6500),
        });
        if (!r.ok) return null;
        const json = (await r.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                title?: string;
                imageinfo?: Array<{
                  thumburl?: string;
                  url?: string;
                  mime?: string;
                  width?: number;
                  height?: number;
                }>;
              }
            >;
          };
        };

        const pages = Object.values(json.query?.pages || {});
        for (let offset = 0; offset < pages.length; offset++) {
          const page = pages[(offset + Number(sceneIndex || 0)) % pages.length];
          const rawTitle = page.title || sceneTitle;
          if (isNonPhotoTitle(rawTitle)) continue;
          const info = page.imageinfo?.[0];
          if (!info) continue;
          const imgUrl = info.thumburl || info.url;
          const minW = info.width || 900;
          if (
            imgUrl &&
            imgUrl !== skipUrl &&
            minW >= 720 &&
            isAllowedMediaUrl(imgUrl) &&
            (info.mime === 'image/jpeg' || info.mime === 'image/webp' || info.mime === 'image/png')
          ) {
            const cleanTitle = rawTitle
              .replace(/^File:/i, '')
              .replace(/\.[^.]+$/, '')
              .replace(/_/g, ' ')
              .slice(0, 72);
            return {
              mediaKind: 'animated-image' as const,
              imageUrl: imgUrl,
              title: cleanTitle,
              sourceLabel: 'Wikimedia HD Photography',
              searchQueryUsed: q,
            };
          }
        }
        return null;
      };

      // Step 1: Scout Primary Realistic HD Video (Wikimedia CC0 Video)
      let primaryResult: {
        mediaKind: 'video' | 'animated-image' | 'procedural';
        videoUrl?: string;
        imageUrl?: string;
        secondaryImageUrl?: string;
        posterUrl?: string;
        title: string;
        sourceLabel: string;
        searchQueryUsed: string;
      } | null = null;

      for (const q of primaryQueries) {
        try {
          const foundVideo = await searchWikiVideos(q);
          if (foundVideo) {
            primaryResult = foundVideo;
            break;
          }
        } catch {
          // Try next query
        }
      }

      // Step 2: If no live video matched, scout High-Res Realistic Photography (Wikimedia 1600px -> NASA)
      if (!primaryResult) {
        for (const q of primaryQueries) {
          try {
            const foundPhoto = await searchWikiPhotos(q);
            if (foundPhoto) {
              primaryResult = foundPhoto;
              break;
            }
          } catch {
            // Try next
          }
        }
      }

      if (!primaryResult && primaryQueries[0]) {
        try {
          const nasaPhoto = await searchNasaPhoto(primaryQueries[0]);
          if (nasaPhoto) {
            primaryResult = nasaPhoto;
          }
        } catch {
          // Safe fallback
        }
      }

      // Step 3: Scout a complementary Secondary Shot (for smooth documentary mid-scene montage crossfades!)
      let secondaryImageUrl: string | undefined;
      for (const sq of secondaryQueries) {
        try {
          const secPhoto = await searchWikiPhotos(sq, primaryResult?.imageUrl);
          if (secPhoto?.imageUrl) {
            secondaryImageUrl = secPhoto.imageUrl;
            break;
          }
        } catch {
          // Continue
        }
      }

      if (primaryResult) {
        res.json({
          bRollMedia: {
            ...primaryResult,
            secondaryImageUrl,
          },
        });
        return;
      }

      res.json({
        bRollMedia: {
          mediaKind: 'procedural',
          title: sceneTitle,
          sourceLabel: 'Cinematic Motion Engine',
          searchQueryUsed: primaryQueries[0] || sceneTitle,
          secondaryImageUrl,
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
          cameraMotion?: string;
          overlayStyle?: string;
        }>;
        language?: string;
        aspectRatio?: string;
      } = req.body ?? {};

      if (!Array.isArray(scenes) || scenes.length === 0) {
        res.status(400).json({ error: 'No scenes provided for Quality Review.' });
        return;
      }

      const langKey = resolveLanguage(language);
      const langMeta = LANGUAGE_META[langKey];
      const safeAspect = ['16:9', '9:16', '1:1', '4:5'].includes(aspectRatio) ? aspectRatio : '16:9';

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
      const realFootageCount = scenes.filter(
        (s) => s.mediaKind === 'video' || s.mediaKind === 'animated-image'
      ).length;

      const response = await generateWithFreeTextModel((model, isFallback) => ({
        model,
        contents: `Perform a structured film Quality Review for this AI-directed full-screen cinema video.

Project: ${projectTitle || 'Untitled Video'}
Output Language: ${langMeta.name} (natural target cadence ~${langMeta.wpmTarget} WPM)
Video Aspect Ratio: ${safeAspect}
Total Scenes: ${scenes.length}
Measured Duration: ${totalDurationSec}s
Measured Voiceover Pace: ${averageWpm} words per minute
Scenes with Synthesized WAV Voiceover: ${audioReadyCount}/${scenes.length}
Scenes with Real HD Footage / Photography: ${realFootageCount}/${scenes.length}

Scene Breakdown:
${scenes
  .map(
    (s) =>
      `Scene ${s.sceneNumber} (${s.title}) | Footage: ${s.mediaKind || 'video'} | Camera: ${s.cameraMotion || 'dolly-in'} | Overlay: ${s.overlayStyle || 'lower-third'} | Duration: ${s.actualAudioDurationSec || s.estimatedDurationSec}s\nNarration: "${s.narration}"`
  )
  .join('\n\n')}

Evaluate exactly three checks:
1. id: "footage-continuity" (HD Footage Relevance & Visual Continuity across ${realFootageCount}/${scenes.length} real media scenes)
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
