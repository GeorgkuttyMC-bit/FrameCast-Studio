import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Loader2 } from 'lucide-react';
import { ExportAndReviewPanel } from './components/ExportAndReviewPanel';
import { PipelineBoard } from './components/PipelineBoard';
import { StoryboardEditor } from './components/StoryboardEditor';
import { StudioComposerPanel } from './components/StudioComposerPanel';
import { TopBar } from './components/TopBar';
import { VideoMonitor } from './components/VideoMonitor';
import { DEFAULT_FACE_LANDMARKS, PRESENTER_PRESETS, SAMPLE_BRIEFS } from './data/presets';
import { ExportedVideoResult, exportFullVideo, ExportProgress } from './engine/videoComposer';
import {
  AgentStageId,
  AgentStageState,
  ContentAnalysisResult,
  FaceLandmarks,
  PresenterFraming,
  QualityReviewResult,
  SavedProjectSummary,
  StoryboardScene,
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
    detail: 'Waiting for source brief, document upload, or public URL.',
  },
  {
    id: 'content-analysis',
    label: '2. Script & Summary',
    agentGroup: 'Content Processing Agent',
    modelLabel: 'gemini-4-hydrogen',
    status: 'idle',
    detail: 'Generates executive summary, takeaways, and spoken presenter script.',
  },
  {
    id: 'storyboard',
    label: '3. Storyboard Timeline',
    agentGroup: 'Storyboard Agent',
    modelLabel: 'gemini-4-hydrogen',
    status: 'idle',
    detail: 'Splits script into timed scenes with framing and emotion cues.',
  },
  {
    id: 'presenter-landmarks',
    label: '4A. Presenter Face Tracker',
    agentGroup: 'Presenter Generation',
    modelLabel: 'Gemini Vision + Neural Mesh',
    status: 'idle',
    detail: 'Maps eyes, brows, upper/lower lips, and chin on the attached face photo.',
  },
  {
    id: 'visual-assets',
    label: '4B. Slides & Motion B-Roll',
    agentGroup: 'Visual Asset Agent',
    modelLabel: 'gemini-4-hydrogen + HD Canvas',
    status: 'idle',
    detail: 'Builds slides, data charts, architecture diagrams, and motion graphics.',
  },
  {
    id: 'voice-tts',
    label: '4C. Voice Generation',
    agentGroup: 'TTS Engine',
    modelLabel: 'gemini-3.8-flash-lite-tts',
    status: 'idle',
    detail: 'Synthesizes 24kHz WAV narration audio files for each scene.',
  },
  {
    id: 'video-composer',
    label: '5. Video Composer',
    agentGroup: 'Assembly & Compositing',
    modelLabel: 'HD Canvas + FFmpeg H.264',
    status: 'idle',
    detail: 'Composites talking presenter, animated visuals, captions, and audio into MP4.',
  },
  {
    id: 'quality-review',
    label: '6. Quality Review Agent',
    agentGroup: 'Gemini Validation',
    modelLabel: 'gemini-4-hydrogen',
    status: 'idle',
    detail: 'Audits lip-sync tracking, speaking pace (WPM), and visual contrast.',
  },
];

