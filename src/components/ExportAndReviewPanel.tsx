import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Download,
  Film,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  UserCheck,
  Wrench,
} from 'lucide-react';
import { ExportedVideoResult, ExportProgress } from '../engine/videoComposer';
import {
  CharacterBible,
  getVideoDimensions,
  HumanActorCastBible,
  isAnimatedSceneReady,
  isCharacterSceneReady,
  isCinemaWebglSceneReady,
  isHumanActorSceneReady,
  QualityCheckItem,
  QualityReviewResult,
  StoryboardScene,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
  VideoOutputStyle,
} from '../types/studio';

interface ExportAndReviewPanelProps {
  projectTitle: string;
  scenes: StoryboardScene[];
  aspectRatio: VideoAspectRatio;
  language: VideoLanguage;
  videoStyle: VideoOutputStyle;
  onVideoStyleChange: (style: VideoOutputStyle) => void;
  isGeneratingAnimation: boolean;
  animationProgressText: string | null;
  onGenerateAnimatedVideo: () => void;
  characterBible: CharacterBible | null;
  isGeneratingCharacters: boolean;
  characterProgressText: string | null;
  onGenerateCharacterVideo: () => void;
  humanActorCastBible: HumanActorCastBible | null;
  isGeneratingHumanActors: boolean;
  humanActorsProgressText: string | null;
  onGenerateHumanActorVideo: () => void;
  isGeneratingCinemaWebgl: boolean;
  cinemaWebglProgressText: string | null;
  onGenerateCinemaWebglVideo: () => void;
  qualityReview: QualityReviewResult | null;
  isReviewLoading: boolean;
  isApplyingQualityFixes: boolean;
  fixingCheckId: QualityCheckItem['id'] | 'all' | null;
  qualityFixProgress: string | null;
  appliedPolishScenes: number[];
  onRunQualityReview: () => void;
  onApplyScriptPolish: (sceneNumber: number, revisedNarration: string) => void;
  onApplyQualityFixes: (targetScope: QualityCheckItem['id'] | 'all', autoRenderAfter?: boolean) => void;
  exportProgress: ExportProgress | null;
  exportedVideo: ExportedVideoResult | null;
  exportError: string | null;
  ffmpegAvailable: boolean;
  onRenderFinalVideo: (overrideStyle?: VideoOutputStyle) => void;
  onGoToStudio: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ExportAndReviewPanel({
  projectTitle,
  scenes,
  aspectRatio,
  language,
  videoStyle,
  onVideoStyleChange,
  isGeneratingAnimation,
  animationProgressText,
  onGenerateAnimatedVideo,
  characterBible,
  isGeneratingCharacters,
  characterProgressText,
  onGenerateCharacterVideo,
  humanActorCastBible,
  isGeneratingHumanActors,
  humanActorsProgressText,
  onGenerateHumanActorVideo,
  isGeneratingCinemaWebgl,
  cinemaWebglProgressText,
  onGenerateCinemaWebglVideo,
  qualityReview,
  isReviewLoading,
  isApplyingQualityFixes,
  fixingCheckId,
  qualityFixProgress,
  appliedPolishScenes,
  onRunQualityReview,
  onApplyScriptPolish,
  onApplyQualityFixes,
  exportProgress,
  exportedVideo,
  exportError,
  ffmpegAvailable,
  onRenderFinalVideo,
  onGoToStudio,
}: ExportAndReviewPanelProps) {
  if (scenes.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Nothing ready to assemble yet</h2>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Generate a storyboard in the Studio first, then return here to export a Realistic HD Cinema MP4 or generate a Free-Tier AI Animated Video MP4.
        </p>
        <button
          type="button"
          onClick={onGoToStudio}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
        >
          Go to Studio
        </button>
      </div>
    );
  }

