import { Film, Play, RefreshCw, Volume2 } from 'lucide-react';
import { PresenterFraming, SceneVisualKind, StoryboardScene } from '../types/studio';

interface StoryboardEditorProps {
  scenes: StoryboardScene[];
  bRollLoadingSceneId: string | null;
  onUpdateScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  onRegenerateSceneVoice: (sceneId: string) => void;
  onRegenerateSceneBRoll: (sceneId: string) => void;
  onPreviewSceneInStudio: (index: number) => void;
  onGoToStudio: () => void;
}

const VISUAL_KIND_LABELS: { value: SceneVisualKind; label: string }[] = [
  { value: 'ai-broll-video', label: 'AI B-Roll Video' },
  { value: 'cinematic-motion', label: 'AI Motion Cinema' },
  { value: 'slide-bullets', label: 'Executive Slide' },
  { value: 'data-chart', label: 'Animated Data Chart' },
  { value: 'architecture-flow', label: 'Architecture Flow' },
  { value: 'timeline-roadmap', label: 'Timeline Roadmap' },
  { value: 'comparison-grid', label: 'Comparison Slide' },
  { value: 'editorial-quote', label: 'Editorial Spotlight' },
];

export function StoryboardEditor({
  scenes,
  bRollLoadingSceneId,
  onUpdateScene,
  onRegenerateSceneVoice,
  onRegenerateSceneBRoll,
  onPreviewSceneInStudio,
  onGoToStudio,
}: StoryboardEditorProps) {
  if (scenes.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">No storyboard scenes generated yet</h2>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Add source content and a presenter face in the Studio view, then run the agentic pipeline to generate editable scenes, AI B-roll videos, and voice tracks.
        </p>
        <button
          type="button"
          onClick={onGoToStudio}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
        >
          Open Studio Composer
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Storyboard, AI B-Roll & Scene Script Editor
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Fine-tune narration lines, full-body presenter stage side, and content-matched B-roll video queries. Re-fetch B-roll or re-voice any scene individually.
          </p>
        </div>
        <div className="text-xs font-mono text-slate-600 tabular-nums">
          {scenes.length} scenes ·{' '}
          {scenes
            .reduce((acc, s) => acc + (s.actualAudioDurationSec || s.estimatedDurationSec || 6), 0)
            .toFixed(1)}
          s total
        </div>
      </div>

      <div className="space-y-4">
        {scenes.map((scene, idx) => {
          const wordCount = scene.narration.trim().split(/\s+/).filter(Boolean).length;
          const dur = scene.actualAudioDurationSec || scene.estimatedDurationSec || 6;
          const isFetchingBRoll = bRollLoadingSceneId === scene.id;
          const bRollSource = scene.visual.bRollMedia?.sourceLabel || 'AI-Directed Motion Cinema Engine';

          return (
            <article
              key={scene.id}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-semibold text-blue-600 tabular-nums">
                      Scene 0{scene.sceneNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{dur.toFixed(1)}s</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{wordCount} words</span>
                    <span aria-hidden="true">·</span>
                    <span>{scene.audioDataUrl ? 'Voice synced' : 'Voice pending'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{bRollSource}</span>
                  </div>
                  <h2 className="text-base font-semibold text-slate-900 mt-1">{scene.title}</h2>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRegenerateSceneVoice(scene.id)}
                    disabled={scene.audioLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${scene.audioLoading ? 'animate-spin' : ''}`} />
                    <span>{scene.audioLoading ? 'Synthesizing...' : 'Re-Voice Scene'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onPreviewSceneInStudio(idx)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Preview</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Spoken Narration Script */}
                <div className="lg:col-span-7 space-y-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Presenter Spoken Narration
                  </label>
                  <textarea
                    rows={3}
                    value={scene.narration}
                    onChange={(e) => onUpdateScene(scene.id, { narration: e.target.value })}
                    className="w-full p-3 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600 leading-relaxed"
                  />
                  {scene.audioError && (
                    <p className="text-xs text-red-600">{scene.audioError}</p>
                  )}
                  {scene.audioDataUrl && (
                    <div className="flex items-center gap-2 pt-1">
                      <Volume2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <audio controls src={scene.audioDataUrl} className="h-8 w-full max-w-sm" />
                    </div>
                  )}
                </div>

                {/* Framing & AI B-Roll Controls */}
                <div className="lg:col-span-5 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-700">
                        Presenter Framing
                      </label>
                      <select
                        value={scene.framing}
                        onChange={(e) =>
                          onUpdateScene(scene.id, { framing: e.target.value as PresenterFraming })
                        }
                        className="w-full px-2.5 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      >
                        <option value="full-body-left">Full Body · Moving Left</option>
                        <option value="full-body-right">Full Body · Moving Right</option>
                        <option value="split">Split Stage</option>
                        <option value="pip">Picture-in-Picture</option>
                        <option value="full">Full Presenter</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-700">
                        Content Screen Mode
                      </label>
                      <select
                        value={scene.visual.kind}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: { ...scene.visual, kind: e.target.value as SceneVisualKind },
                          })
                        }
                        className="w-full px-2.5 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      >
                        {VISUAL_KIND_LABELS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      AI B-Roll Video Subject Query
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={scene.visual.videoSearchQuery || ''}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: { ...scene.visual, videoSearchQuery: e.target.value },
                          })
                        }
                        placeholder="e.g. solar panels energy, robotics lab"
                        className="flex-1 min-w-0 px-3 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => onRegenerateSceneBRoll(scene.id)}
                        disabled={isFetchingBRoll}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <Film className={`w-3.5 h-3.5 ${isFetchingBRoll ? 'animate-spin' : ''}`} />
                        <span>{isFetchingBRoll ? 'Matching...' : 'Fetch Video'}</span>
                      </button>
                    </div>
                    {scene.visual.bRollMedia?.title && (
                      <p className="text-[11px] text-slate-500 truncate">
                        Active clip: {scene.visual.bRollMedia.title}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Chapter Lower-Third Title
                    </label>
                    <input
                      type="text"
                      value={scene.visual.headline}
                      onChange={(e) =>
                        onUpdateScene(scene.id, {
                          visual: { ...scene.visual, headline: e.target.value },
                        })
                      }
                      className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
