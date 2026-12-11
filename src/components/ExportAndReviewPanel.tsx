import { AlertTriangle, CheckCircle2, Download, Film, RefreshCw } from 'lucide-react';
import { ExportedVideoResult, ExportProgress } from '../engine/videoComposer';
import {
  getVideoDimensions,
  QualityReviewResult,
  StoryboardScene,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
} from '../types/studio';

interface ExportAndReviewPanelProps {
  projectTitle: string;
  scenes: StoryboardScene[];
  aspectRatio: VideoAspectRatio;
  language: VideoLanguage;
  qualityReview: QualityReviewResult | null;
  isReviewLoading: boolean;
  onRunQualityReview: () => void;
  onApplyScriptPolish: (sceneNumber: number, revisedNarration: string) => void;
  exportProgress: ExportProgress | null;
  exportedVideo: ExportedVideoResult | null;
  exportError: string | null;
  ffmpegAvailable: boolean;
  onRenderFinalVideo: () => void;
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
  qualityReview,
  isReviewLoading,
  onRunQualityReview,
  onApplyScriptPolish,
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
          Generate a storyboard and realistic HD footage in the Studio first, then return here to review quality and export your finished MP4 cinema video.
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
  const isExporting = Boolean(exportProgress && exportProgress.phase !== 'done');
  const exportExt = exportedVideo?.transcodedToMp4 ? 'mp4' : 'webm';
  const safeFileSlug = (projectTitle || 'framecast-cinema')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Quality Director Review & Final MP4 Export
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Audit footage continuity, narration pacing, and cinematography with Gemini, then composite and download your finished HD video.
          </p>
        </div>

        <button
          type="button"
          onClick={onRenderFinalVideo}
          disabled={isExporting}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Film className="w-4 h-4" />
          <span>{isExporting ? 'Assembling Cinema MP4…' : 'Render & Export Final MP4'}</span>
        </button>
      </div>

      {/* Production Specification Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Output Format ({aspectRatio})</div>
          <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {getVideoDimensions(aspectRatio).width} × {getVideoDimensions(aspectRatio).height}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">30 fps · H.264 / AAC</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Total Runtime</div>
          <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums mt-1">
            {totalDuration.toFixed(1)}s
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{scenes.length} cinema scenes</div>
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
          <div className="text-xs text-slate-500">Encoder Pipeline</div>
          <div className="font-mono text-lg font-semibold text-slate-900 mt-1">
            {ffmpegAvailable ? 'FFmpeg MP4' : 'Browser WebM'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Multi-Shot Canvas + Web Audio</div>
        </div>
      </div>

      {/* Render Progress & Final Downloadable MP4 Player */}
      {(exportProgress || exportedVideo || exportError) && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Cinema Video Composer Output</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {exportProgress?.message || 'Rendered cinema video ready for playback and download.'}
              </p>
            </div>
            {exportedVideo && (
              <a
                href={exportedVideo.blobUrl}
                download={exportedVideo.fileName || `${safeFileSlug}.${exportExt}`}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>
                  Download {exportExt.toUpperCase()} ({formatBytes(exportedVideo.sizeBytes)})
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
                Format: {exportedVideo.mimeType} · Size: {formatBytes(exportedVideo.sizeBytes)} ·{' '}
                {exportedVideo.transcodedToMp4
                  ? 'Assembled with server-side FFmpeg (H.264 + AAC)'
                  : 'Captured via WebM MediaRecorder'}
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
              Audits HD footage continuity, documentary voiceover pacing (WPM), and cinematography balance across all scenes.
            </p>
          </div>
          <button
            type="button"
            onClick={onRunQualityReview}
            disabled={isReviewLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isReviewLoading ? 'animate-spin' : ''}`} />
            <span>{isReviewLoading ? 'Reviewing…' : 'Re-Run Validation'}</span>
          </button>
        </div>

        {!qualityReview && !isReviewLoading && (
          <p className="text-sm text-slate-500">
            Click &ldquo;Re-Run Validation&rdquo; to audit footage continuity, narration pace, and cinematography.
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
              {qualityReview.checks.map((check) => (
                <div
                  key={check.id}
                  className="border border-slate-200 rounded-xl p-4 space-y-2.5 bg-slate-50/50"
                >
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
              ))}
            </div>

            {qualityReview.suggestedScriptPolish && qualityReview.suggestedScriptPolish.length > 0 && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Suggested Narration Improvements
                </h3>
                <div className="space-y-3">
                  {qualityReview.suggestedScriptPolish.map((item, idx) => (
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
                        className="px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Apply & Re-Voice
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
