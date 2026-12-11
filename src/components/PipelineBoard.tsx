import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import {
  AgentStageState,
  ContentAnalysisResult,
  StoryboardScene,
} from '../types/studio';

interface PipelineBoardProps {
  stages: AgentStageState[];
  analysis: ContentAnalysisResult | null;
  scenes: StoryboardScene[];
  ffmpegAvailable: boolean;
  onRunPipeline: () => void;
  onRetryQualityReview: () => void;
  isPipelineRunning: boolean;
}

const FREE_STACK_ROWS = [
  {
    layer: 'Content & Script Director',
    role: 'Extract PDF/DOCX/PPTX/URL & write cinematic documentary narration',
    tech: 'Gemini 4 Hydrogen + Gemini 3.5 Flash Lite (Free)',
  },
  {
    layer: 'Cinematography Director',
    role: 'Extract exact real-world subjects & 3 visual shot queries per scene',
    tech: 'Gemini 4 Hydrogen (Medium Thinking JSON)',
  },
  {
    layer: 'AI Visual Curator Agent',
    role: 'Verify & curate 3 exact-match HD shots per scene with zero off-topic clips',
    tech: 'Gemini 3.5 Flash Lite + Wikipedia / Openverse / Wikimedia / NASA',
  },
  {
    layer: 'AI Animation Art Director',
    role: 'Generate 3-layer 2.5D illustrated scenes with 60fps parallax & motion accents',
    tech: 'Gemini 4 Hydrogen / Gemini 3.5 Flash Lite (Free)',
  },
  {
    layer: 'Voiceover Narration Agent',
    role: 'Synthesize natural multilingual 24kHz WAV narration per scene',
    tech: 'Gemini 3.8 Flash Lite TTS / Flash TTS (Free)',
  },
  {
    layer: 'Cinema Composer & Grader',
    role: 'Composite 3-shot optical crossfades, camera motion, color grade & MP4',
    tech: 'HD Canvas + Browser WebCodecs H.264 MP4 / FFmpeg',
  },
  {
    layer: 'Quality Director Review',
    role: 'Audit footage continuity, voiceover cadence (WPM), and cinema composition',
    tech: 'Gemini 4 Hydrogen Quality Audit',
  },
];

function StageIcon({ status }: { status: AgentStageState['status'] }) {
  if (status === 'done') {
    return <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />;
  }
  if (status === 'running') {
    return <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />;
  }
  if (status === 'error') {
    return <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />;
  }
  return <Circle className="w-4 h-4 text-slate-300 shrink-0" />;
}