const RECENT_STORAGE_KEY = 'framecast_recent_runs_v1';

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data as T;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('studio');
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);

  // Presenter & voice state
  const defaultPreset = PRESENTER_PRESETS[0];
  const [presenterName, setPresenterName] = useState(defaultPreset.name);
  const [presenterImageSrc, setPresenterImageSrc] = useState(defaultPreset.imageUrl);
  const [isCustomFace, setIsCustomFace] = useState(false);
  const [landmarks, setLandmarks] = useState<FaceLandmarks>(DEFAULT_FACE_LANDMARKS);
  const [isAnalyzingFace, setIsAnalyzingFace] = useState(false);
  const [voicePersona, setVoicePersona] = useState<VoicePersona>(defaultPreset.recommendedVoice);
  const [voiceStyle, setVoiceStyle] = useState(defaultPreset.voiceStyle);
  const [expressiveTts, setExpressiveTts] = useState(false);
  const [defaultFraming, setDefaultFraming] = useState<PresenterFraming>('split');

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

  // Quality review & export state
  const [qualityReview, setQualityReview] = useState<QualityReviewResult | null>(null);
  const [isReviewLoading, setIsReviewLoading] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportedVideo, setExportedVideo] = useState<ExportedVideoResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Recent projects list in localStorage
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
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.ffmpegAvailable === 'boolean') {
          setFfmpegAvailable(d.ffmpegAvailable);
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

  const updateStage = useCallback(
    (id: AgentStageId, patch: Partial<AgentStageState>) => {
      setStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    },
    []
  );

  // Analyze facial landmarks with Gemini Vision
  const analyzePresenterFace = useCallback(
    async (src: string, custom: boolean): Promise<FaceLandmarks> => {
      setIsAnalyzingFace(true);
      try {
        const payload = custom ? { imageDataUrl: src } : { localAssetPath: src };
        const resp = await postJson<{ landmarks: FaceLandmarks }>('/api/agents/analyze-face', payload);
        if (resp.landmarks && resp.landmarks.mouthCenter) {
          setLandmarks(resp.landmarks);
          return resp.landmarks;
        }
        return landmarks;
      } catch {
        // Keep current fallback landmarks so user can still animate smoothly
        return landmarks;
      } finally {
        setIsAnalyzingFace(false);
      }
    },
    [landmarks]
  );

  const handleSelectPresetPresenter = (presetId: string) => {
    const preset = PRESENTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setPresenterName(preset.name);
    setPresenterImageSrc(preset.imageUrl);
    setIsCustomFace(false);
    setVoicePersona(preset.recommendedVoice);
    setVoiceStyle(preset.voiceStyle);
    analyzePresenterFace(preset.imageUrl, false);
  };

  const handleUploadFaceDataUrl = (dataUrl: string, label: string) => {
    setPresenterImageSrc(dataUrl);
    setPresenterName(label);
    setIsCustomFace(true);
    analyzePresenterFace(dataUrl, true);
  };

  // Run Quality Review Agent
  const runQualityReview = useCallback(
    async (
      currentTitle: string,
      currentScenes: StoryboardScene[],
      currentLandmarks: FaceLandmarks
    ) => {
      if (currentScenes.length === 0) return;
      const t0 = performance.now();
      setIsReviewLoading(true);
      updateStage('quality-review', {
        status: 'running',
        detail: 'Validating lip-sync tracking, WPM pacing, and visual balance...',
      });
      try {
        const review = await postJson<QualityReviewResult>('/api/agents/quality-review', {
          projectTitle: currentTitle,
          scenes: currentScenes.map((s) => ({
            sceneNumber: s.sceneNumber,
            title: s.title,
            narration: s.narration,
            framing: s.framing,
            estimatedDurationSec: s.estimatedDurationSec,
            actualAudioDurationSec: s.actualAudioDurationSec,
            hasAudio: Boolean(s.audioDataUrl),
            visualKind: s.visual.kind,
          })),
          faceLandmarks: currentLandmarks,
        });
        setQualityReview(review);
        updateStage('quality-review', {
          status: 'done',
          durationMs: performance.now() - t0,
          detail: `${review.averageWpm} WPM · ${review.overallVerdict === 'ready' ? 'Broadcast Ready' : 'Polish suggestions available'}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Quality review failed.';
        updateStage('quality-review', { status: 'error', detail: msg });
      } finally {
        setIsReviewLoading(false);
      }
    },
    [updateStage]
  );

  // Full Multi-Agent Pipeline Orchestrator
  const handleRunPipeline = async () => {
    setPipelineError(null);
    setIsPipelineRunning(true);
    setQualityReview(null);
    setExportProgress(null);
    setExportError(null);
    setStages(
      INITIAL_STAGES.map((s) =>
        s.id === 'voice-tts'
          ? {
              ...s,
              modelLabel: expressiveTts ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
            }
          : s
      )
    );

    try {
      // Stage 1: Content Processing Agent — Extraction
      const t1 = performance.now();
      updateStage('content-extract', {
        status: 'running',
        detail:
          sourceMode === 'file'
            ? `Extracting text from ${uploadedFile?.name || 'uploaded document'}...`
            : sourceMode === 'url'
              ? `Reading public URL with Gemini URL Context...`
              : 'Normalizing source text brief...',
      });

      const extractRes = await postJson<{ extractedText: string; charCount: number }>(
        '/api/agents/extract-content',
        {
          rawText: sourceMode === 'text' ? rawText : undefined,
          url: sourceMode === 'url' ? sourceUrl : undefined,
          fileName: sourceMode === 'file' ? uploadedFile?.name : undefined,
          fileBase64: sourceMode === 'file' ? uploadedFile?.base64 : undefined,
          fileMimeType: sourceMode === 'file' ? uploadedFile?.mimeType : undefined,
        }
      );

      updateStage('content-extract', {
        status: 'done',
        durationMs: performance.now() - t1,
        detail: `Extracted ${extractRes.charCount.toLocaleString()} characters of structured content.`,
      });

      // Stage 2: Content Processing Agent — Gemini Analysis & Script
      const t2 = performance.now();
      updateStage('content-analysis', {
        status: 'running',
        detail: 'Analyzing key takeaways and drafting spoken presenter script...',
      });

      const analysisRes = await postJson<ContentAnalysisResult>('/api/agents/analyze-and-script', {
        extractedText: extractRes.extractedText,
        targetDurationSec,
        tone,
      });

      setAnalysis(analysisRes);
      updateStage('content-analysis', {
        status: 'done',
        durationMs: performance.now() - t2,
        detail: `Generated "${analysisRes.projectTitle}" (${analysisRes.keyTakeaways.length} takeaways).`,
      });

      // Stage 3: Storyboard & Visual Asset Blueprints
      const t3 = performance.now();
      updateStage('storyboard', {
        status: 'running',
        detail: `Building ${sceneCount}-scene storyboard and narration timeline...`,
      });
      updateStage('visual-assets', {
        status: 'running',
        detail: 'Designing slide layouts, animated charts, and B-roll motion specs...',
      });

      const storyboardRes = await postJson<{ scenes: StoryboardScene[] }>('/api/agents/storyboard', {
        projectTitle: analysisRes.projectTitle,
        summary: analysisRes.summary,
        presentationScript: analysisRes.presentationScript,
        keyTakeaways: analysisRes.keyTakeaways,
        sceneCount,
        preferredFraming: defaultFraming,
      });

      const initialScenes = storyboardRes.scenes.map((s) => ({
        ...s,
        audioLoading: true,
      }));
      setScenes(initialScenes);
      setActiveSceneIndex(0);

      updateStage('storyboard', {
        status: 'done',
        durationMs: performance.now() - t3,
        detail: `Created ${initialScenes.length} synchronized scenes on the narration timeline.`,
      });
      updateStage('visual-assets', {
        status: 'done',
        durationMs: performance.now() - t3,
        detail: `Prepared ${initialScenes.length} HD visual scenes (${initialScenes.map((s) => s.visual.kind).join(', ')}).`,
      });

      // Stage 4: Parallel Presenter Vision Tracking + Voice Synthesis
      const t4Face = performance.now();
      updateStage('presenter-landmarks', {
        status: 'running',
        detail: 'Running Gemini Vision landmark detection on attached presenter face...',
      });

      const t4Voice = performance.now();
      updateStage('voice-tts', {
        status: 'running',
        detail: `Synthesizing ${initialScenes.length} scene audio tracks with ${voicePersona} (${expressiveTts ? 'Flash TTS' : 'Flash Lite TTS'})...`,
      });

      const facePromise = analyzePresenterFace(presenterImageSrc, isCustomFace).then((lm) => {
        updateStage('presenter-landmarks', {
          status: 'done',
          durationMs: performance.now() - t4Face,
          detail: `Face landmarks locked (${Math.round(lm.confidence * 100)}% confidence) for real-time lip-sync.`,
        });
        return lm;
      });

      // Synthesize scenes cleanly (2 at a time to stay respectful of free-tier rate limits)
      const voicedScenes: StoryboardScene[] = [...initialScenes];
      let voicedOk = 0;

      const synthesizeOne = async (idx: number) => {
        const scene = voicedScenes[idx];
        try {
          const voiceRes = await postJson<{
            audioDataUrl: string;
            durationSec: number;
          }>('/api/agents/generate-voice', {
            text: scene.narration,
            voiceName: voicePersona,
            style: `${voiceStyle}; ${scene.emotion} tone`,
            expressive: expressiveTts,
          });
          voicedScenes[idx] = {
            ...scene,
            audioDataUrl: voiceRes.audioDataUrl,
            actualAudioDurationSec: voiceRes.durationSec,
            audioLoading: false,
            audioError: undefined,
          };
          voicedOk += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'TTS failed';
          voicedScenes[idx] = {
            ...scene,
            audioLoading: false,
            audioError: msg,
          };
        }
        setScenes([...voicedScenes]);
        updateStage('voice-tts', {
          status: 'running',
          detail: `Synthesized ${voicedOk} of ${voicedScenes.length} WAV narration tracks...`,
        });
      };

      const voicePromise = (async () => {
        for (let i = 0; i < voicedScenes.length; i += 2) {
          const batch = [synthesizeOne(i)];
          if (i + 1 < voicedScenes.length) {
            batch.push(synthesizeOne(i + 1));
          }
          await Promise.all(batch);
        }
        updateStage('voice-tts', {
          status: voicedOk > 0 ? 'done' : 'error',
          durationMs: performance.now() - t4Voice,
          detail:
            voicedOk > 0
              ? `${voicedOk}/${voicedScenes.length} 24kHz WAV tracks ready (${voicedScenes.reduce((s, x) => s + (x.actualAudioDurationSec || x.estimatedDurationSec), 0).toFixed(1)}s total).`
              : 'Voice synthesis encountered an error. You can retry per scene in Storyboard.',
        });
      })();

      const [lockedLandmarks] = await Promise.all([facePromise, voicePromise]);

      // Stage 5: Video Composer Ready
      const totalDur = voicedScenes.reduce(
        (acc, s) => acc + (s.actualAudioDurationSec || s.estimatedDurationSec || 6),
        0
      );
      updateStage('video-composer', {
        status: 'done',
        detail: `HD 1280x720 timeline assembled (${totalDur.toFixed(1)}s). Ready for live playback & FFmpeg MP4 export.`,
      });

      // Stage 6: Quality Review Agent (Gemini Validation)
      await runQualityReview(analysisRes.projectTitle, voicedScenes, lockedLandmarks);

      // Save lightweight summary in localStorage
      const nextSummary: SavedProjectSummary = {
        id: `${Date.now()}`,
        title: analysisRes.projectTitle,
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        sceneCount: voicedScenes.length,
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
      const message = err instanceof Error ? err.message : 'Agentic pipeline failed.';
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
          style: `${voiceStyle}; ${target.emotion} tone`,
          expressive: expressiveTts,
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

  const handleApplyScriptPolish = (sceneNumber: number, revisedNarration: string) => {
    const target = scenes.find((s) => s.sceneNumber === sceneNumber);
    if (!target) return;
    handleRegenerateSceneVoice(target.id, revisedNarration);
  };

  // Full HD Video Render + FFmpeg MP4 Export
  const handleRenderFinalVideo = async () => {
    if (scenes.length === 0) return;
    setExportError(null);
    setActiveTab('export');

    if (exportedBlobRef.current) {
      URL.revokeObjectURL(exportedBlobRef.current);
      exportedBlobRef.current = null;
    }
    setExportedVideo(null);

    try {
      const result = await exportFullVideo({
        scenes,
        projectTitle: analysis?.projectTitle || 'FrameCast Studio Presentation',
        presenterName,
        presenterImageSrc,
        landmarks,
        showSubtitles,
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

  const completedStagesCount = stages.filter((s) => s.status === 'done').length;
  const activeRunningStage = stages.find((s) => s.status === 'running');

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onPrimaryAction={() => {
          if (activeTab === 'export' && scenes.length > 0) {
            handleRenderFinalVideo();
          } else {
            handleRunPipeline();
          }
        }}
        isPipelineRunning={isPipelineRunning}
        hasGeneratedScenes={scenes.length > 0}
      />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-8">
        {/* Global Error Banner (never silent) */}
        {pipelineError && (
          <div
            role="alert"
            className="mb-6 flex items-start justify-between gap-4 px-4 py-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800"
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

        {/* VIEW 1: STUDIO WORKSPACE */}
        {activeTab === 'studio' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                  Agentic Presenter Video Studio
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Attach a presenter face photo and content source to generate a lip-synced HD presentation video using free Gemini models.
                </p>
              </div>
              <div className="text-xs text-slate-500">
                Free Stack · Gemini 4 Hydrogen · Gemini 3.8 TTS · {ffmpegAvailable ? 'FFmpeg H.264 MP4' : 'HD WebM'}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left 5 Columns: Face & Source Input Controls */}
              <div className="lg:col-span-5">
                <StudioComposerPanel
                  presenterName={presenterName}
                  onPresenterNameChange={setPresenterName}
                  presenterImageSrc={presenterImageSrc}
                  isCustomFace={isCustomFace}
                  onSelectPresetPresenter={handleSelectPresetPresenter}
                  onUploadFaceDataUrl={handleUploadFaceDataUrl}
                  landmarks={landmarks}
                  isAnalyzingFace={isAnalyzingFace}
                  voicePersona={voicePersona}
                  onVoicePersonaChange={setVoicePersona}
                  expressiveTts={expressiveTts}
                  onExpressiveTtsChange={setExpressiveTts}
                  defaultFraming={defaultFraming}
                  onDefaultFramingChange={setDefaultFraming}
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
                  isPipelineRunning={isPipelineRunning}
                  onRunPipeline={handleRunPipeline}
                />
              </div>

              {/* Right 7 Columns: Live Broadcast Monitor + Agent Execution Strip */}
              <div className="lg:col-span-7 space-y-6 lg:sticky lg:top-24">
                <VideoMonitor
                  projectTitle={analysis?.projectTitle || 'FrameCast Studio'}
                  presenterName={presenterName}
                  presenterImageSrc={presenterImageSrc}
                  landmarks={landmarks}
                  scenes={scenes}
                  activeSceneIndex={activeSceneIndex}
                  onSelectSceneIndex={setActiveSceneIndex}
                  defaultFraming={defaultFraming}
                  showSubtitles={showSubtitles}
                  onToggleSubtitles={() => setShowSubtitles((s) => !s)}
                />

                {/* Live Multi-Agent Progress Strip */}
                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      {isPipelineRunning ? (
                        <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                      ) : completedStagesCount === stages.length ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : null}
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900">
                          {activeRunningStage
                            ? activeRunningStage.label
                            : completedStagesCount === stages.length
                              ? 'All 8 Agent Stages Complete'
                              : 'Multi-Agent Execution Pipeline'}
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {activeRunningStage
                            ? activeRunningStage.detail
                            : completedStagesCount === stages.length
                              ? 'Preview your animated talking presenter above, edit scenes, or render your final MP4.'
                              : 'Content Extractor -> Script Agent -> Storyboard -> Face Vision + TTS + Visuals -> FFmpeg -> Quality Review'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono text-xs text-slate-500 tabular-nums">
                        {completedStagesCount}/{stages.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab('pipeline')}
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
                      >
                        <span>Inspect Graph</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Clean segmented progress bar */}
                  <div className="grid grid-cols-8 gap-1.5">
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

                  {/* Contextual Next-Step Actions once video is generated */}
                  {scenes.length > 0 && !isPipelineRunning && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                      <div className="text-xs text-slate-600">
                        <span className="font-medium text-slate-900">{analysis?.projectTitle}</span>
                        {' · '}
                        <span className="font-mono tabular-nums">{scenes.length} scenes</span>
                        {qualityReview && (
                          <>
                            {' · '}
                            <span className="font-mono tabular-nums">{qualityReview.averageWpm} WPM</span>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab('storyboard')}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                        >
                          Edit Storyboard
                        </button>
                        <button
                          type="button"
                          onClick={handleRenderFinalVideo}
                          className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
                        >
                          Assemble & Export MP4
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* Recent Runs History (clean compact table) */}
                {recentRuns.length > 0 && (
                  <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900">Recent Studio Productions</h2>
                    <div className="divide-y divide-slate-100">
                      {recentRuns.map((run) => (
                        <div
                          key={run.id}
                          className="py-2 flex items-center justify-between gap-4 text-xs"
                        >
                          <span className="font-medium text-slate-800 truncate">{run.title}</span>
                          <span className="text-slate-500 font-mono tabular-nums shrink-0">
                            {run.sceneCount} scenes · {run.durationSec}s · {run.voice} · {run.updatedAt}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </div>
          </div>
        )}

        {/* VIEW 2: PIPELINE & ARCHITECTURE */}
        {activeTab === 'pipeline' && (
          <PipelineBoard
            stages={stages}
            analysis={analysis}
            landmarks={landmarks}
            scenes={scenes}
            ffmpegAvailable={ffmpegAvailable}
            onRunPipeline={handleRunPipeline}
            isPipelineRunning={isPipelineRunning}
          />
        )}

        {/* VIEW 3: STORYBOARD & SCRIPT EDITOR */}
        {activeTab === 'storyboard' && (
          <StoryboardEditor
            scenes={scenes}
            onUpdateScene={handleUpdateScene}
            onRegenerateSceneVoice={(sceneId) => handleRegenerateSceneVoice(sceneId)}
            onPreviewSceneInStudio={(index) => {
              setActiveSceneIndex(index);
              setActiveTab('studio');
            }}
            onGoToStudio={() => setActiveTab('studio')}
          />
        )}

        {/* VIEW 4: QUALITY REVIEW & FINAL MP4 EXPORT */}
        {activeTab === 'export' && (
          <ExportAndReviewPanel
            projectTitle={analysis?.projectTitle || 'FrameCast Studio Video'}
            scenes={scenes}
            qualityReview={qualityReview}
            isReviewLoading={isReviewLoading}
            onRunQualityReview={() =>
              runQualityReview(
                analysis?.projectTitle || 'FrameCast Studio Video',
                scenes,
                landmarks
              )
            }
            onApplyScriptPolish={handleApplyScriptPolish}
            exportProgress={exportProgress}
            exportedVideo={exportedVideo}
            exportError={exportError}
            ffmpegAvailable={ffmpegAvailable}
            onRenderFinalVideo={handleRenderFinalVideo}
            onGoToStudio={() => setActiveTab('studio')}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-[1440px] mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>FrameCast Studio · Agentic Talking-Presenter Video Production</span>
          <span>Powered by Free-Tier Gemini 4 Hydrogen, Gemini 3.8 TTS, and FFmpeg MP4 Assembly</span>
        </div>
      </footer>
    </div>
  );
}
