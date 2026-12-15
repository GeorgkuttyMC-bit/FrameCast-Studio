import React, { useRef, useState } from 'react';
import { Film, FileText, Globe, Layers, Play, Upload, Volume2 } from 'lucide-react';
import {
  COLOR_GRADE_OPTIONS,
  OVERLAY_STYLE_OPTIONS,
  SAMPLE_BRIEFS,
  VOICE_OPTIONS,
} from '../data/presets';
import {
  CinemaColorGrade,
  CinemaOverlayStyle,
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
  isPipelineRunning,
  onRunPipeline,
}: StudioComposerPanelProps) {
  const docInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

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
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700">Output Video Style</label>
            <span className="text-[11px] text-slate-500">100% Free-Tier AI</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                  3-shot AI-curated HD videos & photography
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
                  Free Wan 2.2 / FLUX 3D CGI & Three.js PBR
                </div>
              </div>
            </button>
          </div>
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
              ? videoStyle === 'animated'
                ? 'Running 7-Stage AI Animation Agents…'
                : 'Running 7-Stage Cinema Agents…'
              : videoStyle === 'animated'
                ? 'Generate AI Animated Video'
                : 'Generate Realistic AI Video'}
          </span>
        </button>
      </section>
    </div>
  );
}
