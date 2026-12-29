import React, { useRef, useState } from 'react';
import { Clapperboard, Film, FileText, Globe, Layers, Lock, Play, RefreshCw, Sparkles, Upload, UserCheck, Volume2, X } from 'lucide-react';
import {
  COLOR_GRADE_OPTIONS,
  OVERLAY_STYLE_OPTIONS,
  SAMPLE_BRIEFS,
  VOICE_OPTIONS,
} from '../data/presets';
import {
  AttachedCharacterRef,
  CharacterBible,
  CinemaColorGrade,
  CinemaOverlayStyle,
  HumanActorCastBible,
  VIDEO_ASPECT_OPTIONS,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
  VideoOutputStyle,
  VoicePersona,
} from '../types/studio';

interface StudioComposerPanelProps {
  voicePersona: VoicePersona;
  onVoicePersonaChange: (voice: VoicePersona) => void;
  expressiveTts: boolean;
  onExpressiveTtsChange: (expressive: boolean) => void;
  defaultColorGrade: CinemaColorGrade;
  onDefaultColorGradeChange: (grade: CinemaColorGrade) => void;
  defaultOverlayStyle: CinemaOverlayStyle;
  onDefaultOverlayStyleChange: (style: CinemaOverlayStyle) => void;
  videoStyle: VideoOutputStyle;
  onVideoStyleChange: (style: VideoOutputStyle) => void;
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (ratio: VideoAspectRatio) => void;
  language: VideoLanguage;
  onLanguageChange: (lang: VideoLanguage) => void;
  sourceMode: 'text' | 'file' | 'url';
  onSourceModeChange: (mode: 'text' | 'file' | 'url') => void;
  rawText: string;
  onRawTextChange: (text: string) => void;
  sourceUrl: string;
  onSourceUrlChange: (url: string) => void;
  uploadedFile: { name: string; base64: string; mimeType: string; sizeKb: number } | null;
  onUploadDocumentFile: (
    file: { name: string; base64: string; mimeType: string; sizeKb: number } | null
  ) => void;
  targetDurationSec: number;
  onTargetDurationSecChange: (sec: number) => void;
  sceneCount: number;
  onSceneCountChange: (count: number) => void;
  tone: string;
  onToneChange: (tone: string) => void;
  characterNameHint: string;
  onCharacterNameHintChange: (name: string) => void;
  characterDescriptionHint: string;
  onCharacterDescriptionHintChange: (desc: string) => void;
  attachedCharacters: AttachedCharacterRef[];
  onAttachedCharactersChange: (chars: AttachedCharacterRef[]) => void;
  directAnimateMode: boolean;
  onDirectAnimateModeChange: (val: boolean) => void;
  characterBible: CharacterBible | null;
  humanActorCastBible: HumanActorCastBible | null;
  castingStyleHint: string;
  onCastingStyleHintChange: (hint: string) => void;
  isGeneratingHumanActors: boolean;
  onRecastHumanActors: () => void;
  nemotronDirectorLabel: string;
  isPipelineRunning: boolean;
  onRunPipeline: () => void;
}