  const totalDuration = scenes.reduce(
    (sum, s) => sum + (s.actualAudioDurationSec || s.estimatedDurationSec || 6),
    0
  );
  const voicedCount = scenes.filter((s) => Boolean(s.audioDataUrl)).length;
  const realisticReadyCount = scenes.filter(
    (s) =>
      Boolean(s.visual.bRollMedia?.videoUrl || s.visual.bRollMedia?.imageUrl) &&
      s.visual.bRollMedia?.mediaKind !== 'procedural'
  ).length;
  const animatedReadyCount = scenes.filter((s) =>
    isAnimatedSceneReady(s.visual.animatedMedia)
  ).length;
  const allAnimatedReady = animatedReadyCount === scenes.length && scenes.length > 0;
  const characterReadyCount = scenes.filter((s) =>
    isCharacterSceneReady(s.visual.characterMedia)
  ).length;
  const allCharactersReady = characterReadyCount === scenes.length && scenes.length > 0;
  const humanActorsReadyCount = scenes.filter((s) =>
    isHumanActorSceneReady(s.visual.humanActorMedia)
  ).length;
  const allHumanActorsReady = humanActorsReadyCount === scenes.length && scenes.length > 0;
  const cinemaWebglReadyCount = scenes.filter((s) =>
    isCinemaWebglSceneReady(s.visual.cinemaWebglMedia)
  ).length;
  const allCinemaWebglReady = cinemaWebglReadyCount === scenes.length && scenes.length > 0;
  const isBusy =
    isGeneratingAnimation ||
    isGeneratingCharacters ||
    isGeneratingHumanActors ||
    isGeneratingCinemaWebgl;
  const isExporting = Boolean(exportProgress && exportProgress.phase !== 'done');
  const safeFileSlug = (projectTitle || 'framecast-cinema')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Output Video Generator, Quality Review & MP4 Export
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Export as Realistic HD Cinema, 3D Animated, Character-Consistent, AI Actors, or 9-Pass Three.js WebGL Cinema (Free Google Gemini Director).
          </p>
        </div>

        <button
          type="button"
          onClick={() => onRenderFinalVideo(videoStyle)}
          disabled={isExporting || isBusy}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {videoStyle === 'cinema-webgl' ? (
            <Sparkles className="w-4 h-4" />
          ) : videoStyle === 'human-actors' ? (
            <Clapperboard className="w-4 h-4" />
          ) : videoStyle === 'character' ? (
            <UserCheck className="w-4 h-4" />
          ) : videoStyle === 'animated' ? (
            <Layers className="w-4 h-4" />
          ) : (
            <Film className="w-4 h-4" />
          )}
          <span>
            {isExporting
              ? 'Assembling MP4…'
              : videoStyle === 'cinema-webgl'
                ? 'Render & Export Cinema 3D MP4'
                : videoStyle === 'human-actors'
                  ? 'Render & Export AI Actors MP4'
                  : videoStyle === 'character'
                    ? 'Render & Export Character MP4'
                    : videoStyle === 'animated'
                      ? 'Render & Export Animated MP4'
                      : 'Render & Export Realistic MP4'}
          </span>
        </button>
      </div>

