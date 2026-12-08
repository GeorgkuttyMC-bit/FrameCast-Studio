import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { Camera, FileText, Globe, Upload, X } from 'lucide-react';
import { HUMAN_BODY_PRESETS, PRESENTER_PRESETS, SAMPLE_BRIEFS, VOICE_OPTIONS } from '../data/presets';
import {
  FaceLandmarks,
  HumanBodyId,
  PresenterFraming,
  VIDEO_ASPECT_OPTIONS,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
  VoicePersona,
} from '../types/studio';

interface StudioComposerPanelProps {
  presenterName: string;
  onPresenterNameChange: (name: string) => void;
  presenterImageSrc: string;
  humanBodyId: HumanBodyId;
  onHumanBodyIdChange: (bodyId: HumanBodyId) => void;
  isCustomFace: boolean;
  onSelectPresetPresenter: (presetId: string) => void;
  onUploadFaceDataUrl: (dataUrl: string, label: string) => void;
  landmarks: FaceLandmarks;
  isAnalyzingFace: boolean;
  voicePersona: VoicePersona;
  onVoicePersonaChange: (voice: VoicePersona) => void;
  expressiveTts: boolean;
  onExpressiveTtsChange: (val: boolean) => void;
  defaultFraming: PresenterFraming;
  onDefaultFramingChange: (framing: PresenterFraming) => void;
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
  onUploadDocumentFile: (file: { name: string; base64: string; mimeType: string; sizeKb: number } | null) => void;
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
  presenterName,
  onPresenterNameChange,
  presenterImageSrc,
  humanBodyId,
  onHumanBodyIdChange,
  isCustomFace,
  onSelectPresetPresenter,
  onUploadFaceDataUrl,
  landmarks,
  isAnalyzingFace,
  voicePersona,
  onVoicePersonaChange,
  expressiveTts,
  onExpressiveTtsChange,
  defaultFraming,
  onDefaultFramingChange,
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
  const faceInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const openCamera = async () => {
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoPreviewRef.current) {
          videoPreviewRef.current.srcObject = stream;
          videoPreviewRef.current.play().catch(() => {});
        }
      });
    } catch {
      setCameraError('Camera access was blocked or unavailable. You can upload a portrait photo instead.');
    }
  };

  const captureFromCamera = () => {
    const vid = videoPreviewRef.current;
    if (!vid || vid.videoWidth === 0) return;
    const size = Math.min(vid.videoWidth, vid.videoHeight);
    const sx = (vid.videoWidth - size) / 2;
    const sy = (vid.videoHeight - size) / 2;
    const c = document.createElement('canvas');
    c.width = 768;
    c.height = 768;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.drawImage(vid, sx, sy, size, size, 0, 0, 768, 768);
      const dataUrl = c.toDataURL('image/jpeg', 0.92);
      onUploadFaceDataUrl(dataUrl, 'Camera Presenter');
    }
    stopCamera();
  };

  const handleFaceFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const rawBase = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        const looksLikeCameraId = /^(img|pxl|dsc|vid|screenshot|\d[\d\s]*)/i.test(rawBase);
        const cleanName = !rawBase || looksLikeCameraId ? 'Studio Presenter' : rawBase;
        onUploadFaceDataUrl(reader.result, cleanName);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleDocFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const commaIdx = reader.result.indexOf(',');
        const base64 = commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : '';
        onUploadDocumentFile({
          name: file.name,
          base64,
          mimeType: file.type || 'application/octet-stream',
          sizeKb: Math.max(1, Math.round(file.size / 1024)),
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {/* 1. Presenter Face & Voice Configuration */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">1. Presenter Face & Voice</h2>
            <p className="text-xs text-slate-500 mt-1">
              Upload any front-facing portrait or pick a studio presenter. Gemini Vision maps eyes, lips, and jaw for realistic face animation on a moving full-body stage presenter.
            </p>
          </div>
        </div>

        {/* Active Presenter Preview + Upload / Camera Actions */}
        <div className="flex items-center gap-4">
          <div className="w-20 h-20 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
            <img
              src={presenterImageSrc}
              alt={presenterName}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={presenterName}
                onChange={(e) => onPresenterNameChange(e.target.value)}
                aria-label="Presenter display name"
                className="w-full text-sm font-medium text-slate-900 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-600 focus:outline-none pb-0.5"
              />
            </div>

            <div className="text-xs text-slate-500">
              {isAnalyzingFace ? (
                <span>Mapping facial landmarks with Gemini Vision...</span>
              ) : (
                <span>
                  {isCustomFace ? 'Attached custom face' : 'Studio presenter'} ·{' '}
                  {landmarks.faceDetected
                    ? `Landmarks locked (${Math.round(landmarks.confidence * 100)}%)`
                    : 'Default portrait anchor'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => faceInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Face Photo</span>
              </button>

              <button
                type="button"
                onClick={cameraOpen ? stopCamera : openCamera}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{cameraOpen ? 'Close Camera' : 'Capture Camera'}</span>
              </button>

              <input
                ref={faceInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFaceFileChange}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {/* Inline Camera Capture View */}
        {cameraError && <p className="text-xs text-red-600">{cameraError}</p>}
        {cameraOpen && (
          <div className="rounded-lg border border-slate-200 overflow-hidden bg-slate-950 p-3 space-y-3">
            <video
              ref={videoPreviewRef}
              playsInline
              muted
              className="w-full max-h-56 object-cover rounded-md"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={stopCamera}
                className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={captureFromCamera}
                className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
              >
                Use Captured Frame
              </button>
            </div>
          </div>
        )}

        {/* Built-in Studio Presenters */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-600">Or choose a studio presenter</div>
          <div className="grid grid-cols-3 gap-2.5">
            {PRESENTER_PRESETS.map((preset) => {
              const selected = !isCustomFace && presenterImageSrc === preset.imageUrl;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectPresetPresenter(preset.id)}
                  className={`text-left p-2 rounded-lg border transition-colors ${
                    selected
                      ? 'border-blue-600 bg-blue-50/50'
                      : 'border-slate-200 hover:border-slate-300 bg-white'
                  }`}
                >
                  <div className="aspect-square rounded-md overflow-hidden bg-slate-100 mb-2">
                    <img
                      src={preset.imageUrl}
                      alt={preset.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="text-xs font-medium text-slate-900 truncate">{preset.name}</div>
                  <div className="text-[11px] text-slate-500 truncate">{preset.role}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Photorealistic AI Human Body Selector */}
        <div className="space-y-1.5 pt-3 border-t border-slate-100">
          <label htmlFor="human-body-select" className="block text-xs font-medium text-slate-700">
            AI Human Character Body (Auto-matched to your attached face)
          </label>
          <select
            id="human-body-select"
            value={humanBodyId}
            onChange={(e) => onHumanBodyIdChange(e.target.value as HumanBodyId)}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
          >
            {HUMAN_BODY_PRESETS.map((body) => (
              <option key={body.id} value={body.id}>
                {body.label} — {body.outfitNote}
              </option>
            ))}
          </select>
        </div>

        {/* Voice Persona & Framing */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <div className="space-y-1.5">
            <label htmlFor="voice-select" className="block text-xs font-medium text-slate-700">
              Free Gemini 3.8 Voice
            </label>
            <select
              id="voice-select"
              value={voicePersona}
              onChange={(e) => onVoicePersonaChange(e.target.value as VoicePersona)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label} — {v.descriptor}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="framing-select" className="block text-xs font-medium text-slate-700">
              Presenter Stage Mode
            </label>
            <select
              id="framing-select"
              value={defaultFraming}
              onChange={(e) => onDefaultFramingChange(e.target.value as PresenterFraming)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              <option value="full-body-left">VR Spatial · Walk Into Content (Left)</option>
              <option value="full-body-right">VR Spatial · Walk Into Content (Right)</option>
              <option value="split">Split Stage Portrait</option>
              <option value="pip">Picture-in-Picture Corner</option>
              <option value="full">Full Portrait Close-Up</option>
            </select>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
          <div>
            <div className="text-xs font-medium text-slate-800">Expressive Voice Design Mode</div>
            <div className="text-[11px] text-slate-500">
              Uses gemini-3.8-flash-tts instead of flash-lite-tts for richer vocal inflection
            </div>
          </div>
          <input
            type="checkbox"
            checked={expressiveTts}
            onChange={(e) => onExpressiveTtsChange(e.target.checked)}
            className="w-4 h-4 accent-blue-600 rounded"
          />
        </label>
      </section>

      {/* 2. Source Content Input */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">2. Content Input</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Feed a script, PDF, DOCX, PPTX, or public web URL to the Content Processing Agent.
            </p>
          </div>
        </div>

        {/* Input Mode Segmented Control */}
        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => onSourceModeChange('text')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'text' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Text / Brief</span>
          </button>
          <button
            type="button"
            onClick={() => onSourceModeChange('file')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'file' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>PDF / Office</span>
          </button>
          <button
            type="button"
            onClick={() => onSourceModeChange('url')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'url' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Web URL</span>
          </button>
        </div>

        {sourceMode === 'text' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500 mr-1">Load sample:</span>
              {SAMPLE_BRIEFS.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => {
                    onRawTextChange(sample.content);
                    onTargetDurationSecChange(sample.durationSec);
                    onToneChange(sample.tone);
                  }}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                >
                  {sample.label}
                </button>
              ))}
            </div>

            <textarea
              rows={6}
              value={rawText}
              onChange={(e) => onRawTextChange(e.target.value)}
              placeholder="Paste your article, product brief, presentation notes, or raw script..."
              className="w-full p-3 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600 resize-y leading-relaxed"
            />
          </div>
        )}

        {sourceMode === 'file' && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => docInputRef.current?.click()}
              className="w-full py-7 px-4 border border-dashed border-slate-300 rounded-xl bg-slate-50 hover:bg-slate-100/70 transition-colors flex flex-col items-center justify-center gap-2 text-center"
            >
              <Upload className="w-5 h-5 text-slate-500" />
              <span className="text-sm font-medium text-slate-800">
                Choose a PDF, DOCX, PPTX, TXT, or Markdown file
              </span>
              <span className="text-xs text-slate-500">
                Extracted automatically by the Content Processing Agent
              </span>
            </button>

            <input
              ref={docInputRef}
              type="file"
              accept=".pdf,.docx,.pptx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain"
              onChange={handleDocFileChange}
              className="hidden"
            />

            {uploadedFile && (
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-900 truncate">{uploadedFile.name}</div>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {uploadedFile.sizeKb} KB · Ready for extraction
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onUploadDocumentFile(null)}
                  aria-label="Remove uploaded file"
                  className="p-1 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}

        {sourceMode === 'url' && (
          <div className="space-y-2">
            <label htmlFor="source-url-input" className="block text-xs font-medium text-slate-700">
              Public Article or Documentation URL
            </label>
            <input
              id="source-url-input"
              type="url"
              value={sourceUrl}
              onChange={(e) => onSourceUrlChange(e.target.value)}
              placeholder="https://example.com/product-announcement"
              className="w-full px-3 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600"
            />
            <p className="text-[11px] text-slate-500">
              Gemini URL Context reads public web pages cleanly to extract talking points.
            </p>
          </div>
        )}

        {/* Video Language & Aspect Ratio Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
          <div className="space-y-1.5">
            <label htmlFor="language-select" className="block text-xs font-medium text-slate-700">
              Video Language
            </label>
            <select
              id="language-select"
              value={language}
              onChange={(e) => onLanguageChange(e.target.value as VideoLanguage)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              {VIDEO_LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.label} {lang.nativeLabel !== lang.label ? `(${lang.nativeLabel})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="aspect-select" className="block text-xs font-medium text-slate-700">
              Video Aspect Ratio
            </label>
            <select
              id="aspect-select"
              value={aspectRatio}
              onChange={(e) => onAspectRatioChange(e.target.value as VideoAspectRatio)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              {VIDEO_ASPECT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} · {opt.width}×{opt.height}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Production Settings Row */}
        <div className="grid grid-cols-3 gap-3 pt-1">
          <div className="space-y-1">
            <label htmlFor="duration-select" className="block text-xs font-medium text-slate-600">
              Target Length
            </label>
            <select
              id="duration-select"
              value={targetDurationSec}
              onChange={(e) => onTargetDurationSecChange(Number(e.target.value))}
              className="w-full px-2.5 py-2 text-xs font-mono tabular-nums text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              <option value={30}>30 sec</option>
              <option value={40}>40 sec</option>
              <option value={55}>55 sec</option>
              <option value={75}>75 sec</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="scenes-select" className="block text-xs font-medium text-slate-600">
              Scenes
            </label>
            <select
              id="scenes-select"
              value={sceneCount}
              onChange={(e) => onSceneCountChange(Number(e.target.value))}
              className="w-full px-2.5 py-2 text-xs font-mono tabular-nums text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            >
              <option value={3}>3 scenes</option>
              <option value={4}>4 scenes</option>
              <option value={5}>5 scenes</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="tone-input" className="block text-xs font-medium text-slate-600">
              Style Tone
            </label>
            <input
              id="tone-input"
              type="text"
              value={tone}
              onChange={(e) => onToneChange(e.target.value)}
              className="w-full px-2.5 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={onRunPipeline}
          disabled={isPipelineRunning}
          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed rounded-lg transition-colors"
        >
          {isPipelineRunning
            ? 'Running Multi-Agent Video Pipeline...'
            : 'Run Agentic Video Pipeline'}
        </button>
      </section>
    </div>
  );
}