export function StudioComposerPanel({
  voicePersona,
  onVoicePersonaChange,
  expressiveTts,
  onExpressiveTtsChange,
  defaultColorGrade,
  onDefaultColorGradeChange,
  defaultOverlayStyle,
  onDefaultOverlayStyleChange,
  videoStyle,
  onVideoStyleChange,
  aspectRatio,
  onAspectRatioChange,
  language,
  onLanguageChange,
  sourceMode,
  onSourceModeChange,
  rawText,
  onRawTextChange,
  sourceUrl,
  onSourceUrlChange,
  uploadedFile,
  onUploadDocumentFile,
  targetDurationSec,
  onTargetDurationSecChange,
  sceneCount,
  onSceneCountChange,
  tone,
  onToneChange,
  characterNameHint,
  onCharacterNameHintChange,
  characterDescriptionHint,
  onCharacterDescriptionHintChange,
  attachedCharacters,
  onAttachedCharactersChange,
  directAnimateMode,
  onDirectAnimateModeChange,
  characterBible,
  humanActorCastBible,
  castingStyleHint,
  onCastingStyleHintChange,
  isGeneratingHumanActors,
  onRecastHumanActors,
  nemotronDirectorLabel,
  isPipelineRunning,
  onRunPipeline,
}: StudioComposerPanelProps) {
  const docInputRef = useRef<HTMLInputElement>(null);
  const charRefInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [charUploadError, setCharUploadError] = useState<string | null>(null);
  const [showContinuityScript, setShowContinuityScript] = useState(false);
  const [copiedContinuityScript, setCopiedContinuityScript] = useState(false);

  const handleDocUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      setUploadError('Please keep source documents under 12 MB.');
      return;
    }
    setUploadError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const base64 = reader.result.split(',')[1] || '';
        onUploadDocumentFile({
          name: file.name,
          base64,
          mimeType: file.type || 'application/octet-stream',
          sizeKb: Math.max(1, Math.round(file.size / 1024)),
        });
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-6">
      {/* SECTION 1: CINEMA FORMAT, LOOK & VOICEOVER */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              1. Cinema Format, Look & Voiceover
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose realistic HD cinema or free-tier AI animation, plus aspect ratio, language, and voiceover.
            </p>
          </div>
        </div>

        {/* Output Video Style Selector */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700">Output Video Style</label>
            <span className="text-[11px] text-slate-500">100% Free-Tier AI</span>
          </div>
          <div className="grid grid-cols-1 gap-2">
            <button
              type="button"
              onClick={() => onVideoStyleChange('realistic')}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                videoStyle === 'realistic'
                  ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Film
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  videoStyle === 'realistic' ? 'text-blue-600' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold">Realistic HD Cinema</div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  3-shot AI-curated real-world HD videos & photography
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onVideoStyleChange('animated')}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                videoStyle === 'animated'
                  ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Layers
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  videoStyle === 'animated' ? 'text-blue-600' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold">Realistic 3D Animated Video</div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Free Wan 2.2 / FLUX 3D CGI & real-time Three.js PBR
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onVideoStyleChange('character')}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                videoStyle === 'character'
                  ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <UserCheck
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  videoStyle === 'character' ? 'text-blue-600' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold">
                  Realistic Characters · Character Consistency
                </div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  NVIDIA Nemotron 3 director · FLUX Kontext / PuLID Face Lock · Wan 2.2 Video
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onVideoStyleChange('human-actors')}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                videoStyle === 'human-actors'
                  ? 'border-blue-600 bg-blue-50/70 text-blue-900 ring-1 ring-blue-600/20'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Clapperboard
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  videoStyle === 'human-actors' ? 'text-blue-600' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold">
                  Realistic Human AI Video · AI Actors
                </div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Free FLUX.1-schnell photorealistic actors + LTX-Video 30fps live-action AI video
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onVideoStyleChange('cinema-webgl')}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-colors sm:col-span-2 ${
                videoStyle === 'cinema-webgl'
                  ? 'border-amber-600 bg-amber-50/70 text-amber-950 ring-1 ring-amber-600/20'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Sparkles
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  videoStyle === 'cinema-webgl' ? 'text-amber-600' : 'text-slate-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold">
                  Cinema 3D Engine · 9-Pass WebGL (Free Google Gemini Director)
                </div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Procedural instancing · Real 3D models · PBR textures · Verlet physics · Planar reflections · Emissive bloom · Volumetric light · Motion blur · Colour grading
                </div>
              </div>
            </button>
          </div>

          {videoStyle === 'cinema-webgl' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-950">
                  <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>9-Pass Photorealistic Three.js WebGL Pipeline</span>
                </div>
                <span className="text-[10px] font-mono text-amber-800 bg-white border border-amber-200 px-1.5 py-0.5 rounded shrink-0">
                  Free Gemini Only
                </span>
              </div>
              <ol className="grid grid-cols-1 sm:grid-cols-3 gap-x-3 gap-y-1 text-[11px] text-slate-700 leading-snug list-decimal list-inside">
                <li>Procedural instancing</li>
                <li>Real 3D models</li>
                <li>PBR textures</li>
                <li>Verlet physics</li>
                <li>Planar reflections</li>
                <li>Emissive bloom</li>
                <li>Volumetric light</li>
                <li>Motion blur</li>
                <li>Colour grading</li>
              </ol>
            </div>
          )}

          {videoStyle === 'human-actors' && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-900">
                  <Clapperboard className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>Auto-Cast Script Characters · Consistent</span>
                </div>
                <span className="text-[10px] font-mono text-blue-700 bg-white border border-blue-200 px-1.5 py-0.5 rounded truncate max-w-[180px]">
                  Zero Uploads Needed
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-snug">
                Automatically writes a Character Continuity Script from your story, casts & locks a unique realistic portrait for every character (no photos to upload), and keeps each character consistent in every scene.
              </p>
              <input
                type="text"
                value={castingStyleHint}
                onChange={(e) => onCastingStyleHintChange(e.target.value)}
                placeholder="Optional style note (e.g. young Indian doctors, warm documentary look)"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onRecastHumanActors}
                  disabled={isPipelineRunning || isGeneratingHumanActors}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 disabled:opacity-50 rounded-md transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${isGeneratingHumanActors ? 'animate-spin' : ''}`} />
                  <span>{humanActorCastBible ? 'Rebuild Script & Cast' : 'Generate Cast & Script'}</span>
                </button>
                {humanActorCastBible?.continuityScriptText && (
                  <button
                    type="button"
                    onClick={() => setShowContinuityScript((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors"
                  >
                    <FileText className="w-3 h-3" />
                    <span>{showContinuityScript ? 'Hide Script' : 'View Continuity Script'}</span>
                  </button>
                )}
              </div>
              {humanActorCastBible && humanActorCastBible.actors.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-500">
                    <span>Locked Cast · {humanActorCastBible.castingStyle}</span>
                    <span className="inline-flex items-center gap-1 text-emerald-700">
                      <Lock className="w-2.5 h-2.5" />
                      {humanActorCastBible.actors.filter((a) => Boolean(a.referencePortraitUrl)).length}/
                      {humanActorCastBible.actors.length} Locked
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {humanActorCastBible.actors.map((actor, idx) => (
                      <div
                        key={actor.id}
                        className="flex items-center gap-2 bg-white border border-slate-200 rounded-md px-2 py-1.5"
                      >
                        {actor.referencePortraitUrl ? (
                          <img
                            src={actor.referencePortraitUrl}
                            alt={actor.name}
                            className="w-9 h-9 rounded-md object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center text-[10px] font-semibold text-slate-500 shrink-0">
                            C{idx + 1}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {actor.name} · {actor.ageRange}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {actor.role}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {showContinuityScript && humanActorCastBible?.continuityScriptText && (
                <div className="bg-white border border-slate-200 rounded-md p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono font-semibold text-slate-600">
                      Character Continuity Script
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(humanActorCastBible.continuityScriptText || '');
                        setCopiedContinuityScript(true);
                        setTimeout(() => setCopiedContinuityScript(false), 1800);
                      }}
                      className="text-[10px] font-medium text-blue-700 hover:underline"
                    >
                      {copiedContinuityScript ? 'Copied' : 'Copy Script'}
                    </button>
                  </div>
                  <pre className="text-[10px] leading-relaxed text-slate-700 font-mono whitespace-pre-wrap max-h-48 overflow-y-auto">
                    {humanActorCastBible.continuityScriptText}
                  </pre>
                </div>
              )}
            </div>
          )}

          {videoStyle === 'character' && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-900">
                  <Lock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>3D Animated Characters (Exact Attached Face)</span>
                </div>
                <span className="text-[10px] font-mono text-blue-700 bg-white border border-blue-200 px-1.5 py-0.5 rounded truncate max-w-[180px]">
                  {nemotronDirectorLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-snug">
                Attach 1–4 character portraits. Free Gemini Vision reads your exact face, skin tone, hair & outfit, builds full articulated 3D characters, and animates them walking, speaking, waving, pointing, and conversing inside matching 3D story worlds.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={attachedCharacters.length >= 4}
                  onClick={() => charRefInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-blue-300 hover:border-blue-500 disabled:opacity-50 text-blue-800 rounded-md transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 text-blue-600" />
                  <span>
                    {attachedCharacters.length === 0
                      ? 'Attach Character Portrait(s)'
                      : attachedCharacters.length >= 4
                        ? 'Max 4 Characters Attached'
                        : `Add Character (${attachedCharacters.length}/4)`}
                  </span>
                </button>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={directAnimateMode}
                    onChange={(e) => onDirectAnimateModeChange(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Animate exact attached portraits directly</span>
                </label>
                <input
                  ref={charRefInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files || []);
                    e.target.value = '';
                    if (files.length === 0) return;
                    const remaining = Math.max(0, 4 - attachedCharacters.length);
                    if (remaining === 0) return;
                    const chosen = files.slice(0, remaining);
                    const allowedMime = new Set(['image/jpeg', 'image/png', 'image/webp']);
                    let hadError = '';
                    const validFiles = chosen.filter((f) => {
                      if (!allowedMime.has(f.type)) {
                        hadError = 'Only JPEG, PNG, or WebP images are supported.';
                        return false;
                      }
                      if (f.size > 4 * 1024 * 1024) {
                        hadError = 'Each character portrait must be under 4 MB.';
                        return false;
                      }
                      return true;
                    });
                    setCharUploadError(hadError || null);
                    if (validFiles.length === 0) return;

                    Promise.all(
                      validFiles.map(
                        (file, idx) =>
                          new Promise<AttachedCharacterRef | null>((resolve) => {
                            const reader = new FileReader();
                            reader.onload = () => {
                              if (typeof reader.result !== 'string') {
                                resolve(null);
                                return;
                              }
                              const num = attachedCharacters.length + idx + 1;
                              const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
                              resolve({
                                id: `char-${Date.now()}-${idx}`,
                                name: (baseName && baseName.length <= 24 ? baseName : `Character ${num}`),
                                role: num === 1 ? 'Lead' : 'Cast',
                                imageDataUrl: reader.result,
                              });
                            };
                            reader.onerror = () => resolve(null);
                            reader.readAsDataURL(file);
                          })
                      )
                    ).then((loaded) => {
                      const next = loaded.filter((x): x is AttachedCharacterRef => Boolean(x));
                      if (next.length > 0) {
                        onAttachedCharactersChange([...attachedCharacters, ...next].slice(0, 4));
                      }
                    });
                  }}
                />
              </div>

              {charUploadError && <p className="text-[11px] text-red-600">{charUploadError}</p>}

              {attachedCharacters.length > 0 && (
                <div className="space-y-2">
                  {attachedCharacters.map((char, idx) => (
                    <div
                      key={char.id}
                      className="flex items-center gap-2 bg-white border border-slate-200 rounded-md p-2"
                    >
                      <img
                        src={char.imageDataUrl}
                        alt={char.name}
                        className="w-10 h-10 rounded object-cover border border-slate-200 shrink-0"
                      />
                      <div className="grid grid-cols-2 gap-1.5 flex-1 min-w-0">
                        <input
                          type="text"
                          value={char.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            onAttachedCharactersChange(
                              attachedCharacters.map((c, i) => (i === idx ? { ...c, name: val } : c))
                            );
                          }}
                          placeholder="Name"
                          className="px-2 py-1 text-[11px] bg-slate-50 border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                        />
                        <input
                          type="text"
                          value={char.role}
                          onChange={(e) => {
                            const val = e.target.value;
                            onAttachedCharactersChange(
                              attachedCharacters.map((c, i) => (i === idx ? { ...c, role: val } : c))
                            );
                          }}
                          placeholder="Role (Lead / Co-star)"
                          className="px-2 py-1 text-[11px] bg-slate-50 border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onAttachedCharactersChange(attachedCharacters.filter((c) => c.id !== char.id))
                        }
                        className="p-1 text-slate-400 hover:text-slate-700 shrink-0"
                        title="Remove character"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={characterNameHint}
                  onChange={(e) => onCharacterNameHintChange(e.target.value)}
                  placeholder="Lead name hint (optional)"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                />
                <input
                  type="text"
                  value={characterDescriptionHint}
                  onChange={(e) => onCharacterDescriptionHintChange(e.target.value)}
                  placeholder="Mood / outfit note (optional)"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              {characterBible && attachedCharacters.length === 0 && (
                <div className="flex items-center gap-2.5 bg-white border border-slate-200 rounded-md p-2">
                  {characterBible.masterPortraitUrl && (
                    <img
                      src={characterBible.masterPortraitUrl}
                      alt={characterBible.name}
                      className="w-10 h-10 rounded object-cover border border-slate-200 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {characterBible.name} · {characterBible.role}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono truncate">
                      Seed #{characterBible.seed} · {characterBible.portraitProvider || 'Locked'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Aspect Ratio Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700">Video Aspect Ratio</label>
            <span className="text-[11px] font-mono text-slate-500">
              {VIDEO_ASPECT_OPTIONS.find((o) => o.id === aspectRatio)?.width}×
              {VIDEO_ASPECT_OPTIONS.find((o) => o.id === aspectRatio)?.height}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {VIDEO_ASPECT_OPTIONS.map((opt) => {
              const selected = aspectRatio === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onAspectRatioChange(opt.id)}
                  className={`flex flex-col items-center justify-center px-2.5 py-2.5 rounded-lg border text-center transition-colors ${
                    selected
                      ? 'border-blue-600 bg-blue-50/70 text-blue-700 ring-1 ring-blue-600/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-center h-5 mb-1">
                    <span
                      className={`inline-block rounded-[2px] border-2 ${
                        selected ? 'border-blue-600 bg-blue-100/70' : 'border-slate-400'
                      }`}
                      style={{
                        width:
                          opt.id === '16:9'
                            ? 24
                            : opt.id === '9:16'
                              ? 12
                              : opt.id === '1:1'
                                ? 16
                                : 14,
                        height:
                          opt.id === '16:9'
                            ? 14
                            : opt.id === '9:16'
                              ? 20
                              : opt.id === '1:1'
                                ? 16
                                : 18,
                      }}
                    />
                  </div>
                  <span className="text-xs font-semibold leading-tight">{opt.shortLabel}</span>
                  <span className="text-[10px] text-slate-500 leading-tight mt-0.5 truncate max-w-full">
                    {opt.platformHint.split('·')[0].trim()}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Video Language Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700">
              Script, Captions & Voiceover Language
            </label>
            <span className="text-[11px] text-slate-500">Multilingual Gemini Agents</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {VIDEO_LANGUAGE_OPTIONS.map((lang) => {
              const selected = language === lang.id;
              return (
                <button
                  key={lang.id}
                  type="button"
                  onClick={() => onLanguageChange(lang.id)}
                  className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                    selected
                      ? 'border-blue-600 bg-blue-50/70 text-blue-700 ring-1 ring-blue-600/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div className="text-xs font-semibold">{lang.label}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{lang.nativeLabel}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Film Color Grade & Overlay Style */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Cinema Color Grade</span>
            <select
              value={defaultColorGrade}
              onChange={(e) => onDefaultColorGradeChange(e.target.value as CinemaColorGrade)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              {COLOR_GRADE_OPTIONS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">On-Screen Overlay Style</span>
            <select
              value={defaultOverlayStyle}
              onChange={(e) => onDefaultOverlayStyleChange(e.target.value as CinemaOverlayStyle)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              {OVERLAY_STYLE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Narrator Voice Persona */}
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Volume2 className="w-3.5 h-3.5 text-slate-500" />
              <span>AI Documentary Narrator Voice</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={expressiveTts}
                onChange={(e) => onExpressiveTtsChange(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span>Expressive Flash TTS</span>
            </label>
          </div>
          <select
            value={voicePersona}
            onChange={(e) => onVoicePersonaChange(e.target.value as VoicePersona)}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label} — {v.descriptor}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* SECTION 2: STORY & SOURCE CONTENT */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">2. Story & Source Input</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Provide a brief, PDF/DOCX/PPTX document, or public article URL to direct a realistic video.
            </p>
          </div>
        </div>

        {/* Input Mode Tabs */}
        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: 'text', label: 'Text / Brief', icon: FileText },
            { id: 'file', label: 'Document', icon: Upload },
            { id: 'url', label: 'Web URL', icon: Globe },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = sourceMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSourceModeChange(tab.id as 'text' | 'file' | 'url')}
                className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {sourceMode === 'text' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">Samples:</span>
              {SAMPLE_BRIEFS.map((brief) => (
                <button
                  key={brief.id}
                  type="button"
                  onClick={() => {
                    onRawTextChange(brief.content);
                    onTargetDurationSecChange(brief.durationSec);
                    onToneChange(brief.tone);
                  }}
                  className="text-xs text-blue-600 hover:text-blue-700 hover:underline font-medium"
                >
                  {brief.label}
                </button>
              ))}
            </div>
            <textarea
              value={rawText}
              onChange={(e) => onRawTextChange(e.target.value)}
              rows={6}
              placeholder="Paste your article, documentary outline, topic brief, or notes…"
              className="w-full px-3.5 py-3 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600 resize-y leading-relaxed"
            />
          </div>
        )}

        {sourceMode === 'file' && (
          <div className="space-y-3">
            <div
              onClick={() => docInputRef.current?.click()}
              className="border-2 border-dashed border-slate-200 hover:border-blue-400 rounded-xl p-6 text-center cursor-pointer transition-colors bg-slate-50/70"
            >
              <Upload className="w-5 h-5 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-800">
                {uploadedFile ? uploadedFile.name : 'Click to attach PDF, DOCX, PPTX, or TXT'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {uploadedFile
                  ? `${uploadedFile.sizeKb} KB ready for Content Extractor Agent`
                  : 'Parsed automatically into scenes, visual shot queries, and voiceover'}
              </p>
              <input
                ref={docInputRef}
                type="file"
                accept=".pdf,.docx,.pptx,.txt,.md"
                onChange={handleDocUpload}
                className="hidden"
              />
            </div>
            {uploadError && <p className="text-xs text-red-600">{uploadError}</p>}
          </div>
        )}

        {sourceMode === 'url' && (
          <div className="space-y-2">
            <label className="text-xs font-medium text-slate-700 block">Public Article or Webpage URL</label>
            <input
              type="url"
              value={sourceUrl}
              onChange={(e) => onSourceUrlChange(e.target.value)}
              placeholder="https://en.wikipedia.org/wiki/Renewable_energy"
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
            />
            <p className="text-xs text-slate-500">
              Extracted via the Content Extractor Agent and transformed into realistic visual scenes.
            </p>
          </div>
        )}

        {/* Production Duration, Scene Count & Tone */}
        <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-100">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Length (sec)</span>
            <input
              type="number"
              min={15}
              max={120}
              step={5}
              value={targetDurationSec}
              onChange={(e) => onTargetDurationSecChange(Number(e.target.value) || 40)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums focus:outline-none focus:border-blue-600"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Scenes</span>
            <select
              value={sceneCount}
              onChange={(e) => onSceneCountChange(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:border-blue-600"
            >
              {[3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} scenes
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Film Tone</span>
            <input
              type="text"
              value={tone}
              onChange={(e) => onToneChange(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onRunPipeline}
          disabled={isPipelineRunning}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed rounded-lg transition-colors"
        >
          <Play className="w-4 h-4 fill-current" />
          <span>
            {isPipelineRunning
              ? videoStyle === 'human-actors'
                ? 'Casting & Generating Realistic Human AI Video…'
                : videoStyle === 'character'
                  ? 'Directing Consistent Character Video…'
                  : videoStyle === 'animated'
                    ? 'Running 7-Stage AI Animation Agents…'
                    : 'Running 7-Stage Cinema Agents…'
              : videoStyle === 'human-actors'
                ? 'Generate Realistic Human AI Video'
                : videoStyle === 'character'
                  ? 'Generate Consistent Character Video'
                  : videoStyle === 'animated'
                    ? 'Generate AI Animated Video'
                    : 'Generate Realistic AI Video'}
          </span>
        </button>
      </section>
    </div>
  );
}
