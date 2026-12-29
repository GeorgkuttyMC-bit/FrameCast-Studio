import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { ExportAndReviewPanel } from './components/ExportAndReviewPanel';
import { PipelineBoard } from './components/PipelineBoard';
import { StoryboardEditor } from './components/StoryboardEditor';
import { StudioComposerPanel } from './components/StudioComposerPanel';
import { TopBar } from './components/TopBar';
import { VideoMonitor } from './components/VideoMonitor';
import { SAMPLE_BRIEFS, VOICE_OPTIONS } from './data/presets';
import {
  ExportedVideoResult,
  exportFullVideo,
  ExportProgress,
} from './engine/videoComposer';
import {
  AgentStageId,
  AgentStageState,
  AnimatedSceneAsset,
  AttachedCharacterRef,
  BRollMediaAsset,
  CameraMotionType,
  CharacterBible,
  CharacterSceneAsset,
  CinemaColorGrade,
  CinemaOverlayStyle,
  CinemaWebglSceneAsset,
  ContentAnalysisResult,
  getVideoDimensions,
  HumanActorCastBible,
  HumanActorSceneAsset,
  isAnimatedSceneReady,
  isCharacterSceneReady,
  isCinemaWebglSceneReady,
  isHumanActorSceneReady,
  QualityCheckItem,
  QualityReviewResult,
  SavedProjectSummary,
  StoryboardScene,
  VideoAspectRatio,
  VideoLanguage,
  VideoOutputStyle,
  VoicePersona,
  WorkspaceTab,
} from './types/studio';

const INITIAL_STAGES: AgentStageState[] = [
  {
    id: 'content-extract',
    label: '1. Content Extractor',
    agentGroup: 'Content Processing Agent',
    modelLabel: 'PDF / DOCX / PPTX / URL',
    status: 'idle',
    detail: 'Waiting for source brief, document upload, or public article URL.',
  },
  {
    id: 'content-analysis',
    label: '2. Narrative & Script Director',
    agentGroup: 'Scriptwriter Agent',
    modelLabel: 'gemini-4-hydrogen',
    status: 'idle',
    detail: 'Distills key ideas and writes a vivid documentary voiceover script.',
  },
  {
    id: 'storyboard',
    label: '3. Cinematography Director',
    agentGroup: 'Shot List Agent',
    modelLabel: 'gemini-4-hydrogen (Medium Thinking)',
    status: 'idle',
    detail: 'Extracts exact real-world subjects & 3 visual shot queries per scene.',
  },
  {
    id: 'visual-assets',
    label: '4A. AI Visual Curator Agent',
    agentGroup: 'Exact-Match HD Media Scout',
    modelLabel: 'gemini-3.5-flash-lite + Wikipedia / Openverse / Wikimedia / NASA',
    status: 'idle',
    detail: 'Curates 3 verified, on-topic HD shots per scene matching your exact input.',
  },
  {
    id: 'voice-tts',
    label: '4B. Voiceover Narration Agent',
    agentGroup: 'Multilingual TTS Engine',
    modelLabel: 'gemini-3.8-flash-lite-tts',
    status: 'idle',
    detail: 'Synthesizes 24kHz WAV documentary narration audio for each scene.',
  },
  {
    id: 'video-composer',
    label: '5. Cinema Video Composer',
    agentGroup: 'Assembly & Color Grading',
    modelLabel: 'HD Canvas + FFmpeg H.264',
    status: 'idle',
    detail: 'Composites dual-shot crossfades, camera motion, color grade, captions & audio.',
  },
  {
    id: 'quality-review',
    label: '6. Quality Director Review',
    agentGroup: 'Gemini Cinema Audit',
    modelLabel: 'gemini-4-hydrogen',
    status: 'idle',
    detail: 'Audits footage continuity, narration pace (WPM), and cinema composition.',
  },
];