      {/* Output Video Options (5 Engines) */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Option 1: Realistic HD Cinema Video */}
        <div
          onClick={() => onVideoStyleChange('realistic')}
          className={`rounded-xl border p-5 space-y-4 cursor-pointer transition-colors ${
            videoStyle === 'realistic'
              ? 'border-blue-600 bg-blue-50/30 ring-1 ring-blue-600/20'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  videoStyle === 'realistic'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Film className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Option 1 · Realistic HD Cinema MP4
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  3-shot AI-curated real-world HD videos & photography with smooth optical crossfades, camera motion, and cinema color grading.
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded shrink-0">
              {realisticReadyCount}/{scenes.length} ready
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              Gemini 3.5 Flash Lite + Wikipedia / Openverse / Wikimedia / NASA
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onVideoStyleChange('realistic');
                onRenderFinalVideo('realistic');
              }}
              disabled={isExporting || isGeneratingAnimation}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Film className="w-3.5 h-3.5" />
              <span>Render Realistic MP4</span>
            </button>
          </div>
        </div>

        {/* Option 2: Free-Tier AI Animated Video */}
        <div
          onClick={() => onVideoStyleChange('animated')}
          className={`rounded-xl border p-5 space-y-4 cursor-pointer transition-colors ${
            videoStyle === 'animated'
              ? 'border-blue-600 bg-blue-50/30 ring-1 ring-blue-600/20'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  videoStyle === 'animated'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Option 2 · Realistic 3D Animated MP4 (Wan 2.2 / Free 3D AI)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  Photorealistic 3D animated video powered by free Wan 2.2 / Wan 2.1 AI Video, FLUX.1 3D CGI depth parallax, and real-time Three.js PBR 3D worlds.
                </p>
              </div>
            </div>
            <span
              className={`font-mono text-[11px] px-2 py-0.5 rounded border shrink-0 ${
                allAnimatedReady
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : 'text-slate-600 bg-white border-slate-200'
              }`}
            >
              {animatedReadyCount}/{scenes.length} 3D ready
            </span>
          </div>

          {isGeneratingAnimation && animationProgressText && (
            <div className="flex items-center gap-2 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{animationProgressText}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              Free Wan 2.2 / Wan 2.1 + FLUX 3D CGI + Three.js PBR + Gemini 3.8 TTS
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {allAnimatedReady ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onGenerateAnimatedVideo();
                    }}
                    disabled={isGeneratingAnimation || isExporting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isGeneratingAnimation ? 'animate-spin' : ''}`}
                    />
                    <span>Regenerate 3D</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onVideoStyleChange('animated');
                      onRenderFinalVideo('animated');
                    }}
                    disabled={isGeneratingAnimation || isExporting}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Render 3D Animated MP4</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onGenerateAnimatedVideo();
                  }}
                  disabled={isGeneratingAnimation || isExporting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  {isGeneratingAnimation ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Layers className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isGeneratingAnimation
                      ? 'Generating 3D Video…'
                      : 'Generate 3D Animated Video (Wan AI)'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Option 3: Realistic Characters with Identity Consistency (NVIDIA Nemotron 3 Director) */}
        <div
          onClick={() => onVideoStyleChange('character')}
          className={`rounded-xl border p-5 space-y-4 cursor-pointer transition-colors ${
            videoStyle === 'character'
              ? 'border-blue-600 bg-blue-50/30 ring-1 ring-blue-600/20'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  videoStyle === 'character'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <UserCheck className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Option 3 · Realistic Characters MP4 (Nemotron 3)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  Same face, hair & outfit across every shot directed by NVIDIA Nemotron 3 with FLUX.1-Kontext, PuLID-FLUX & Wan 2.2 motion.
                </p>
              </div>
            </div>
            <span
              className={`font-mono text-[11px] px-2 py-0.5 rounded border shrink-0 ${
                allCharactersReady
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : 'text-slate-600 bg-white border-slate-200'
              }`}
            >
              {characterReadyCount}/{scenes.length} cast
            </span>
          </div>

          {characterBible && (
            <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200 rounded-lg p-2">
              {characterBible.attachedCharacters && characterBible.attachedCharacters.length > 0 ? (
                <div className="flex -space-x-2 shrink-0">
                  {characterBible.attachedCharacters.slice(0, 4).map((c) => (
                    <img
                      key={c.id}
                      src={c.portraitUrl}
                      alt={c.name}
                      className="w-8 h-8 rounded-full object-cover border-2 border-white"
                    />
                  ))}
                </div>
              ) : (
                characterBible.masterPortraitUrl && (
                  <img
                    src={characterBible.masterPortraitUrl}
                    alt={characterBible.name}
                    className="w-9 h-9 rounded object-cover border border-slate-200 shrink-0"
                  />
                )
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {characterBible.attachedCharacters && characterBible.attachedCharacters.length > 1
                    ? `${characterBible.attachedCharacters.map((c) => c.name).join(', ')} (${characterBible.attachedCharacters.length} Cast)`
                    : `${characterBible.name} · ${characterBible.role}`}
                </div>
                <div className="text-[10px] text-slate-500 font-mono truncate">
                  Seed #{characterBible.seed} · {characterBible.directorModelLabel}
                </div>
              </div>
            </div>
          )}

          {isGeneratingCharacters && characterProgressText && (
            <div className="flex items-center gap-2 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{characterProgressText}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              Nemotron 3 + Kontext / PuLID + Wan
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {allCharactersReady ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onGenerateCharacterVideo();
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isGeneratingCharacters ? 'animate-spin' : ''}`}
                    />
                    <span>Re-Shoot</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onVideoStyleChange('character');
                      onRenderFinalVideo('character');
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Render Cast MP4</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onGenerateCharacterVideo();
                  }}
                  disabled={isBusy || isExporting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  {isGeneratingCharacters ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UserCheck className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isGeneratingCharacters
                      ? 'Casting & Shooting…'
                      : 'Generate Character Video'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Option 4: Realistic Human AI Video & Actors (Free FLUX.1-schnell + LTX-Video) */}
        <div
          onClick={() => onVideoStyleChange('human-actors')}
          className={`rounded-xl border p-5 space-y-4 cursor-pointer transition-colors ${
            videoStyle === 'human-actors'
              ? 'border-blue-600 bg-blue-50/30 ring-1 ring-blue-600/20'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  videoStyle === 'human-actors'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Clapperboard className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Option 4 · Realistic Human AI Actors MP4 (Free AI)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  Automatically casts believable human actors matching your story and generates photorealistic 30fps live-action AI video clips using free FLUX.1-schnell + Lightricks LTX-Video.
                </p>
              </div>
            </div>
            <span
              className={`font-mono text-[11px] px-2 py-0.5 rounded border shrink-0 ${
                allHumanActorsReady
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : 'text-slate-600 bg-white border-slate-200'
              }`}
            >
              {humanActorsReadyCount}/{scenes.length} filmed
            </span>
          </div>

          {humanActorCastBible && humanActorCastBible.actors.length > 0 && (
            <div className="flex flex-wrap gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2">
              {humanActorCastBible.actors.map((actor) => (
                <span
                  key={actor.id}
                  className="inline-flex items-center gap-1.5 text-[11px] text-slate-800 bg-white border border-slate-200 rounded px-2 py-1"
                >
                  {actor.referencePortraitUrl && (
                    <img
                      src={actor.referencePortraitUrl}
                      alt={actor.name}
                      className="w-5 h-5 rounded-full object-cover border border-slate-200"
                    />
                  )}
                  <span>
                    {actor.name} · {actor.role}
                  </span>
                </span>
              ))}
            </div>
          )}

          {isGeneratingHumanActors && humanActorsProgressText && (
            <div className="flex items-center gap-2 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{humanActorsProgressText}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              Script Continuity Cast · Face-Locked Free AI
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {allHumanActorsReady ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onGenerateHumanActorVideo();
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isGeneratingHumanActors ? 'animate-spin' : ''}`}
                    />
                    <span>Re-Shoot</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onVideoStyleChange('human-actors');
                      onRenderFinalVideo('human-actors');
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Clapperboard className="w-3.5 h-3.5" />
                    <span>Render Actors MP4</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onGenerateHumanActorVideo();
                  }}
                  disabled={isBusy || isExporting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  {isGeneratingHumanActors ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Clapperboard className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isGeneratingHumanActors
                      ? 'Filming AI Actors…'
                      : 'Generate AI Actors Video'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
        {/* Option 5: Cinema 3D Engine · 9-Pass WebGL (Free Google Gemini Director) */}
        <div
          onClick={() => onVideoStyleChange('cinema-webgl')}
          className={`md:col-span-2 rounded-xl border p-5 space-y-4 cursor-pointer transition-colors ${
            videoStyle === 'cinema-webgl'
              ? 'border-amber-600 bg-amber-50/30 ring-1 ring-amber-600/20'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  videoStyle === 'cinema-webgl'
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Option 5 · Cinema 3D Engine · 9-Pass WebGL MP4 (Free Google Gemini Director)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  Real-time photorealistic 9-pass Three.js rendering directed solely by free Google Gemini models (no Claude, zero external 404 assets): instanced roadside forest, sculpted 3D models, PBR maps, live Verlet physics, mirrored planar reflections, emissive bloom, depth-buffer volumetric light, velocity motion blur, and ACES colour grading.
                </p>
              </div>
            </div>
            <span
              className={`font-mono text-[11px] px-2 py-0.5 rounded border shrink-0 ${
                allCinemaWebglReady
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : 'text-slate-600 bg-white border-slate-200'
              }`}
            >
              {cinemaWebglReadyCount}/{scenes.length} directed
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 gap-2 text-[10px] text-slate-700">
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">1.</span> Procedural instancing
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">2.</span> Real 3D models
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">3.</span> PBR textures
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">4.</span> Verlet physics
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">5.</span> Planar reflections
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">6.</span> Emissive bloom
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">7.</span> Volumetric light
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">8.</span> Motion blur
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-2 py-1.5">
              <span className="font-mono font-semibold text-amber-700">9.</span> Colour grading
            </div>
          </div>

          {isGeneratingCinemaWebgl && cinemaWebglProgressText && (
            <div className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{cinemaWebglProgressText}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              Free Google Gemini Director · Procedural PBR · Zero External Assets
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {allCinemaWebglReady ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onGenerateCinemaWebglVideo();
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isGeneratingCinemaWebgl ? 'animate-spin' : ''}`}
                    />
                    <span>Re-Direct 3D</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onVideoStyleChange('cinema-webgl');
                      onRenderFinalVideo('cinema-webgl');
                    }}
                    disabled={isBusy || isExporting}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Render Cinema 3D MP4</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onGenerateCinemaWebglVideo();
                  }}
                  disabled={isBusy || isExporting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  {isGeneratingCinemaWebgl ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isGeneratingCinemaWebgl
                      ? 'Directing 9-Pass Scenes…'
                      : 'Direct Cinema 3D Scenes'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Production Specification Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Output Format ({aspectRatio})</div>
          <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {getVideoDimensions(aspectRatio).width} × {getVideoDimensions(aspectRatio).height}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {videoStyle === 'cinema-webgl'
              ? '9-Pass WebGL Cinema 3D · 30 fps'
              : videoStyle === 'human-actors'
                ? 'Realistic Human AI Actors · 30 fps'
                : videoStyle === 'character'
                  ? 'Consistent Characters · 30 fps'
                  : videoStyle === 'animated'
                    ? 'Realistic 3D Animated · 30 fps'
                    : 'Realistic HD Cinema · 30 fps'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Total Runtime</div>
          <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {totalDuration.toFixed(1)}s
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{scenes.length} synchronized scenes</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Voiceover & Language</div>
          <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {voicedCount} / {scenes.length} ·{' '}
            {VIDEO_LANGUAGE_OPTIONS.find((l) => l.id === language)?.label || 'English'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Gemini 3.8 TTS 24kHz WAV</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Instagram-Ready Export</div>
          <div className="font-mono text-lg font-semibold text-slate-900 mt-1">
            MP4 (H.264 + AAC)
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {ffmpegAvailable
              ? 'Main 4.0 · 30fps CFR · 48kHz AAC-LC · faststart'
              : 'H.264 · 30fps CFR · AAC-LC · FFmpeg.wasm'}
          </div>
        </div>
      </div>

      {/* Render Progress & Final Downloadable MP4 Player */}
      {(exportProgress || exportedVideo || exportError) && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {exportedVideo?.videoStyle === 'cinema-webgl'
                  ? '9-Pass WebGL Cinema 3D Video Output (MP4)'
                  : exportedVideo?.videoStyle === 'human-actors'
                    ? 'Realistic Human AI Actors Video Output (MP4)'
                    : exportedVideo?.videoStyle === 'character'
                      ? 'Character-Consistent Video Output (MP4)'
                      : exportedVideo?.videoStyle === 'animated'
                        ? 'Realistic 3D Animated Video Output (MP4)'
                        : 'Realistic Cinema Video Output (MP4)'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {exportProgress?.message || 'Rendered MP4 video ready for playback and download.'}
              </p>
            </div>
            {exportedVideo && (
              <a
                href={exportedVideo.blobUrl}
                download={exportedVideo.fileName || `${safeFileSlug}.mp4`}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>
                  Download{' '}
                  {exportedVideo.videoStyle === 'cinema-webgl'
                    ? 'Cinema 3D'
                    : exportedVideo.videoStyle === 'human-actors'
                      ? 'AI Actors'
                      : exportedVideo.videoStyle === 'character'
                        ? 'Character'
                        : exportedVideo.videoStyle === 'animated'
                          ? '3D Animated'
                          : 'Cinema'}{' '}
                  MP4 ({formatBytes(exportedVideo.sizeBytes)})
                </span>
              </a>
            )}
          </div>

          {exportProgress && exportProgress.phase !== 'done' && (
            <div className="space-y-2">
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-300"
                  style={{ width: `${exportProgress.percent}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums">
                <span>Phase: {exportProgress.phase}</span>
                <span>{exportProgress.percent}%</span>
              </div>
            </div>
          )}

          {exportError && <p className="text-sm text-red-600">{exportError}</p>}

          {exportedVideo && (
            <div className="space-y-3 pt-2">
              <div className="rounded-xl overflow-hidden bg-[#0B0F17] border border-slate-200 flex items-center justify-center">
                <video
                  controls
                  src={exportedVideo.blobUrl}
                  className="max-w-full max-h-[520px] mx-auto block"
                />
              </div>
              <div className="text-xs text-slate-500">
                Style:{' '}
                {exportedVideo.videoStyle === 'cinema-webgl'
                  ? 'Cinema 3D Engine · 9-Pass Three.js WebGL (Free Gemini Director)'
                  : exportedVideo.videoStyle === 'human-actors'
                    ? 'Realistic Human AI Actors (FLUX.1-schnell + LTX-Video Free)'
                    : exportedVideo.videoStyle === 'character'
                      ? 'Realistic Characters (Nemotron 3 + Kontext/PuLID + Wan)'
                      : exportedVideo.videoStyle === 'animated'
                        ? 'Realistic 3D Animated (Wan / CGI / PBR)'
                        : 'Realistic HD Cinema'}{' '}
                · Format: {exportedVideo.mimeType} (.mp4) · Size:{' '}
                {formatBytes(exportedVideo.sizeBytes)} · {exportedVideo.encoderLabel}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Quality Director Review Agent (Gemini Validation) */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Quality Director Agent — Gemini Cinema Validation
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Audits visual continuity, voiceover pacing (WPM), and cinematography—apply suggested fixes and re-render your MP4 in one click.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {qualityReview &&
              (qualityReview.overallVerdict !== 'ready' ||
                qualityReview.checks.some((c) => c.status === 'attention') ||
                (qualityReview.suggestedScriptPolish?.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => onApplyQualityFixes('all', true)}
                  disabled={isApplyingQualityFixes || isExporting || isGeneratingAnimation}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {isApplyingQualityFixes && fixingCheckId === 'all' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wrench className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isApplyingQualityFixes && fixingCheckId === 'all'
                      ? 'Applying Fixes & Re-Rendering…'
                      : 'Apply All Changes & Re-Render Video'}
                  </span>
                </button>
              )}
            <button
              type="button"
              onClick={onRunQualityReview}
              disabled={isReviewLoading || isApplyingQualityFixes}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isReviewLoading ? 'animate-spin' : ''}`} />
              <span>{isReviewLoading ? 'Reviewing…' : 'Re-Run Validation'}</span>
            </button>
          </div>
        </div>

        {isApplyingQualityFixes && qualityFixProgress && (
          <div className="flex items-center gap-2.5 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" />
            <span>{qualityFixProgress}</span>
          </div>
        )}

        {!qualityReview && !isReviewLoading && (
          <p className="text-sm text-slate-500">
            Click &ldquo;Re-Run Validation&rdquo; to audit visual continuity, narration pace, and cinematography.
          </p>
        )}

        {qualityReview && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p className="text-slate-700 leading-relaxed max-w-3xl">{qualityReview.editorSummary}</p>
              <div className="font-mono text-xs text-slate-600 tabular-nums shrink-0">
                Pace: {qualityReview.averageWpm} WPM · Verdict:{' '}
                <span
                  className={
                    qualityReview.overallVerdict === 'ready'
                      ? 'text-emerald-700 font-semibold'
                      : 'text-amber-700 font-semibold'
                  }
                >
                  {qualityReview.overallVerdict === 'ready' ? 'Cinema Ready' : 'Polish Suggested'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {qualityReview.checks.map((check) => {
                const isFixingThis = isApplyingQualityFixes && fixingCheckId === check.id;
                const fixLabel =
                  check.id === 'footage-continuity'
                    ? videoStyle === 'animated'
                      ? 'Generate Animated Visuals & Re-Render'
                      : 'Replace Placeholders & Re-Render'
                    : check.id === 'narration'
                      ? 'Fix Pacing, Re-Voice & Re-Render'
                      : 'Balance Shots & Re-Render';

                return (
                  <div
                    key={check.id}
                    className={`border rounded-xl p-4 flex flex-col justify-between gap-3 ${
                      check.status === 'attention'
                        ? 'border-amber-200 bg-amber-50/30'
                        : 'border-slate-200 bg-slate-50/50'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {check.status === 'passed' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                          )}
                          <h3 className="text-sm font-semibold text-slate-900">{check.title}</h3>
                        </div>
                      </div>
                      <div className="font-mono text-xs text-slate-600 tabular-nums">
                        {check.metricLabel} · {check.status === 'passed' ? 'Passed' : 'Attention'}
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">{check.summary}</p>
                      <p className="text-xs text-slate-500 leading-relaxed">{check.recommendation}</p>
                    </div>

                    {check.status === 'attention' && (
                      <button
                        type="button"
                        onClick={() => onApplyQualityFixes(check.id, true)}
                        disabled={isApplyingQualityFixes || isExporting || isGeneratingAnimation}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 disabled:opacity-50 rounded-lg transition-colors"
                      >
                        {isFixingThis ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wrench className="w-3.5 h-3.5" />
                        )}
                        <span>{isFixingThis ? 'Applying & Rendering…' : fixLabel}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {qualityReview.suggestedScriptPolish && qualityReview.suggestedScriptPolish.length > 0 && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Suggested Narration Improvements
                  </h3>
                  <button
                    type="button"
                    onClick={() => onApplyQualityFixes('narration', true)}
                    disabled={isApplyingQualityFixes || isExporting || isGeneratingAnimation}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {isApplyingQualityFixes && fixingCheckId === 'narration' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Film className="w-3.5 h-3.5" />
                    )}
                    <span>Apply All Narration & Re-Render Video</span>
                  </button>
                </div>

                <div className="space-y-3">
                  {qualityReview.suggestedScriptPolish.map((item, idx) => {
                    const matchedScene = scenes.find((s) => s.sceneNumber === item.sceneNumber);
                    const isVoicing = Boolean(matchedScene?.audioLoading);
                    const isApplied = appliedPolishScenes.includes(item.sceneNumber);

                    return (
                      <div
                        key={`${item.sceneNumber}-${idx}`}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 border border-slate-200 rounded-lg bg-white"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="text-xs text-slate-500">
                            Scene 0{item.sceneNumber} · {item.reason}
                          </div>
                          <p className="text-sm text-slate-800">&ldquo;{item.revisedNarration}&rdquo;</p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onApplyScriptPolish(item.sceneNumber, item.revisedNarration)
                          }
                          disabled={isVoicing || isApplyingQualityFixes}
                          className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                            isApplied
                              ? 'text-emerald-700 bg-emerald-50 border border-emerald-200'
                              : 'text-blue-700 bg-blue-50 hover:bg-blue-100'
                          }`}
                        >
                          {isVoicing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : isApplied ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : null}
                          <span>
                            {isVoicing
                              ? 'Re-Voicing…'
                              : isApplied
                                ? 'Applied'
                                : 'Apply & Re-Voice'}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