export function PipelineBoard({
  stages,
  analysis,
  scenes,
  ffmpegAvailable,
  onRunPipeline,
  onRetryQualityReview,
  isPipelineRunning,
}: PipelineBoardProps) {
  const getStage = (id: AgentStageState['id']) => stages.find((s) => s.id === id);

  const sequentialTop = [
    getStage('content-extract'),
    getStage('content-analysis'),
    getStage('storyboard'),
  ].filter(Boolean) as AgentStageState[];

  const parallelMiddle = [
    getStage('visual-assets'),
    getStage('voice-tts'),
  ].filter(Boolean) as AgentStageState[];

  const convergenceBottom = [
    getStage('video-composer'),
    getStage('quality-review'),
  ].filter(Boolean) as AgentStageState[];

  const qualityStage = getStage('quality-review');
  const footageVideoCount = scenes.filter((s) => s.visual.bRollMedia?.mediaKind === 'video').length;
  const dualShotCount = scenes.filter((s) => Boolean(s.visual.bRollMedia?.secondaryImageUrl)).length;

  const renderCard = (stage: AgentStageState) => {
    const borderTone =
      stage.status === 'running'
        ? 'border-blue-400 bg-blue-50/30'
        : stage.status === 'done'
          ? 'border-emerald-200 bg-white'
          : stage.status === 'error'
            ? 'border-red-200 bg-red-50/30'
            : 'border-slate-200 bg-white';

    return (
      <div
        key={stage.id}
        className={`rounded-xl border p-4 space-y-2 transition-colors ${borderTone}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <StageIcon status={stage.status} />
            <h3 className="text-sm font-semibold text-slate-900 truncate">{stage.label}</h3>
          </div>
          {stage.durationMs !== undefined && (
            <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
              {(stage.durationMs / 1000).toFixed(1)}s
            </span>
          )}
        </div>
        <div className="text-[11px] font-medium text-slate-500">
          {stage.agentGroup} · <span className="font-mono text-slate-600">{stage.modelLabel}</span>
        </div>
        <p className="text-xs text-slate-700 leading-relaxed">{stage.detail}</p>
      </div>
    );
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            7-Stage Realistic Cinema Agent Architecture
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Specialized free-tier Gemini agents direct your story, scout multi-source HD footage & cutaway shots in parallel with voiceover narration, and assemble a graded MP4 film.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {qualityStage?.status === 'error' && scenes.length > 0 && (
            <button
              type="button"
              onClick={onRetryQualityReview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Review</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRunPipeline}
            disabled={isPipelineRunning}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{isPipelineRunning ? 'Agents Running…' : 'Run All 7 Agents'}</span>
          </button>
        </div>
      </div>

      {/* Directed Acyclic Agent Execution Graph */}
      <div className="space-y-4">
        {/* Layer 1: Content & Cinematography Direction */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {sequentialTop.map(renderCard)}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 py-1">
          <div className="h-px flex-1 bg-slate-200" />
          <span className="font-medium text-slate-600">
            Shot List Splits into 2 Parallel Synthesis Agents
          </span>
          <div className="h-px flex-1 bg-slate-200" />
        </div>

        {/* Layer 2: Parallel HD Footage Scout & Voiceover TTS */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {parallelMiddle.map(renderCard)}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 py-1">
          <div className="h-px flex-1 bg-slate-200" />
          <span className="font-medium text-slate-600">
            HD Footage & 24kHz Narration Converge into Cinema Composer & Quality Director
          </span>
          <div className="h-px flex-1 bg-slate-200" />
        </div>

        {/* Layer 3: Cinema Video Composer & Quality Director Review */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {convergenceBottom.map(renderCard)}
        </div>
      </div>

      {/* Live Production Metrics & Narrative Brief Summary */}
      {analysis && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">{analysis.projectTitle}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Audience: {analysis.audience} · Tone: {analysis.tone}
              </p>
            </div>
            <div className="font-mono text-xs text-slate-600 tabular-nums">
              {scenes.length} scenes · {footageVideoCount} HD video clips · {dualShotCount} dual-shot cuts
            </div>
          </div>
          <p className="text-sm text-slate-700 leading-relaxed">{analysis.summary}</p>
          {analysis.keyTakeaways.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {analysis.keyTakeaways.map((item, i) => (
                <div
                  key={i}
                  className="text-xs text-slate-700 bg-slate-50 border border-slate-100 rounded-lg px-3 py-2"
                >
                  <span className="font-mono text-blue-600 font-semibold mr-1.5">0{i + 1}</span>
                  {item}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Zero-Cost Stack Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Free-Tier AI Models & Public HD Cinema Media Stack
          </h3>
          <span className="text-xs text-slate-500">
            {ffmpegAvailable ? 'H.264 MP4 (WebCodecs + FFmpeg)' : 'Built-in H.264 MP4 Export'}
          </span>
        </div>
        <div className="divide-y divide-slate-100">
          {FREE_STACK_ROWS.map((row) => (
            <div
              key={row.layer}
              className="px-5 py-3 grid grid-cols-1 md:grid-cols-12 gap-2 text-xs items-center"
            >
              <div className="md:col-span-3 font-semibold text-slate-900">{row.layer}</div>
              <div className="md:col-span-5 text-slate-600">{row.role}</div>
              <div className="md:col-span-4 font-mono text-slate-700 md:text-right">{row.tech}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