const RECENT_STORAGE_KEY = 'framecast_recent_cinema_runs_v2';

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  let lastResp: Response | null = null;
  let lastText = '';

  // Automatically retry once on transient gateway 502/503/504 spikes or cold starts
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await resp.text();
    lastResp = resp;
    lastText = text;

    if (resp.ok) {
      return (text ? JSON.parse(text) : {}) as T;
    }

    if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1200));
      continue;
    }
    break;
  }

  const resp = lastResp!;
  let data: Record<string, unknown> = {};
  try {
    data = lastText ? (JSON.parse(lastText) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (typeof data.error === 'string' && data.error.trim()) {
    throw new Error(data.error);
  }
  if (resp.status === 504) {
    throw new Error(
      `Request to ${url} timed out (504). Try a shorter input or click Generate Video again.`
    );
  }
  if (resp.status === 502 || resp.status === 503) {
    throw new Error(
      `The server is temporarily busy (${resp.status}) for ${url}. Please wait a moment and try again.`
    );
  }
  if (resp.status === 404) {
    throw new Error(
      `API route ${url} returned 404. Verify api/index.ts is deployed and GEMINI_API_KEY is configured.`
    );
  }
  if (resp.status >= 500) {
    throw new Error(
      `Server returned ${resp.status} for ${url}. Verify GEMINI_API_KEY is configured in your environment variables.`
    );
  }
  throw new Error(`Request failed (${resp.status})`);
}

export default function App() {
  const [activeSection, setActiveSection] = useState<WorkspaceTab>('studio');
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);

  // Cinema format, look & voiceover state
  const [videoStyle, setVideoStyle] = useState<VideoOutputStyle>('realistic');
  const [voicePersona, setVoicePersona] = useState<VoicePersona>('Charon');
  const [expressiveTts, setExpressiveTts] = useState(false);
  const [defaultColorGrade, setDefaultColorGrade] = useState<CinemaColorGrade>('cinematic-teal');
  const [defaultOverlayStyle, setDefaultOverlayStyle] = useState<CinemaOverlayStyle>('lower-third');
  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>('16:9');
  const [language, setLanguage] = useState<VideoLanguage>('en');

  // Source content state
  const [sourceMode, setSourceMode] = useState<'text' | 'file' | 'url'>('text');
  const [rawText, setRawText] = useState(SAMPLE_BRIEFS[0].content);
  const [sourceUrl, setSourceUrl] = useState('');
  const [uploadedFile, setUploadedFile] = useState<{
    name: string;
    base64: string;
    mimeType: string;
    sizeKb: number;
  } | null>(null);
  const [targetDurationSec, setTargetDurationSec] = useState(SAMPLE_BRIEFS[0].durationSec);
  const [sceneCount, setSceneCount] = useState(4);
  const [tone, setTone] = useState(SAMPLE_BRIEFS[0].tone);

  // Pipeline & generated assets state
  const [stages, setStages] = useState<AgentStageState[]>(INITIAL_STAGES);
  const [isPipelineRunning, setIsPipelineRunning] = useState(false);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ContentAnalysisResult | null>(null);
  const [scenes, setScenes] = useState<StoryboardScene[]>([]);
  const [activeSceneIndex, setActiveSceneIndex] = useState(0);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [bRollLoadingSceneId, setBRollLoadingSceneId] = useState<string | null>(null);
  const [animLoadingSceneId, setAnimLoadingSceneId] = useState<string | null>(null);
  const [isGeneratingAnimation, setIsGeneratingAnimation] = useState(false);
  const [animationProgressText, setAnimationProgressText] = useState<string | null>(null);

  // Character-Consistent Realistic Video state (NVIDIA Nemotron 3 Director + Kontext/PuLID + Wan)
  const [nemotronDirectorLabel, setNemotronDirectorLabel] = useState('Nemotron 3 / Gemini Fallback');
  const [characterNameHint, setCharacterNameHint] = useState('');
  const [characterDescriptionHint, setCharacterDescriptionHint] = useState('');
  const [attachedCharacters, setAttachedCharacters] = useState<AttachedCharacterRef[]>([]);
  const [directAnimateMode, setDirectAnimateMode] = useState(true);
  const [characterBible, setCharacterBible] = useState<CharacterBible | null>(null);
  const [isGeneratingCharacters, setIsGeneratingCharacters] = useState(false);
  const [characterProgressText, setCharacterProgressText] = useState<string | null>(null);
  const [charLoadingSceneId, setCharLoadingSceneId] = useState<string | null>(null);

  // Realistic Human AI Actors state (Free FLUX.1-schnell + LTX-Video Distilled 30fps)
  const [castingStyleHint, setCastingStyleHint] = useState('');
  const [humanActorCastBible, setHumanActorCastBible] = useState<HumanActorCastBible | null>(null);
  const [isGeneratingHumanActors, setIsGeneratingHumanActors] = useState(false);
  const [humanActorsProgressText, setHumanActorsProgressText] = useState<string | null>(null);
  const [humanActorLoadingSceneId, setHumanActorLoadingSceneId] = useState<string | null>(null);

  // Cinema 3D Engine (9-Pass Three.js WebGL + Free Google Gemini Director) state
  const [isGeneratingCinemaWebgl, setIsGeneratingCinemaWebgl] = useState(false);
  const [cinemaWebglProgressText, setCinemaWebglProgressText] = useState<string | null>(null);
  const [cinemaWebglLoadingSceneId, setCinemaWebglLoadingSceneId] = useState<string | null>(null);

  // Quality review & export state
  const [qualityReview, setQualityReview] = useState<QualityReviewResult | null>(null);
  const [isReviewLoading, setIsReviewLoading] = useState(false);
  const [isApplyingQualityFixes, setIsApplyingQualityFixes] = useState(false);
  const [fixingCheckId, setFixingCheckId] = useState<QualityCheckItem['id'] | 'all' | null>(null);
  const [qualityFixProgress, setQualityFixProgress] = useState<string | null>(null);
  const [appliedPolishScenes, setAppliedPolishScenes] = useState<number[]>([]);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportedVideo, setExportedVideo] = useState<ExportedVideoResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Recent projects in localStorage
  const [recentRuns, setRecentRuns] = useState<SavedProjectSummary[]>(() => {
    try {
      const stored = localStorage.getItem(RECENT_STORAGE_KEY);
      return stored ? (JSON.parse(stored) as SavedProjectSummary[]) : [];
    } catch {
      return [];
    }
  });

  const exportedBlobRef = useRef<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.ffmpegAvailable === 'boolean') {
          setFfmpegAvailable(d.ffmpegAvailable);
        }
        if (d?.models?.nemotronDirector && typeof d.models.nemotronDirector === 'string') {
          setNemotronDirectorLabel(d.models.nemotronDirector);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (exportedBlobRef.current) {
        URL.revokeObjectURL(exportedBlobRef.current);
      }
    };
  }, []);

  const currentVoiceStyle =
    VOICE_OPTIONS.find((v) => v.id === voicePersona)?.styleHint ||
    'Measured, cinematic documentary narrator with clear articulation';

  const jumpToSection = useCallback((section: WorkspaceTab) => {
    setActiveSection(section);
    const el = document.getElementById(section);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const updateStage = useCallback((id: AgentStageId, patch: Partial<AgentStageState>) => {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  // Run Quality Director Review Agent
  const runQualityReview = useCallback(
    async (
      currentTitle: string,
      currentScenes: StoryboardScene[],
      overrideStyle?: VideoOutputStyle
    ) => {
      if (currentScenes.length === 0) return;
      const effectiveStyle = overrideStyle ?? videoStyle;
      const t0 = performance.now();
      setIsReviewLoading(true);
      updateStage('quality-review', {
        status: 'running',
        detail: 'Auditing visual continuity, narration WPM pacing, and cinematography…',
      });
      try {
        const review = await postJson<QualityReviewResult>('/api/agents/quality-review', {
          projectTitle: currentTitle,
          scenes: currentScenes.map((s) => ({
            sceneNumber: s.sceneNumber,
            title: s.title,
            narration: s.narration,
            estimatedDurationSec: s.estimatedDurationSec,
            actualAudioDurationSec: s.actualAudioDurationSec,
            hasAudio: Boolean(s.audioDataUrl),
            mediaKind: s.visual.bRollMedia?.mediaKind || 'procedural',
            hasAnimatedMedia: isAnimatedSceneReady(s.visual.animatedMedia),
            hasCharacterMedia: isCharacterSceneReady(s.visual.characterMedia),
            cameraMotion: s.visual.cameraMotion,
            overlayStyle: s.visual.overlayStyle,
          })),
          language,
          aspectRatio,
          videoStyle: effectiveStyle,
        });
        setQualityReview(review);
        setAppliedPolishScenes([]);
        updateStage('quality-review', {
          status: 'done',
          durationMs: performance.now() - t0,
          detail: `${review.averageWpm} WPM · ${review.overallVerdict === 'ready' ? 'Cinema Ready' : 'Polish suggestions available'}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Quality review failed.';
        updateStage('quality-review', { status: 'error', detail: msg });
      } finally {
        setIsReviewLoading(false);
      }
    },
    [updateStage, language, aspectRatio, videoStyle]
  );

  // Full 7-Stage Cinema Multi-Agent Pipeline Orchestrator
  const handleRunPipeline = async () => {
    setPipelineError(null);
    setIsPipelineRunning(true);
    setQualityReview(null);
    setExportProgress(null);
    setExportError(null);
    setStages(
      INITIAL_STAGES.map((s) => {
        if (s.id === 'voice-tts') {
          return {
            ...s,
            modelLabel: expressiveTts ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
          };
        }
        if (s.id === 'visual-assets' && videoStyle === 'animated') {
          return {
            ...s,
            label: '4A. 3D AI Animation Director',
            agentGroup: 'Wan 2.2 / FLUX 3D CGI / Three.js PBR',
            modelLabel: 'Wan 2.2 + FLUX.1 + Gemini 4 (Free)',
            detail: 'Generates realistic 3D animated scenes using free Wan 2.2/2.1, FLUX 3D CGI, and real-time Three.js PBR worlds.',
          };
        }
        if (s.id === 'visual-assets' && videoStyle === 'human-actors') {
          return {
            ...s,
            label: '4A. AI Human Actors Director',
            agentGroup: 'FLUX.1-schnell + LTX-Video Distilled (Free)',
            modelLabel: 'FLUX.1-schnell + LTX-Video AI (Free)',
            detail: 'Casts realistic human actors matching your story and generates 30fps live-action AI video clips.',
          };
        }
        if (s.id === 'visual-assets' && videoStyle === 'character') {
          return {
            ...s,
            label: '4A. Character Consistency Director',
            agentGroup: 'NVIDIA Nemotron 3 + Kontext / PuLID + Wan',
            modelLabel: `${nemotronDirectorLabel} + FLUX Kontext / PuLID + Wan 2.2`,
            detail: 'Builds a locked character bible & shoots every scene with the same face, hair, and wardrobe.',
          };
        }
        if (s.id === 'visual-assets' && videoStyle === 'cinema-webgl') {
          return {
            ...s,
            label: '4A. Cinema 3D WebGL Director',
            agentGroup: '9-Pass Three.js Engine + Free Gemini',
            modelLabel: 'Free Google Gemini Director + Three.js WebGL',
            detail: 'Directs 9-pass photorealistic scenes (instancing, real 3D models, PBR maps, Verlet physics, planar reflections, bloom, volumetric light, motion blur, ACES colour grading).',
          };
        }
        return s;
      })
    );

    try {
      // Stage 1: Content Extractor Agent
      const t1 = performance.now();
      updateStage('content-extract', {
        status: 'running',
        detail:
          sourceMode === 'file'
            ? `Extracting text from ${uploadedFile?.name || 'uploaded document'}…`
            : sourceMode === 'url'
              ? 'Reading public URL with Gemini URL Context…'
              : 'Normalizing source story brief…',
      });

      let extractRes: { extractedText: string; charCount: number };
      if (sourceMode === 'text') {
        const cleaned = rawText.trim().slice(0, 28000);
        if (!cleaned) {
          throw new Error('Please enter a topic or brief before generating a video.');
        }
        extractRes = { extractedText: cleaned, charCount: cleaned.length };
      } else {
        extractRes = await postJson<{ extractedText: string; charCount: number }>(
          '/api/agents/extract-content',
          {
            url: sourceMode === 'url' ? sourceUrl : undefined,
            fileName: sourceMode === 'file' ? uploadedFile?.name : undefined,
            fileBase64: sourceMode === 'file' ? uploadedFile?.base64 : undefined,
            fileMimeType: sourceMode === 'file' ? uploadedFile?.mimeType : undefined,
          }
        );
      }

      updateStage('content-extract', {
        status: 'done',
        durationMs: performance.now() - t1,
        detail: `Extracted ${extractRes.charCount.toLocaleString()} characters of structured story content.`,
      });

      // Stage 2: Narrative & Script Director Agent
      const t2 = performance.now();
      updateStage('content-analysis', {
        status: 'running',
        detail: 'Analyzing core narrative arc and drafting cinematic documentary voiceover…',
      });

      const analysisRes = await postJson<ContentAnalysisResult>('/api/agents/analyze-and-script', {
        extractedText: extractRes.extractedText,
        targetDurationSec,
        tone,
        language,
      });

      setAnalysis(analysisRes);
      updateStage('content-analysis', {
        status: 'done',
        durationMs: performance.now() - t2,
        detail: `Scripted "${analysisRes.projectTitle}" (${analysisRes.keyTakeaways.length} visual story beats).`,
      });

      // Stage 3: Cinematography & Shot Director Agent
      const t3 = performance.now();
      updateStage('storyboard', {
        status: 'running',
        detail: `Directing ${sceneCount}-scene cinema shot list, dual footage queries, and camera motion…`,
      });

      const storyboardRes = await postJson<{ scenes: StoryboardScene[] }>('/api/agents/storyboard', {
        projectTitle: analysisRes.projectTitle,
        summary: analysisRes.summary,
        presentationScript: analysisRes.presentationScript,
        keyTakeaways: analysisRes.keyTakeaways,
        sceneCount,
        preferredOverlayStyle: defaultOverlayStyle,
        preferredColorGrade: defaultColorGrade,
        language,
      });

      const initialScenes = storyboardRes.scenes.map((s, idx) => ({
        ...s,
        audioLoading: true,
        visual: {
          ...s.visual,
          colorGrade: s.visual.colorGrade || defaultColorGrade,
          overlayStyle:
            idx === 0 && defaultOverlayStyle === 'lower-third'
              ? s.visual.overlayStyle || 'title-card'
              : defaultOverlayStyle,
          bRollMedia: {
            mediaKind: 'procedural' as const,
            title: s.title,
            sourceLabel: 'Scouting HD Footage…',
            searchQueryUsed: s.visual.videoSearchQuery || s.title,
            loading: true,
          },
        },
      }));
      setScenes(initialScenes);
      setActiveSceneIndex(0);

      updateStage('storyboard', {
        status: 'done',
        durationMs: performance.now() - t3,
        detail: `Directed ${initialScenes.length} full-screen cinema scenes with dual-shot visual cues.`,
      });

      // Stage 4: 2 Parallel Synthesis Branches — 4A Realistic Visual Curator OR AI Animation Art Director + 4B Voiceover TTS
      const t4Footage = performance.now();
      updateStage('visual-assets', {
        status: 'running',
        detail:
          videoStyle === 'cinema-webgl'
            ? `Free Google Gemini directing ${initialScenes.length} 9-Pass Three.js WebGL scenes…`
            : videoStyle === 'human-actors'
              ? `Casting realistic human actors & filming ${initialScenes.length} live-action AI video scenes (FLUX.1 + LTX-Video)…`
              : videoStyle === 'character'
                ? `NVIDIA Nemotron 3 casting locked Character Bible & shooting ${initialScenes.length} consistent character scenes…`
                : videoStyle === 'animated'
                  ? `AI Animation Director rendering ${initialScenes.length} realistic 3D animated scenes…`
                  : `AI Visual Curator scouting & verifying exact-match HD shots across Wikipedia, Openverse, Wikimedia & NASA for ${initialScenes.length} scenes…`,
      });

      const t4Voice = performance.now();
      updateStage('voice-tts', {
        status: 'running',
        detail: `Synthesizing ${initialScenes.length} voiceover tracks with ${voicePersona} (${expressiveTts ? 'Flash TTS' : 'Flash Lite TTS'})…`,
      });

      const sceneDrafts: StoryboardScene[] = [...initialScenes];
      let hdVideoHits = 0;
      let hdPhotoHits = 0;
      let multiShotHits = 0;
      let animatedHits = 0;
      let footageDone = 0;
      const usedMediaUrls: string[] = [];

      const scoutOneSceneFootage = async (idx: number) => {
        const current = sceneDrafts[idx];
        try {
          const res = await postJson<{ bRollMedia: BRollMediaAsset }>('/api/agents/generate-broll', {
            exactVisualSubject: current.visual.exactVisualSubject || current.title,
            videoSearchQuery: current.visual.videoSearchQuery || current.title,
            secondaryShotQuery: current.visual.secondaryShotQuery || '',
            tertiaryShotQuery: current.visual.tertiaryShotQuery || '',
            fallbackVideoQuery: current.visual.fallbackVideoQuery || current.visual.headline,
            shotPrompt: current.visual.shotPrompt || '',
            narration: current.narration || '',
            sceneTitle: current.title,
            sceneIndex: idx,
            excludeUrls: usedMediaUrls,
          });
          if (res.bRollMedia) {
            if (res.bRollMedia.mediaKind === 'video') hdVideoHits += 1;
            else if (res.bRollMedia.mediaKind === 'animated-image') hdPhotoHits += 1;
            if (res.bRollMedia.secondaryImageUrl || res.bRollMedia.tertiaryImageUrl) {
              multiShotHits += 1;
            }
            for (const u of [
              res.bRollMedia.videoUrl,
              res.bRollMedia.imageUrl,
              res.bRollMedia.secondaryImageUrl,
              res.bRollMedia.tertiaryImageUrl,
            ]) {
              if (u) usedMediaUrls.push(u);
            }
            sceneDrafts[idx] = {
              ...sceneDrafts[idx],
              visual: {
                ...sceneDrafts[idx].visual,
                bRollMedia: { ...res.bRollMedia, loading: false },
              },
            };
          }
        } catch {
          sceneDrafts[idx] = {
            ...sceneDrafts[idx],
            visual: {
              ...sceneDrafts[idx].visual,
              bRollMedia: {
                mediaKind: 'procedural',
                title: current.title,
                sourceLabel: 'Atmospheric Cinema Backdrop',
                searchQueryUsed: current.visual.videoSearchQuery || current.title,
                loading: false,
              },
            },
          };
        }
        footageDone += 1;
        setScenes([...sceneDrafts]);
        updateStage('visual-assets', {
          status: 'running',
          detail: `AI curated ${footageDone}/${sceneDrafts.length} scenes (${hdVideoHits} HD videos, ${hdPhotoHits} verified HD photo sets, ${multiShotHits} multi-shot cuts)…`,
        });
      };

      const animateOneScene = async (idx: number) => {
        const current = sceneDrafts[idx];
        try {
          const res = await postJson<{ animatedMedia: AnimatedSceneAsset }>(
            '/api/agents/generate-animated-scene',
            {
              sceneTitle: current.title,
              exactVisualSubject: current.visual.exactVisualSubject || current.title,
              shotPrompt: current.visual.shotPrompt || '',
              narration: current.narration || '',
              accentHex: current.visual.accentHex || '#38bdf8',
              colorGrade: current.visual.colorGrade || defaultColorGrade,
              aspectRatio,
              sceneIndex: idx,
            }
          );
          if (res.animatedMedia) {
            animatedHits += 1;
            sceneDrafts[idx] = {
              ...sceneDrafts[idx],
              visual: {
                ...sceneDrafts[idx].visual,
                animatedMedia: { ...res.animatedMedia, loading: false },
              },
            };
          }
        } catch {
          // Keep procedural fallback if an individual animated call fails
        }
        footageDone += 1;
        setScenes([...sceneDrafts]);
        updateStage('visual-assets', {
          status: 'running',
          detail: `Rendered ${footageDone}/${sceneDrafts.length} realistic 3D animated scenes (Wan 2.2 / FLUX 3D CGI / Three.js PBR)…`,
        });
      };

      const footagePromise = (async () => {
        if (videoStyle === 'cinema-webgl') {
          let directedDone = 0;
          for (let i = 0; i < sceneDrafts.length; i++) {
            const cur = sceneDrafts[i];
            try {
              const res = await postJson<{ cinemaWebglMedia: CinemaWebglSceneAsset }>(
                '/api/agents/direct-cinema-webgl-scene',
                {
                  sceneTitle: cur.title,
                  narration: cur.narration,
                  exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
                  projectTitle: analysisRes.projectTitle,
                  sceneNumber: cur.sceneNumber,
                  language,
                  totalScenes: sceneDrafts.length,
                }
              );
              if (res.cinemaWebglMedia) {
                sceneDrafts[i] = {
                  ...cur,
                  visual: {
                    ...cur.visual,
                    cinemaWebglMedia: { ...res.cinemaWebglMedia, loading: false },
                  },
                };
              }
            } catch {
              // Scene will still render with default 9-pass rainy-highway-bus preset
            }
            directedDone += 1;
            hdVideoHits += 1;
            setScenes([...sceneDrafts]);
            updateStage('visual-assets', {
              status: 'running',
              detail: `Directed ${directedDone}/${sceneDrafts.length} 9-Pass WebGL Cinema scenes (Free Gemini)…`,
            });
          }
          updateStage('visual-assets', {
            status: 'done',
            durationMs: Math.round(performance.now() - t4Footage),
            detail: `Directed ${sceneDrafts.length} 9-Pass Three.js WebGL cinema scenes (instancing + real 3D + PBR + Verlet + reflections + bloom + volumetric + motion blur + ACES).`,
          });
          return;
        }
        if (videoStyle === 'human-actors') {
          let activeCast: HumanActorCastBible = humanActorCastBible && humanActorCastBible.sceneAssignments?.length
            ? humanActorCastBible
            : (await postJson<{ castBible: HumanActorCastBible }>(
                '/api/agents/cast-human-actors',
                {
                  projectTitle: analysisRes.projectTitle,
                  storySummary: analysisRes.summary,
                  tone,
                  language,
                  castingStyleHint,
                  scenes: sceneDrafts.map((s) => ({
                    title: s.title,
                    narration: s.narration,
                    exactVisualSubject: s.visual.exactVisualSubject || s.title,
                  })),
                }
              )).castBible;
          setHumanActorCastBible(activeCast);

          const characterRefUrls: Record<string, string> = {};
          for (const actor of activeCast.actors) {
            if (actor.referencePortraitUrl) {
              characterRefUrls[actor.id] = actor.referencePortraitUrl;
            }
          }

          let filmedHits = 0;
          let faceLockedHits = 0;
          for (let i = 0; i < sceneDrafts.length; i++) {
            const current = sceneDrafts[i];
            const castSnapshot: HumanActorCastBible = activeCast;
            const assignment = castSnapshot.sceneAssignments?.find((sa) => sa.sceneIndex === i);
            const activeActorId = assignment?.primaryActorId || castSnapshot.actors[0]?.id || 'actor-1';
            const activeActorName =
              castSnapshot.actors.find((a) => a.id === activeActorId)?.name || 'Character';
            try {
              const res = await postJson<{ humanActorMedia: HumanActorSceneAsset }>(
                '/api/agents/generate-human-actor-scene',
                {
                  sceneTitle: current.title,
                  exactVisualSubject: current.visual.exactVisualSubject || current.title,
                  shotPrompt: current.visual.shotPrompt || '',
                  narration: current.narration || '',
                  colorGrade: current.visual.colorGrade || defaultColorGrade,
                  aspectRatio,
                  sceneIndex: i,
                  castBible: activeCast,
                  activeActorId,
                  characterRefUrls,
                }
              );
              if (res.humanActorMedia) {
                filmedHits += 1;
                if (res.humanActorMedia.identityLocked) {
                  faceLockedHits += 1;
                }
                const resolvedId = res.humanActorMedia.primaryActorId || activeActorId;
                const resolvedRef =
                  res.humanActorMedia.referencePortraitUrl || res.humanActorMedia.keyframeUrl || '';
                if (!characterRefUrls[resolvedId] && resolvedRef) {
                  characterRefUrls[resolvedId] = resolvedRef;
                  activeCast = {
                    ...activeCast,
                    actors: activeCast.actors.map((a) =>
                      a.id === resolvedId && !a.referencePortraitUrl
                        ? {
                            ...a,
                            referencePortraitUrl: resolvedRef,
                            faceLockSource: a.faceLockSource || 'Auto Locked from Script Scene',
                          }
                        : a
                    ),
                  };
                  setHumanActorCastBible(activeCast);
                }
                sceneDrafts[i] = {
                  ...sceneDrafts[i],
                  visual: {
                    ...sceneDrafts[i].visual,
                    humanActorMedia: { ...res.humanActorMedia, loading: false },
                  },
                };
              }
            } catch {
              // Keep existing scene state if an individual shot fails
            }
            footageDone += 1;
            setScenes([...sceneDrafts]);
            updateStage('visual-assets', {
              status: 'running',
              detail: `Filmed ${footageDone}/${sceneDrafts.length} consistent character scenes (${activeActorName})…`,
            });
          }
          updateStage('visual-assets', {
            status: 'done',
            durationMs: performance.now() - t4Footage,
            detail: `Filmed ${filmedHits}/${sceneDrafts.length} scenes (${faceLockedHits} face-locked · ${activeCast.actors.map((a) => a.name).join(', ')}).`,
          });
        } else if (videoStyle === 'character') {
          // Step 1: Design locked Character Bible + validated attached character cast via Nemotron 3
          let activeBible = characterBible;
          if (!activeBible || attachedCharacters.length > 0) {
            const bibleRes = await postJson<{ characterBible: CharacterBible }>(
              '/api/agents/design-character-bible',
              {
                projectTitle: analysisRes.projectTitle,
                storySummary: analysisRes.summary,
                characterNameHint,
                characterDescriptionHint,
                attachedCharacters,
                directAnimateMode,
                aspectRatio,
                language,
              }
            );
            activeBible = bibleRes.characterBible;
            setCharacterBible(activeBible);
          }

          let charHits = 0;
          for (let i = 0; i < sceneDrafts.length; i++) {
            const current = sceneDrafts[i];
            try {
              const res = await postJson<{ characterMedia: CharacterSceneAsset }>(
                '/api/agents/generate-character-scene',
                {
                  sceneTitle: current.title,
                  exactVisualSubject: current.visual.exactVisualSubject || current.title,
                  shotPrompt: current.visual.shotPrompt || '',
                  narration: current.narration || '',
                  colorGrade: current.visual.colorGrade || defaultColorGrade,
                  aspectRatio,
                  sceneIndex: i,
                  characterBible: activeBible,
                  attachedCharacters,
                  directAnimateMode,
                }
              );
              if (res.characterMedia) {
                charHits += 1;
                sceneDrafts[i] = {
                  ...sceneDrafts[i],
                  visual: {
                    ...sceneDrafts[i].visual,
                    characterMedia: { ...res.characterMedia, loading: false },
                  },
                };
              }
            } catch {
              // Keep existing scene state if an individual scene fails
            }
            footageDone += 1;
            setScenes([...sceneDrafts]);
            updateStage('visual-assets', {
              status: 'running',
              detail: `Shot ${footageDone}/${sceneDrafts.length} consistent character scenes (${activeBible.name} · Seed #${activeBible.seed})…`,
            });
          }
          updateStage('visual-assets', {
            status: 'done',
            durationMs: performance.now() - t4Footage,
            detail: `Shot ${charHits}/${sceneDrafts.length} consistent character scenes with ${activeBible.name} (${activeBible.directorModelLabel}).`,
          });
        } else if (videoStyle === 'animated') {
          for (let i = 0; i < sceneDrafts.length; i += 2) {
            const batch = [animateOneScene(i)];
            if (i + 1 < sceneDrafts.length) {
              batch.push(animateOneScene(i + 1));
            }
            await Promise.all(batch);
          }
          updateStage('visual-assets', {
            status: 'done',
            durationMs: performance.now() - t4Footage,
            detail: `Generated ${animatedHits}/${sceneDrafts.length} realistic 3D animated scenes (Wan 2.2 / FLUX 3D CGI / Three.js PBR).`,
          });
        } else {
          // Sequential curation guarantees zero repeated photos/videos across adjacent scenes while running in parallel with TTS
          for (let i = 0; i < sceneDrafts.length; i++) {
            await scoutOneSceneFootage(i);
          }
          updateStage('visual-assets', {
            status: 'done',
            durationMs: performance.now() - t4Footage,
            detail: `AI verified ${hdVideoHits} HD videos + ${hdPhotoHits} exact-match photography sequences (${multiShotHits} multi-shot scenes).`,
          });
        }
      })();

      let voicedOk = 0;

      const synthesizeOne = async (idx: number) => {
        const scene = sceneDrafts[idx];
        try {
          const voiceRes = await postJson<{
            audioDataUrl: string;
            durationSec: number;
          }>('/api/agents/generate-voice', {
            text: scene.narration,
            voiceName: voicePersona,
            style: `${currentVoiceStyle}; ${scene.emotion} tone`,
            expressive: expressiveTts,
            language,
          });
          sceneDrafts[idx] = {
            ...sceneDrafts[idx],
            audioDataUrl: voiceRes.audioDataUrl,
            actualAudioDurationSec: voiceRes.durationSec,
            audioLoading: false,
            audioError: undefined,
          };
          voicedOk += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'TTS failed';
          sceneDrafts[idx] = {
            ...sceneDrafts[idx],
            audioLoading: false,
            audioError: msg,
          };
        }
        setScenes([...sceneDrafts]);
        updateStage('voice-tts', {
          status: 'running',
          detail: `Synthesized ${voicedOk} of ${sceneDrafts.length} WAV narration tracks…`,
        });
      };

      const voicePromise = (async () => {
        for (let i = 0; i < sceneDrafts.length; i += 2) {
          const batch = [synthesizeOne(i)];
          if (i + 1 < sceneDrafts.length) {
            batch.push(synthesizeOne(i + 1));
          }
          await Promise.all(batch);
        }
        const totalAudio = sceneDrafts.reduce(
          (sum, x) => sum + (x.actualAudioDurationSec || x.estimatedDurationSec),
          0
        );
        updateStage('voice-tts', {
          status: voicedOk > 0 ? 'done' : 'error',
          durationMs: performance.now() - t4Voice,
          detail:
            voicedOk > 0
              ? `${voicedOk}/${sceneDrafts.length} 24kHz WAV tracks ready (${totalAudio.toFixed(1)}s total).`
              : 'Voice synthesis encountered an error. You can retry per scene in Storyboard.',
        });
      })();

      await Promise.all([footagePromise, voicePromise]);
      const finalScenes = [...sceneDrafts];

      // Stage 5: Cinema Video Composer Ready
      const totalDur = finalScenes.reduce(
        (acc, s) => acc + (s.actualAudioDurationSec || s.estimatedDurationSec || 6),
        0
      );
      const dims = getVideoDimensions(aspectRatio);
      updateStage('video-composer', {
        status: 'done',
        detail: `${aspectRatio} (${dims.width}×${dims.height}) graded cinema timeline assembled (${totalDur.toFixed(1)}s). Ready for playback & MP4 export.`,
      });

      // Stage 6: Quality Director Review Agent
      await runQualityReview(analysisRes.projectTitle, finalScenes);

      const nextSummary: SavedProjectSummary = {
        id: `${Date.now()}`,
        title: analysisRes.projectTitle,
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        sceneCount: finalScenes.length,
        durationSec: Number(totalDur.toFixed(1)),
        voice: voicePersona,
      };
      setRecentRuns((prev) => {
        const updated = [nextSummary, ...prev].slice(0, 5);
        try {
          localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(updated));
        } catch {
          // Ignore storage quota issues
        }
        return updated;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Agentic cinema pipeline failed.';
      setPipelineError(message);
      setStages((prev) =>
        prev.map((s) => (s.status === 'running' ? { ...s, status: 'error', detail: message } : s))
      );
    } finally {
      setIsPipelineRunning(false);
    }
  };

  // Single-scene update & voice regeneration
  const handleUpdateScene = (sceneId: string, patch: Partial<StoryboardScene>) => {
    setScenes((prev) => prev.map((s) => (s.id === sceneId ? { ...s, ...patch } : s)));
  };

  const handleRegenerateSceneVoice = async (sceneId: string, overrideNarration?: string) => {
    const target = scenes.find((s) => s.id === sceneId);
    if (!target) return;
    const narrationText = overrideNarration ?? target.narration;

    setScenes((prev) =>
      prev.map((s) =>
        s.id === sceneId
          ? { ...s, narration: narrationText, audioLoading: true, audioError: undefined }
          : s
      )
    );

    try {
      const voiceRes = await postJson<{ audioDataUrl: string; durationSec: number }>(
        '/api/agents/generate-voice',
        {
          text: narrationText,
          voiceName: voicePersona,
          style: `${currentVoiceStyle}; ${target.emotion} tone`,
          expressive: expressiveTts,
          language,
        }
      );

      setScenes((prev) =>
        prev.map((s) =>
          s.id === sceneId
            ? {
                ...s,
                narration: narrationText,
                audioDataUrl: voiceRes.audioDataUrl,
                actualAudioDurationSec: voiceRes.durationSec,
                audioLoading: false,
              }
            : s
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Voice generation failed.';
      setScenes((prev) =>
        prev.map((s) => (s.id === sceneId ? { ...s, audioLoading: false, audioError: msg } : s))
      );
    }
  };

  const handleApplyScriptPolish = async (sceneNumber: number, revisedNarration: string) => {
    const target = scenes.find((s) => s.sceneNumber === sceneNumber);
    if (!target) return;
    await handleRegenerateSceneVoice(target.id, revisedNarration);
    setAppliedPolishScenes((prev) =>
      prev.includes(sceneNumber) ? prev : [...prev, sceneNumber]
    );
  };

  const handleRegenerateSceneBRoll = async (sceneId: string) => {
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const target = scenes[idx];
    setBRollLoadingSceneId(sceneId);
    try {
      const excludeUrls = scenes
        .filter((s) => s.id !== sceneId)
        .flatMap((s) => [
          s.visual.bRollMedia?.videoUrl,
          s.visual.bRollMedia?.imageUrl,
          s.visual.bRollMedia?.secondaryImageUrl,
          s.visual.bRollMedia?.tertiaryImageUrl,
        ])
        .filter((u): u is string => Boolean(u));

      // Also exclude the current primary shot on re-scout so the user sees a genuinely fresh visual set
      if (target.visual.bRollMedia?.imageUrl) excludeUrls.push(target.visual.bRollMedia.imageUrl);
      if (target.visual.bRollMedia?.videoUrl) excludeUrls.push(target.visual.bRollMedia.videoUrl);

      const res = await postJson<{ bRollMedia: BRollMediaAsset }>('/api/agents/generate-broll', {
        exactVisualSubject: target.visual.exactVisualSubject || target.title,
        videoSearchQuery: target.visual.videoSearchQuery || target.title,
        secondaryShotQuery: target.visual.secondaryShotQuery || '',
        tertiaryShotQuery: target.visual.tertiaryShotQuery || '',
        fallbackVideoQuery: target.visual.fallbackVideoQuery || target.visual.headline,
        shotPrompt: target.visual.shotPrompt || '',
        narration: target.narration || '',
        sceneTitle: target.title,
        sceneIndex: idx + Math.floor(Math.random() * 5) + 1,
        excludeUrls,
      });
      if (res.bRollMedia) {
        setScenes((prev) =>
          prev.map((s) =>
            s.id === sceneId
              ? {
                  ...s,
                  visual: {
                    ...s.visual,
                    bRollMedia: { ...res.bRollMedia, loading: false },
                  },
                }
              : s
          )
        );
      }
    } catch {
      // Keep current scene footage if network lookup fails
    } finally {
      setBRollLoadingSceneId(null);
    }
  };

  // Generate realistic 3D animated scenes (Wan 2.2/2.1 AI Video + FLUX 3D CGI + Three.js PBR)
  const generateAnimatedScenesForList = async (
    targetScenes: StoryboardScene[]
  ): Promise<StoryboardScene[]> => {
    if (targetScenes.length === 0) return targetScenes;
    setIsGeneratingAnimation(true);
    setAnimationProgressText(
      `Generating 0/${targetScenes.length} realistic 3D scenes (Wan 2.2 / FLUX 3D CGI / Three.js PBR)…`
    );
    const working: StoryboardScene[] = [...targetScenes];
    let doneCount = 0;

    const runOne = async (idx: number) => {
      const current = working[idx];
      try {
        const res = await postJson<{ animatedMedia: AnimatedSceneAsset }>(
          '/api/agents/generate-animated-scene',
          {
            sceneTitle: current.title,
            exactVisualSubject: current.visual.exactVisualSubject || current.title,
            shotPrompt: current.visual.shotPrompt || '',
            narration: current.narration || '',
            accentHex: current.visual.accentHex || '#38bdf8',
            colorGrade: current.visual.colorGrade || defaultColorGrade,
            aspectRatio,
            sceneIndex: idx,
          }
        );
        if (res.animatedMedia) {
          working[idx] = {
            ...working[idx],
            visual: {
              ...working[idx].visual,
              animatedMedia: { ...res.animatedMedia, loading: false },
            },
          };
        }
      } catch {
        // Keep existing scene state if a single scene fails
      }
      doneCount += 1;
      setScenes([...working]);
      const latestEngine = working[idx]?.visual.animatedMedia?.engineLabel || '3D AI Engine';
      setAnimationProgressText(
        `Generated ${doneCount}/${working.length} 3D scenes (${latestEngine})…`
      );
    };

    try {
      for (let i = 0; i < working.length; i += 2) {
        const batch = [runOne(i)];
        if (i + 1 < working.length) {
          batch.push(runOne(i + 1));
        }
        await Promise.all(batch);
      }
    } finally {
      setIsGeneratingAnimation(false);
      setAnimationProgressText(null);
    }
    return working;
  };

  const handleGenerateAnimatedVideo = async () => {
    if (scenes.length === 0 || isGeneratingAnimation) return;
    setVideoStyle('animated');
    setExportError(null);
    await generateAnimatedScenesForList(scenes);
  };

  const handleRegenerateSceneAnimation = async (sceneId: string) => {
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const target = scenes[idx];
    setAnimLoadingSceneId(sceneId);
    try {
      const res = await postJson<{ animatedMedia: AnimatedSceneAsset }>(
        '/api/agents/generate-animated-scene',
        {
          sceneTitle: target.title,
          exactVisualSubject: target.visual.exactVisualSubject || target.title,
          shotPrompt: target.visual.shotPrompt || '',
          narration: target.narration || '',
          accentHex: target.visual.accentHex || '#38bdf8',
          colorGrade: target.visual.colorGrade || defaultColorGrade,
          aspectRatio,
          sceneIndex: idx + Math.floor(Math.random() * 5) + 1,
        }
      );
      if (res.animatedMedia) {
        setScenes((prev) =>
          prev.map((s) =>
            s.id === sceneId
              ? {
                  ...s,
                  visual: {
                    ...s.visual,
                    animatedMedia: { ...res.animatedMedia, loading: false },
                  },
                }
              : s
          )
        );
        setVideoStyle('animated');
      }
    } catch {
      // Keep current animated scene if request fails
    } finally {
      setAnimLoadingSceneId(null);
    }
  };

  // Generate character-consistent realistic scenes (NVIDIA Nemotron 3 Director + Kontext/PuLID + Wan 2.2)
  const ensureCharacterBible = async (): Promise<CharacterBible | null> => {
    try {
      const res = await postJson<{ characterBible: CharacterBible }>(
        '/api/agents/design-character-bible',
        {
          projectTitle: analysis?.projectTitle || 'FrameCast Film',
          storySummary: analysis?.summary || rawText.slice(0, 800),
          characterNameHint,
          characterDescriptionHint,
          attachedCharacters,
          directAnimateMode,
          aspectRatio,
          language,
        }
      );
      setCharacterBible(res.characterBible);
      return res.characterBible;
    } catch (err) {
      setPipelineError(err instanceof Error ? err.message : 'Failed to design character bible.');
      return null;
    }
  };

  const generateCharacterScenesForList = async (
    targetScenes: StoryboardScene[]
  ): Promise<StoryboardScene[]> => {
    if (targetScenes.length === 0) return targetScenes;
    setIsGeneratingCharacters(true);
    setCharacterProgressText('Designing locked Character Bible via NVIDIA Nemotron 3…');
    const working: StoryboardScene[] = [...targetScenes];

    try {
      const activeBible = characterBible ?? (await ensureCharacterBible());
      if (!activeBible) return targetScenes;

      for (let i = 0; i < working.length; i++) {
        const cur = working[i];
        setCharacterProgressText(
          `Shooting ${activeBible.name} (Seed #${activeBible.seed}) · Scene ${i + 1}/${working.length}…`
        );
        try {
          const res = await postJson<{ characterMedia: CharacterSceneAsset }>(
            '/api/agents/generate-character-scene',
            {
              sceneTitle: cur.title,
              exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
              shotPrompt: cur.visual.shotPrompt || '',
              narration: cur.narration || '',
              colorGrade: cur.visual.colorGrade || defaultColorGrade,
              aspectRatio,
              sceneIndex: i,
              characterBible: activeBible,
              attachedCharacters,
              directAnimateMode,
            }
          );
          if (res.characterMedia) {
            working[i] = {
              ...working[i],
              visual: {
                ...working[i].visual,
                characterMedia: { ...res.characterMedia, loading: false },
              },
            };
            setScenes([...working]);
          }
        } catch {
          // Keep existing scene state if an individual shot fails
        }
      }
    } finally {
      setIsGeneratingCharacters(false);
      setCharacterProgressText(null);
    }
    return working;
  };

  const handleGenerateCharacterVideo = async () => {
    if (scenes.length === 0 || isGeneratingCharacters) return;
    setVideoStyle('character');
    setExportError(null);
    await generateCharacterScenesForList(scenes);
  };

  const handleRegenerateCharacterScene = async (sceneId: string) => {
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const target = scenes[idx];
    setCharLoadingSceneId(sceneId);
    try {
      const activeBible = characterBible ?? (await ensureCharacterBible());
      if (!activeBible) return;
      const res = await postJson<{ characterMedia: CharacterSceneAsset }>(
        '/api/agents/generate-character-scene',
        {
          sceneTitle: target.title,
          exactVisualSubject: target.visual.exactVisualSubject || target.title,
          shotPrompt: target.visual.shotPrompt || '',
          narration: target.narration || '',
          colorGrade: target.visual.colorGrade || defaultColorGrade,
          aspectRatio,
          sceneIndex: idx,
          characterBible: activeBible,
          attachedCharacters,
          directAnimateMode,
        }
      );
      if (res.characterMedia) {
        setScenes((prev) =>
          prev.map((s) =>
            s.id === sceneId
              ? {
                  ...s,
                  visual: {
                    ...s.visual,
                    characterMedia: { ...res.characterMedia, loading: false },
                  },
                }
              : s
          )
        );
        setVideoStyle('character');
      }
    } catch {
      // Keep current shot if request fails
    } finally {
      setCharLoadingSceneId(null);
    }
  };

  // Realistic Human AI Actors: Automatic Script-Based Multi-Character Continuity (Zero Uploads Needed)
  const ensureHumanActorCastBible = async (
    sceneListForScript?: StoryboardScene[]
  ): Promise<HumanActorCastBible | null> => {
    try {
      const scriptScenes = sceneListForScript ?? scenes;
      const res = await postJson<{ castBible: HumanActorCastBible }>(
        '/api/agents/cast-human-actors',
        {
          projectTitle: analysis?.projectTitle || 'FrameCast Film',
          storySummary: analysis?.summary || rawText.slice(0, 800),
          tone,
          language,
          castingStyleHint,
          scenes: scriptScenes.map((s) => ({
            title: s.title,
            narration: s.narration,
            exactVisualSubject: s.visual.exactVisualSubject || s.title,
          })),
        }
      );
      setHumanActorCastBible(res.castBible);
      return res.castBible;
    } catch (err) {
      setPipelineError(err instanceof Error ? err.message : 'Failed to build character continuity script.');
      return null;
    }
  };

  const handleRecastHumanActors = async () => {
    if (isGeneratingHumanActors || isPipelineRunning) return;
    setIsGeneratingHumanActors(true);
    setHumanActorsProgressText('Creating character continuity script & locking every cast portrait…');
    try {
      await ensureHumanActorCastBible(scenes);
    } finally {
      setIsGeneratingHumanActors(false);
      setHumanActorsProgressText(null);
    }
  };

  const generateHumanActorScenesForList = async (
    targetScenes: StoryboardScene[]
  ): Promise<StoryboardScene[]> => {
    if (targetScenes.length === 0) return targetScenes;
    setIsGeneratingHumanActors(true);
    setHumanActorsProgressText('Writing character continuity script & locking every character portrait…');
    const working: StoryboardScene[] = [...targetScenes];

    try {
      const initialCast: HumanActorCastBible | null =
        humanActorCastBible && humanActorCastBible.sceneAssignments?.length
          ? humanActorCastBible
          : await ensureHumanActorCastBible(targetScenes);
      if (!initialCast) return targetScenes;
      let activeCast: HumanActorCastBible = initialCast;

      const characterRefUrls: Record<string, string> = {};
      for (const actor of activeCast.actors) {
        if (actor.referencePortraitUrl) {
          characterRefUrls[actor.id] = actor.referencePortraitUrl;
        }
      }

      for (let i = 0; i < working.length; i++) {
        const cur = working[i];
        const castSnapshot: HumanActorCastBible = activeCast;
        const assignment = castSnapshot.sceneAssignments?.find((sa) => sa.sceneIndex === i);
        const activeActorId = assignment?.primaryActorId || castSnapshot.actors[0]?.id || 'actor-1';
        const activeActorName =
          castSnapshot.actors.find((a) => a.id === activeActorId)?.name || 'Character';

        setHumanActorsProgressText(
          `Filming scene ${i + 1}/${working.length} (${activeActorName} · ${characterRefUrls[activeActorId] ? 'face-locked' : 'locking face'})…`
        );
        try {
          const res = await postJson<{ humanActorMedia: HumanActorSceneAsset }>(
            '/api/agents/generate-human-actor-scene',
            {
              sceneTitle: cur.title,
              exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
              shotPrompt: cur.visual.shotPrompt || '',
              narration: cur.narration || '',
              colorGrade: cur.visual.colorGrade || defaultColorGrade,
              aspectRatio,
              sceneIndex: i,
              castBible: activeCast,
              activeActorId,
              characterRefUrls,
            }
          );
          if (res.humanActorMedia) {
            const resolvedId = res.humanActorMedia.primaryActorId || activeActorId;
            const resolvedRef =
              res.humanActorMedia.referencePortraitUrl || res.humanActorMedia.keyframeUrl || '';
            if (!characterRefUrls[resolvedId] && resolvedRef) {
              characterRefUrls[resolvedId] = resolvedRef;
              activeCast = {
                ...activeCast,
                actors: activeCast.actors.map((a) =>
                  a.id === resolvedId && !a.referencePortraitUrl
                    ? {
                        ...a,
                        referencePortraitUrl: resolvedRef,
                        faceLockSource: a.faceLockSource || 'Auto Locked from Script Scene',
                      }
                    : a
                ),
              };
              setHumanActorCastBible(activeCast);
            }
            working[i] = {
              ...working[i],
              visual: {
                ...working[i].visual,
                humanActorMedia: { ...res.humanActorMedia, loading: false },
              },
            };
            setScenes([...working]);
          }
        } catch {
          // Keep existing scene state if an individual shot fails
        }
      }
    } finally {
      setIsGeneratingHumanActors(false);
      setHumanActorsProgressText(null);
    }
    return working;
  };

  const handleGenerateHumanActorVideo = async () => {
    if (scenes.length === 0 || isGeneratingHumanActors) return;
    setVideoStyle('human-actors');
    setExportError(null);
    await generateHumanActorScenesForList(scenes);
  };

  const handleRegenerateHumanActorScene = async (sceneId: string) => {
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const target = scenes[idx];
    setHumanActorLoadingSceneId(sceneId);
    try {
      let activeCast =
        humanActorCastBible && humanActorCastBible.sceneAssignments?.length
          ? humanActorCastBible
          : await ensureHumanActorCastBible(scenes);
      if (!activeCast) return;

      const characterRefUrls: Record<string, string> = {};
      for (const actor of activeCast.actors) {
        if (actor.referencePortraitUrl) {
          characterRefUrls[actor.id] = actor.referencePortraitUrl;
        }
      }
      for (const s of scenes) {
        const hm = s.visual.humanActorMedia;
        if (hm?.primaryActorId && !characterRefUrls[hm.primaryActorId]) {
          const fallbackRef = hm.referencePortraitUrl || hm.keyframeUrl;
          if (fallbackRef) characterRefUrls[hm.primaryActorId] = fallbackRef;
        }
      }

      const assignment = activeCast.sceneAssignments?.find((sa) => sa.sceneIndex === idx);
      const activeActorId = assignment?.primaryActorId || activeCast.actors[0]?.id || 'actor-1';

      const res = await postJson<{ humanActorMedia: HumanActorSceneAsset }>(
        '/api/agents/generate-human-actor-scene',
        {
          sceneTitle: target.title,
          exactVisualSubject: target.visual.exactVisualSubject || target.title,
          shotPrompt: target.visual.shotPrompt || '',
          narration: target.narration || '',
          colorGrade: target.visual.colorGrade || defaultColorGrade,
          aspectRatio,
          sceneIndex: idx,
          castBible: activeCast,
          activeActorId,
          characterRefUrls,
        }
      );
      if (res.humanActorMedia) {
        const resolvedId = res.humanActorMedia.primaryActorId || activeActorId;
        const resolvedRef =
          res.humanActorMedia.referencePortraitUrl || res.humanActorMedia.keyframeUrl || '';
        if (resolvedRef && !activeCast.actors.find((a) => a.id === resolvedId)?.referencePortraitUrl) {
          activeCast = {
            ...activeCast,
            actors: activeCast.actors.map((a) =>
              a.id === resolvedId && !a.referencePortraitUrl
                ? {
                    ...a,
                    referencePortraitUrl: resolvedRef,
                    faceLockSource: a.faceLockSource || 'Auto Locked from Script Scene',
                  }
                : a
            ),
          };
          setHumanActorCastBible(activeCast);
        }
        setScenes((prev) =>
          prev.map((s) =>
            s.id === sceneId
              ? {
                  ...s,
                  visual: {
                    ...s.visual,
                    humanActorMedia: { ...res.humanActorMedia, loading: false },
                  },
                }
              : s
          )
        );
        setVideoStyle('human-actors');
      }
    } catch {
      // Keep current shot if request fails
    } finally {
      setHumanActorLoadingSceneId(null);
    }
  };

  const generateCinemaWebglScenesForList = async (
    targetScenes: StoryboardScene[]
  ): Promise<StoryboardScene[]> => {
    setIsGeneratingCinemaWebgl(true);
    const working = [...targetScenes];
    try {
      for (let i = 0; i < working.length; i++) {
        const cur = working[i];
        setCinemaWebglProgressText(
          `Directing Scene ${i + 1}/${working.length} for 9-Pass WebGL Engine (Free Google Gemini)…`
        );
        try {
          const res = await postJson<{ cinemaWebglMedia: CinemaWebglSceneAsset }>(
            '/api/agents/direct-cinema-webgl-scene',
            {
              sceneTitle: cur.title,
              narration: cur.narration,
              exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
              projectTitle: analysis?.projectTitle || 'FrameCast Cinema',
              sceneNumber: cur.sceneNumber,
              language,
              totalScenes: working.length,
            }
          );
          if (res.cinemaWebglMedia) {
            working[i] = {
              ...cur,
              visual: {
                ...cur.visual,
                cinemaWebglMedia: { ...res.cinemaWebglMedia, loading: false },
              },
            };
            setScenes([...working]);
          }
        } catch {
          // Renderer falls back to default 9-pass spec if one call fails
        }
      }
    } finally {
      setIsGeneratingCinemaWebgl(false);
      setCinemaWebglProgressText(null);
    }
    return working;
  };

  const handleGenerateCinemaWebglVideo = async () => {
    if (scenes.length === 0 || isGeneratingCinemaWebgl) return;
    setVideoStyle('cinema-webgl');
    setExportError(null);
    await generateCinemaWebglScenesForList(scenes);
  };

  const handleRegenerateCinemaWebglScene = async (sceneId: string) => {
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const target = scenes[idx];
    setCinemaWebglLoadingSceneId(sceneId);
    try {
      const res = await postJson<{ cinemaWebglMedia: CinemaWebglSceneAsset }>(
        '/api/agents/direct-cinema-webgl-scene',
        {
          sceneTitle: target.title,
          narration: target.narration,
          exactVisualSubject: target.visual.exactVisualSubject || target.title,
          projectTitle: analysis?.projectTitle || 'FrameCast Cinema',
          sceneNumber: target.sceneNumber,
          language,
          totalScenes: scenes.length,
        }
      );
      if (res.cinemaWebglMedia) {
        setScenes((prev) =>
          prev.map((s) =>
            s.id === sceneId
              ? {
                  ...s,
                  visual: {
                    ...s.visual,
                    cinemaWebglMedia: { ...res.cinemaWebglMedia, loading: false },
                  },
                }
              : s
          )
        );
        setVideoStyle('cinema-webgl');
      }
    } catch {
      // Keep current scene spec if re-direct fails
    } finally {
      setCinemaWebglLoadingSceneId(null);
    }
  };

  // Full HD Video Render + Instagram-Ready MP4 Export (Realistic HD Cinema, 3D AI Animated, Consistent Character, AI Actors, or 9-Pass WebGL Cinema 3D)
  const handleRenderFinalVideo = async (
    overrideStyle?: VideoOutputStyle,
    scenesOverride?: StoryboardScene[]
  ) => {
    const baseScenes = scenesOverride ?? scenes;
    if (baseScenes.length === 0) return;
    const chosenStyle = overrideStyle ?? videoStyle;
    setVideoStyle(chosenStyle);
    setExportError(null);
    jumpToSection('export');

    let scenesToExport = baseScenes;
    if (chosenStyle === 'cinema-webgl') {
      const missingCinema = baseScenes.some((s) => !isCinemaWebglSceneReady(s.visual.cinemaWebglMedia));
      if (missingCinema) {
        scenesToExport = await generateCinemaWebglScenesForList(baseScenes);
      }
    } else if (chosenStyle === 'character') {
      const missingChar = baseScenes.some((s) => !isCharacterSceneReady(s.visual.characterMedia));
      if (missingChar) {
        scenesToExport = await generateCharacterScenesForList(baseScenes);
      }
    } else if (chosenStyle === 'animated') {
      const missingAnim = baseScenes.some((s) => !isAnimatedSceneReady(s.visual.animatedMedia));
      if (missingAnim) {
        scenesToExport = await generateAnimatedScenesForList(baseScenes);
      }
    } else if (chosenStyle === 'realistic') {
      const missingRealistic = baseScenes.some(
        (s) =>
          !s.visual.bRollMedia ||
          (s.visual.bRollMedia.mediaKind === 'procedural' &&
            !s.visual.bRollMedia.imageUrl &&
            !s.visual.bRollMedia.videoUrl)
      );
      if (missingRealistic) {
        const working = [...baseScenes];
        const usedUrls: string[] = [];
        for (let i = 0; i < working.length; i++) {
          const cur = working[i];
          if (cur.visual.bRollMedia?.imageUrl || cur.visual.bRollMedia?.videoUrl) continue;
          setExportProgress({
            phase: 'preparing',
            percent: Math.round(((i + 1) / working.length) * 20),
            message: `Curating realistic HD footage for scene ${i + 1}/${working.length}…`,
          });
          try {
            const res = await postJson<{ bRollMedia: BRollMediaAsset }>('/api/agents/generate-broll', {
              exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
              videoSearchQuery: cur.visual.videoSearchQuery || cur.title,
              secondaryShotQuery: cur.visual.secondaryShotQuery || '',
              tertiaryShotQuery: cur.visual.tertiaryShotQuery || '',
              fallbackVideoQuery: cur.visual.fallbackVideoQuery || cur.visual.headline,
              shotPrompt: cur.visual.shotPrompt || '',
              narration: cur.narration || '',
              sceneTitle: cur.title,
              sceneIndex: i,
              excludeUrls: usedUrls,
            });
            if (res.bRollMedia) {
              for (const u of [
                res.bRollMedia.videoUrl,
                res.bRollMedia.imageUrl,
                res.bRollMedia.secondaryImageUrl,
                res.bRollMedia.tertiaryImageUrl,
              ]) {
                if (u) usedUrls.push(u);
              }
              working[i] = {
                ...cur,
                visual: { ...cur.visual, bRollMedia: { ...res.bRollMedia, loading: false } },
              };
            }
          } catch {
            // Keep existing scene backdrop if scout fails
          }
        }
        setScenes(working);
        scenesToExport = working;
      }
    }

    if (exportedBlobRef.current) {
      URL.revokeObjectURL(exportedBlobRef.current);
      exportedBlobRef.current = null;
    }
    setExportedVideo(null);

    try {
      const result = await exportFullVideo({
        scenes: scenesToExport,
        projectTitle: analysis?.projectTitle || 'FrameCast Cinema',
        showSubtitles,
        aspectRatio,
        videoStyle: chosenStyle,
        onProgress: setExportProgress,
      });
      exportedBlobRef.current = result.blobUrl;
      setExportedVideo(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to assemble video.';
      setExportError(msg);
      setExportProgress(null);
    }
  };

  // Apply Quality Director Review recommendations (individual check OR all checks) and automatically re-render the updated MP4
  const handleApplyQualityFixes = async (
    targetScope: QualityCheckItem['id'] | 'all',
    autoRenderAfter = true
  ) => {
    if (scenes.length === 0 || isApplyingQualityFixes) return;
    setIsApplyingQualityFixes(true);
    setFixingCheckId(targetScope);
    setExportError(null);

    const working: StoryboardScene[] = scenes.map((s) => ({
      ...s,
      visual: { ...s.visual },
    }));

    const attentionIds = new Set(
      (qualityReview?.checks || [])
        .filter((c) => c.status === 'attention')
        .map((c) => c.id)
    );

    const shouldFixVisuals =
      targetScope === 'footage-continuity' ||
      (targetScope === 'all' &&
        (attentionIds.has('footage-continuity') ||
          (videoStyle === 'cinema-webgl'
            ? working.some((s) => !isCinemaWebglSceneReady(s.visual.cinemaWebglMedia))
            : videoStyle === 'human-actors'
              ? working.some((s) => !isHumanActorSceneReady(s.visual.humanActorMedia))
              : videoStyle === 'character'
                ? working.some((s) => !isCharacterSceneReady(s.visual.characterMedia))
                : videoStyle === 'realistic'
                  ? working.some(
                      (s) =>
                        !s.visual.bRollMedia ||
                        (s.visual.bRollMedia.mediaKind === 'procedural' &&
                          !s.visual.bRollMedia.imageUrl &&
                          !s.visual.bRollMedia.videoUrl)
                    )
                  : working.some((s) => !isAnimatedSceneReady(s.visual.animatedMedia)))));

    const shouldFixNarration =
      targetScope === 'narration' ||
      (targetScope === 'all' &&
        (attentionIds.has('narration') ||
          Boolean(qualityReview?.suggestedScriptPolish?.length)));

    const shouldFixCinematography =
      targetScope === 'cinematography' ||
      (targetScope === 'all' && attentionIds.has('cinematography'));

    try {
      // 1. Fix Visuals / Replace Procedural Placeholders
      if (shouldFixVisuals) {
        if (videoStyle === 'cinema-webgl') {
          setQualityFixProgress('Directing 9-Pass Three.js WebGL cinema scenes (Free Gemini)…');
          const updated = await generateCinemaWebglScenesForList(working);
          for (let i = 0; i < updated.length; i++) working[i] = updated[i];
        } else if (videoStyle === 'human-actors') {
          setQualityFixProgress('Filming realistic human AI actor scenes with FLUX.1 + LTX-Video…');
          const updated = await generateHumanActorScenesForList(working);
          for (let i = 0; i < updated.length; i++) working[i] = updated[i];
        } else if (videoStyle === 'character') {
          setQualityFixProgress('Shooting consistent character scenes with Nemotron 3…');
          const updated = await generateCharacterScenesForList(working);
          for (let i = 0; i < updated.length; i++) working[i] = updated[i];
        } else if (videoStyle === 'animated') {
          setQualityFixProgress(`Generating realistic 3D animated visuals for ${working.length} scenes…`);
          for (let i = 0; i < working.length; i++) {
            const cur = working[i];
            if (targetScope === 'all' && isAnimatedSceneReady(cur.visual.animatedMedia)) {
              continue;
            }
            setQualityFixProgress(
              `Generating realistic 3D scene ${i + 1}/${working.length} (Wan 2.2 / FLUX 3D CGI / Three.js PBR)…`
            );
            try {
              const res = await postJson<{ animatedMedia: AnimatedSceneAsset }>(
                '/api/agents/generate-animated-scene',
                {
                  sceneTitle: cur.title,
                  exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
                  shotPrompt: cur.visual.shotPrompt || '',
                  narration: cur.narration || '',
                  accentHex: cur.visual.accentHex || '#38bdf8',
                  colorGrade: cur.visual.colorGrade || defaultColorGrade,
                  aspectRatio,
                  sceneIndex: i + 1,
                }
              );
              if (res.animatedMedia) {
                working[i] = {
                  ...working[i],
                  visual: {
                    ...working[i].visual,
                    animatedMedia: { ...res.animatedMedia, loading: false },
                  },
                };
                setScenes([...working]);
              }
            } catch {
              // Continue with remaining scenes
            }
          }
        } else {
          const usedUrls: string[] = [];
          for (let i = 0; i < working.length; i++) {
            const cur = working[i];
            const alreadyReal =
              cur.visual.bRollMedia &&
              cur.visual.bRollMedia.mediaKind !== 'procedural' &&
              Boolean(cur.visual.bRollMedia.imageUrl || cur.visual.bRollMedia.videoUrl);
            if (targetScope === 'all' && alreadyReal) {
              if (cur.visual.bRollMedia?.imageUrl) usedUrls.push(cur.visual.bRollMedia.imageUrl);
              if (cur.visual.bRollMedia?.videoUrl) usedUrls.push(cur.visual.bRollMedia.videoUrl);
              continue;
            }
            setQualityFixProgress(
              `Scouting authentic HD photography & footage for Scene ${i + 1}/${working.length}…`
            );
            try {
              // Broaden fallback query slightly on retry so niche/mythology/historical topics reliably land real photography
              const broadFallback =
                cur.visual.fallbackVideoQuery ||
                `${analysis?.projectTitle || ''} ancient temple heritage sculpture architecture`.trim();
              const res = await postJson<{ bRollMedia: BRollMediaAsset }>(
                '/api/agents/generate-broll',
                {
                  exactVisualSubject: cur.visual.exactVisualSubject || cur.title,
                  videoSearchQuery: cur.visual.videoSearchQuery || cur.title,
                  secondaryShotQuery: cur.visual.secondaryShotQuery || '',
                  tertiaryShotQuery: cur.visual.tertiaryShotQuery || '',
                  fallbackVideoQuery: broadFallback,
                  shotPrompt: cur.visual.shotPrompt || '',
                  narration: cur.narration || '',
                  sceneTitle: cur.title,
                  sceneIndex: i + 2,
                  excludeUrls: usedUrls,
                }
              );
              if (res.bRollMedia) {
                for (const u of [
                  res.bRollMedia.videoUrl,
                  res.bRollMedia.imageUrl,
                  res.bRollMedia.secondaryImageUrl,
                  res.bRollMedia.tertiaryImageUrl,
                ]) {
                  if (u) usedUrls.push(u);
                }
                working[i] = {
                  ...working[i],
                  visual: {
                    ...working[i].visual,
                    bRollMedia: { ...res.bRollMedia, loading: false },
                  },
                };
                setScenes([...working]);
              }
            } catch {
              // Continue scouting remaining scenes
            }
          }
        }
      }

      // 2. Apply Suggested Narration Improvements & Optimize Delivery Pacing (WPM)
      if (shouldFixNarration) {
        const polishMap = new Map<number, string>();
        for (const item of qualityReview?.suggestedScriptPolish || []) {
          if (item.revisedNarration?.trim()) {
            polishMap.set(item.sceneNumber, item.revisedNarration.trim());
          }
        }

        const avgWpm = qualityReview?.averageWpm ?? 110;
        const targetWpm = language === 'ml' ? 105 : language === 'de' ? 135 : 145;
        const paceDirective =
          avgWpm < targetWpm - 15
            ? 'brisk, energetic, crisp documentary pace with minimal pauses'
            : avgWpm > targetWpm + 20
              ? 'calm, measured, unhurried documentary pace with clear breathing room'
              : 'natural, well-paced broadcast delivery';

        // Re-voice polished scenes + any scenes needing pacing adjustment or missing audio
        const indicesToRevoice: number[] = [];
        for (let i = 0; i < working.length; i++) {
          const sc = working[i];
          const revised = polishMap.get(sc.sceneNumber);
          if (revised) {
            working[i] = { ...sc, narration: revised, audioLoading: true, audioError: undefined };
            indicesToRevoice.push(i);
          } else if (attentionIds.has('narration') || !sc.audioDataUrl) {
            working[i] = { ...sc, audioLoading: true, audioError: undefined };
            indicesToRevoice.push(i);
          }
        }
        setScenes([...working]);

        let voicedDone = 0;
        const revoiceOne = async (idx: number) => {
          const sc = working[idx];
          try {
            const voiceRes = await postJson<{ audioDataUrl: string; durationSec: number }>(
              '/api/agents/generate-voice',
              {
                text: sc.narration,
                voiceName: voicePersona,
                style: `${currentVoiceStyle}; ${sc.emotion} tone; ${paceDirective}`,
                expressive: expressiveTts,
                language,
              }
            );
            working[idx] = {
              ...working[idx],
              audioDataUrl: voiceRes.audioDataUrl,
              actualAudioDurationSec: voiceRes.durationSec,
              audioLoading: false,
              audioError: undefined,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Re-voicing failed.';
            working[idx] = { ...working[idx], audioLoading: false, audioError: msg };
          }
          voicedDone += 1;
          setScenes([...working]);
          setQualityFixProgress(
            `Applied script polish & re-voiced ${voicedDone}/${indicesToRevoice.length} scenes (${paceDirective.split(' ')[0]} pace)…`
          );
        };

        for (let i = 0; i < indicesToRevoice.length; i += 2) {
          const batch = [revoiceOne(indicesToRevoice[i])];
          if (i + 1 < indicesToRevoice.length) {
            batch.push(revoiceOne(indicesToRevoice[i + 1]));
          }
          await Promise.all(batch);
        }

        if (polishMap.size > 0) {
          setAppliedPolishScenes(Array.from(polishMap.keys()));
        }
      }

      // 3. Re-Balance Cinematography (Camera Motion & Overlay Variety)
      if (shouldFixCinematography) {
        setQualityFixProgress('Balancing camera movements & editorial overlays across all scenes…');
        const motions: CameraMotionType[] = [
          'dolly-in',
          'pan-right',
          'crane-up',
          'pan-left',
          'orbit-zoom',
        ];
        const overlays: CinemaOverlayStyle[] = [
          'title-card',
          'lower-third',
          'clean-cinema',
          'metric-callout',
          'lower-third',
          'clean-cinema',
        ];
        for (let i = 0; i < working.length; i++) {
          working[i] = {
            ...working[i],
            visual: {
              ...working[i].visual,
              cameraMotion: motions[i % motions.length],
              overlayStyle: overlays[i % overlays.length],
            },
          };
        }
        setScenes([...working]);
      }

      // 4. Re-Run Quality Director Review on updated scenes
      setQualityFixProgress('Re-validating updated video with Quality Director Agent…');
      await runQualityReview(analysis?.projectTitle || 'FrameCast Cinema', working, videoStyle);

      // 5. Automatically Re-Render the Instagram-Ready MP4 video with all applied changes
      if (autoRenderAfter) {
        setQualityFixProgress('Re-rendering updated Instagram-ready MP4 video…');
        await handleRenderFinalVideo(videoStyle, working);
      }
    } finally {
      setIsApplyingQualityFixes(false);
      setFixingCheckId(null);
      setQualityFixProgress(null);
    }
  };

  const completedStagesCount = stages.filter((s) => s.status === 'done').length;
  const activeRunningStage = stages.find((s) => s.status === 'running');

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      <TopBar
        activeSection={activeSection}
        onJumpToSection={jumpToSection}
        onPrimaryAction={handleRunPipeline}
        isPipelineRunning={isPipelineRunning}
      />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-12">
        {/* Global Error Banner */}
        {pipelineError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 px-4 py-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
              <span>{pipelineError}</span>
            </div>
            <button
              type="button"
              onClick={() => setPipelineError(null)}
              className="text-xs font-medium text-red-700 hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* SECTION 1: CINEMA DIRECTOR CONTROLS & LIVE HD VIDEO MONITOR */}
        <section id="studio" className="scroll-mt-20 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                Agentic Realistic Video Studio
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                Turn any brief, document, or URL into a full-screen realistic HD video with multi-shot cuts, film color grading, and multilingual AI voiceover.
              </p>
            </div>
            <div className="text-xs text-slate-500">
              Free AI Stack · Gemini 4 Hydrogen · Gemini 3.5 Flash Lite · Gemini 3.8 TTS · H.264 MP4
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left 5 Columns: Cinema Format, Voiceover & Source Input */}
            <div className="lg:col-span-5">
              <StudioComposerPanel
                videoStyle={videoStyle}
                onVideoStyleChange={setVideoStyle}
                voicePersona={voicePersona}
                onVoicePersonaChange={setVoicePersona}
                expressiveTts={expressiveTts}
                onExpressiveTtsChange={setExpressiveTts}
                defaultColorGrade={defaultColorGrade}
                onDefaultColorGradeChange={setDefaultColorGrade}
                defaultOverlayStyle={defaultOverlayStyle}
                onDefaultOverlayStyleChange={setDefaultOverlayStyle}
                aspectRatio={aspectRatio}
                onAspectRatioChange={setAspectRatio}
                language={language}
                onLanguageChange={setLanguage}
                sourceMode={sourceMode}
                onSourceModeChange={setSourceMode}
                rawText={rawText}
                onRawTextChange={setRawText}
                sourceUrl={sourceUrl}
                onSourceUrlChange={setSourceUrl}
                uploadedFile={uploadedFile}
                onUploadDocumentFile={setUploadedFile}
                targetDurationSec={targetDurationSec}
                onTargetDurationSecChange={setTargetDurationSec}
                sceneCount={sceneCount}
                onSceneCountChange={setSceneCount}
                tone={tone}
                onToneChange={setTone}
                characterNameHint={characterNameHint}
                onCharacterNameHintChange={setCharacterNameHint}
                characterDescriptionHint={characterDescriptionHint}
                onCharacterDescriptionHintChange={setCharacterDescriptionHint}
                attachedCharacters={attachedCharacters}
                onAttachedCharactersChange={(chars) => {
                  setAttachedCharacters(chars);
                  // Reset stale characterBible when user swaps cast portraits
                  setCharacterBible(null);
                }}
                directAnimateMode={directAnimateMode}
                onDirectAnimateModeChange={setDirectAnimateMode}
                characterBible={characterBible}
                humanActorCastBible={humanActorCastBible}
                castingStyleHint={castingStyleHint}
                onCastingStyleHintChange={setCastingStyleHint}
                isGeneratingHumanActors={isGeneratingHumanActors}
                onRecastHumanActors={handleRecastHumanActors}
                nemotronDirectorLabel={nemotronDirectorLabel}
                isPipelineRunning={isPipelineRunning}
                onRunPipeline={handleRunPipeline}
              />
            </div>

            {/* Right 7 Columns: Live Full-Screen Cinema Monitor + Compact Pipeline Progress */}
            <div className="lg:col-span-7 space-y-6 lg:sticky lg:top-20">
              <VideoMonitor
                projectTitle={analysis?.projectTitle || 'FrameCast Studio'}
                scenes={scenes}
                activeSceneIndex={activeSceneIndex}
                onSelectSceneIndex={setActiveSceneIndex}
                defaultColorGrade={defaultColorGrade}
                defaultOverlayStyle={defaultOverlayStyle}
                aspectRatio={aspectRatio}
                language={language}
                videoStyle={videoStyle}
                onVideoStyleChange={setVideoStyle}
                isGeneratingAnimation={isGeneratingAnimation}
                onGenerateAnimatedVideo={handleGenerateAnimatedVideo}
                isGeneratingCharacters={isGeneratingCharacters}
                onGenerateCharacterVideo={handleGenerateCharacterVideo}
                characterBible={characterBible}
                isGeneratingHumanActors={isGeneratingHumanActors}
                onGenerateHumanActorVideo={handleGenerateHumanActorVideo}
                humanActorCastBible={humanActorCastBible}
                isGeneratingCinemaWebgl={isGeneratingCinemaWebgl}
                onGenerateCinemaWebglVideo={handleGenerateCinemaWebglVideo}
                showSubtitles={showSubtitles}
                onToggleSubtitles={() => setShowSubtitles((s) => !s)}
              />

              {/* Compact Live 7-Stage Pipeline Progress */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isPipelineRunning ? (
                      <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                    ) : completedStagesCount === stages.length ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : null}
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-slate-900 truncate">
                        {activeRunningStage
                          ? activeRunningStage.label
                          : completedStagesCount === stages.length
                            ? 'All 7 Cinema Agent Stages Complete'
                            : 'Live 7-Stage Cinema Pipeline'}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        {activeRunningStage
                          ? activeRunningStage.detail
                          : completedStagesCount === stages.length
                            ? 'Preview above, adjust shots below, or render your final MP4.'
                            : 'All 7 autonomous cinema agents update live as your video is directed.'}
                      </p>
                    </div>
                  </div>

                  <span className="font-mono text-xs text-slate-600 tabular-nums shrink-0">
                    {completedStagesCount} / {stages.length} stages
                  </span>
                </div>

                <div className="grid grid-cols-7 gap-1.5">
                  {stages.map((st) => (
                    <div
                      key={st.id}
                      title={`${st.label}: ${st.status}`}
                      className={`h-1.5 rounded-full transition-colors ${
                        st.status === 'done'
                          ? 'bg-emerald-500'
                          : st.status === 'running'
                            ? 'bg-blue-600'
                            : st.status === 'error'
                              ? 'bg-red-500'
                              : 'bg-slate-200'
                      }`}
                    />
                  ))}
                </div>

                {recentRuns.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-1.5">
                    <div className="text-xs font-medium text-slate-500">Recent Productions</div>
                    {recentRuns.slice(0, 3).map((run) => (
                      <div
                        key={run.id}
                        className="flex items-center justify-between gap-4 text-xs text-slate-700"
                      >
                        <span className="font-medium truncate">{run.title}</span>
                        <span className="text-slate-500 font-mono tabular-nums shrink-0">
                          {run.sceneCount} scenes · {run.durationSec}s · {run.voice}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        <hr className="border-slate-200" />

        {/* SECTION 2: 7-STAGE CINEMA AGENT WORKFLOW */}
        <section id="pipeline" className="scroll-mt-20">
          <PipelineBoard
            stages={stages}
            analysis={analysis}
            scenes={scenes}
            ffmpegAvailable={ffmpegAvailable}
            onRunPipeline={handleRunPipeline}
            onRetryQualityReview={() =>
              runQualityReview(analysis?.projectTitle || 'FrameCast Cinema', scenes)
            }
            isPipelineRunning={isPipelineRunning}
          />
        </section>

        <hr className="border-slate-200" />

        {/* SECTION 3: CINEMA STORYBOARD & SHOT EDITOR */}
        <section id="storyboard" className="scroll-mt-20">
          <StoryboardEditor
            scenes={scenes}
            videoStyle={videoStyle}
            bRollLoadingSceneId={bRollLoadingSceneId}
            animLoadingSceneId={animLoadingSceneId}
            charLoadingSceneId={charLoadingSceneId}
            humanActorLoadingSceneId={humanActorLoadingSceneId}
            cinemaWebglLoadingSceneId={cinemaWebglLoadingSceneId}
            onUpdateScene={handleUpdateScene}
            onRegenerateSceneVoice={(sceneId) => handleRegenerateSceneVoice(sceneId)}
            onRegenerateSceneBRoll={handleRegenerateSceneBRoll}
            onRegenerateSceneAnimation={handleRegenerateSceneAnimation}
            onRegenerateCharacterScene={handleRegenerateCharacterScene}
            onRegenerateHumanActorScene={handleRegenerateHumanActorScene}
            onRegenerateCinemaWebglScene={handleRegenerateCinemaWebglScene}
            onPreviewSceneInStudio={(index) => {
              setActiveSceneIndex(index);
              jumpToSection('studio');
            }}
            onGoToStudio={() => jumpToSection('studio')}
          />
        </section>

        <hr className="border-slate-200" />

        {/* SECTION 4: QUALITY DIRECTOR REVIEW & FINAL MP4 EXPORT */}
        <section id="export" className="scroll-mt-20">
          <ExportAndReviewPanel
            projectTitle={analysis?.projectTitle || 'FrameCast Cinema'}
            scenes={scenes}
            aspectRatio={aspectRatio}
            language={language}
            videoStyle={videoStyle}
            onVideoStyleChange={setVideoStyle}
            isGeneratingAnimation={isGeneratingAnimation}
            animationProgressText={animationProgressText}
            onGenerateAnimatedVideo={handleGenerateAnimatedVideo}
            characterBible={characterBible}
            isGeneratingCharacters={isGeneratingCharacters}
            characterProgressText={characterProgressText}
            onGenerateCharacterVideo={handleGenerateCharacterVideo}
            humanActorCastBible={humanActorCastBible}
            isGeneratingHumanActors={isGeneratingHumanActors}
            humanActorsProgressText={humanActorsProgressText}
            onGenerateHumanActorVideo={handleGenerateHumanActorVideo}
            isGeneratingCinemaWebgl={isGeneratingCinemaWebgl}
            cinemaWebglProgressText={cinemaWebglProgressText}
            onGenerateCinemaWebglVideo={handleGenerateCinemaWebglVideo}
            qualityReview={qualityReview}
            isReviewLoading={isReviewLoading}
            isApplyingQualityFixes={isApplyingQualityFixes}
            fixingCheckId={fixingCheckId}
            qualityFixProgress={qualityFixProgress}
            appliedPolishScenes={appliedPolishScenes}
            onRunQualityReview={() =>
              runQualityReview(analysis?.projectTitle || 'FrameCast Cinema', scenes, videoStyle)
            }
            onApplyScriptPolish={handleApplyScriptPolish}
            onApplyQualityFixes={handleApplyQualityFixes}
            exportProgress={exportProgress}
            exportedVideo={exportedVideo}
            exportError={exportError}
            ffmpegAvailable={ffmpegAvailable}
            onRenderFinalVideo={(overrideStyle) => handleRenderFinalVideo(overrideStyle)}
            onGoToStudio={() => jumpToSection('studio')}
          />
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>FrameCast Studio · Agentic Realistic Video Production</span>
          <span>Powered by Free-Tier Gemini 4 Hydrogen, Gemini 3.8 TTS, Wikimedia & NASA HD Media, and FFmpeg MP4</span>
        </div>
      </footer>
    </div>
  );
}
