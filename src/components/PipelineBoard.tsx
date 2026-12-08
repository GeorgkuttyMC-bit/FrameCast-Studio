import { AlertCircle, CheckCircle2, Circle, Loader2 } from 'lucide-react';
import { AgentStageState, ContentAnalysisResult, FaceLandmarks, StoryboardScene } from '../types/studio';

interface PipelineBoardProps {
  stages: AgentStageState[];
  analysis: ContentAnalysisResult | null;
  landmarks: FaceLandmarks;
  scenes: StoryboardScene[];
  ffmpegAvailable: boolean;
  onRunPipeline: () => void;
  onRetryQualityReview?: () => void;
  isPipelineRunning: boolean;
}

const FREE_STACK_ROWS = [
  { component: 'Content & Script LLM', tool: 'Gemini 4 Hydrogen / 3.1 Flash Lite', tier: 'Free Tier API' },
  { component: 'Storyboard & Cinematographer', tool: 'Gemini 4 Hydrogen JSON Shot Director', tier: 'Free Tier API' },
  { component: 'Full-Body & Face Animator', tool: 'Gemini Vision Landmarks + Multi-Viseme Full-Body Stage Rig', tier: 'Free Tier + Local GPU' },
  { component: 'Voice Synthesis (TTS)', tool: 'Gemini 3.8 Flash Lite TTS / Flash TTS (24kHz WAV)', tier: 'Free Tier API' },
  { component: 'AI B-Roll Video Agent', tool: 'Wikimedia Commons CC0 Video + Motion Visuals + 60fps Cinema Engine', tier: 'Free Public API + Local Render' },
  { component: 'Final Video Composer', tool: 'Web Audio + MediaRecorder + FFmpeg H.264 MP4', tier: 'Built-in Local Assembly' },
  { component: 'Quality Review Agent', tool: 'Gemini Validation (Lip-Sync, WPM, Visual Audit)', tier: 'Free Tier API' },
];

function StageStatusMark({ status }: { status: AgentStageState['status'] }) {
  if (status === 'running') {
    return <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />;
  }
  if (status === 'done') {
    return <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />;
  }
  if (status === 'error') {
    return <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />;
  }
  return <Circle className="w-4 h-4 text-slate-300 shrink-0" />;
}

function StageCard({
  stage,
  onRetry,
}: {
  stage: AgentStageState;
  onRetry?: () => void;
}) {
  const borderClass =
    stage.status === 'running'
      ? 'border-blue-500 bg-blue-50/30'
      : stage.status === 'error'
        ? 'border-red-300 bg-red-50/30'
        : stage.status === 'done'
          ? 'border-emerald-200 bg-white'
          : 'border-slate-200 bg-white';

  return (
    <div className={`border rounded-xl p-4 space-y-2 transition-colors ${borderClass}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <StageStatusMark status={stage.status} />
          <h3 className="text-sm font-semibold text-slate-900 truncate">{stage.label}</h3>
        </div>
        {typeof stage.durationMs === 'number' && (
          <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
            {(stage.durationMs / 1000).toFixed(1)}s
          </span>
        )}
      </div>

      <div className="text-xs text-slate-500">
        {stage.agentGroup} · {stage.modelLabel}
      </div>

      <p className="text-xs text-slate-700 leading-relaxed">{stage.detail}</p>

      {stage.status === 'error' && onRetry && (
        <div className="pt-1">
          <button
            type="button"
            onClick={onRetry}
            className="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
          >
            Retry Stage
          </button>
        </div>
      )}
    </div>
  );
}

export function PipelineBoard({
  stages,
  analysis,
  landmarks,
  scenes,
  ffmpegAvailable,
  onRunPipeline,
  onRetryQualityReview,
  isPipelineRunning,
}: PipelineBoardProps) {
  const byId = (id: AgentStageState['id']) => stages.find((s) => s.id === id)!;

  const extractStage = byId('content-extract');
  const analysisStage = byId('content-analysis');
  const storyboardStage = byId('storyboard');
  const presenterStage = byId('presenter-landmarks');
  const visualStage = byId('visual-assets');
  const voiceStage = byId('voice-tts');
  const composerStage = byId('video-composer');
  const reviewStage = byId('quality-review');

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Agentic Workflow & Architecture
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Live execution graph mirroring the multi-agent content analysis, parallel presenter/visual/voice synthesis, FFmpeg assembly, and Gemini quality review.
          </p>
        </div>

        <button
          type="button"
          onClick={onRunPipeline}
          disabled={isPipelineRunning}
          className="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {isPipelineRunning ? 'Pipeline Executing...' : 'Re-Run Full Pipeline'}
        </button>
      </div>

      {/* Execution Flow Graph matching the attached Mermaid Architecture */}
      <div className="space-y-4">
        {/* Layer 1: Sequential Content Processing & Storyboarding */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <StageCard stage={extractStage} />
          <StageCard stage={analysisStage} />
          <StageCard stage={storyboardStage} />
        </div>

        {/* Visual Connector Divider */}
        <div className="flex items-center gap-3 text-xs text-slate-500 px-1">
          <span className="h-px flex-1 bg-slate-200" />
          <span>Narration Timeline Splits into 3 Parallel Synthesis Branches</span>
          <span className="h-px flex-1 bg-slate-200" />
        </div>

        {/* Layer 2: 3 Parallel Agent Branches (Presenter / Visuals / Voice) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <StageCard stage={presenterStage} />
          <StageCard stage={visualStage} />
          <StageCard stage={voiceStage} />
        </div>

        {/* Visual Connector Divider */}
        <div className="flex items-center gap-3 text-xs text-slate-500 px-1">
          <span className="h-px flex-1 bg-slate-200" />
          <span>Tracks Converge into Video Composer & Quality Review</span>
          <span className="h-px flex-1 bg-slate-200" />
        </div>

        {/* Layer 3: Video Composer + Quality Review Agent */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <StageCard stage={composerStage} />
          <StageCard
            stage={reviewStage}
            onRetry={scenes.length > 0 ? onRetryQualityReview : undefined}
          />
        </div>
      </div>

      {/* Live Extracted Outputs Preview */}
      {analysis && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">{analysis.projectTitle}</h2>
              <p className="text-xs text-slate-500 mt-1">
                Audience: {analysis.audience} · Tone: {analysis.tone} ·{' '}
                <span className="font-mono tabular-nums">{analysis.extractedSourceChars.toLocaleString()}</span> chars analyzed
              </p>
            </div>
            <div className="text-xs font-mono text-slate-600 tabular-nums">
              {scenes.length} scenes · Face tracking {Math.round(landmarks.confidence * 100)}% ·{' '}
              {ffmpegAvailable ? 'FFmpeg H.264 Ready' : 'WebM Ready'}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Executive Summary & Takeaways</h3>
              <p className="text-sm text-slate-700 leading-relaxed">{analysis.summary}</p>
              <ul className="space-y-2 pt-1">
                {analysis.keyTakeaways.map((item, idx) => (
                  <li key={idx} className="text-sm text-slate-700 flex items-start gap-2.5">
                    <span className="font-mono text-xs text-blue-600 pt-0.5 tabular-nums">
                      0{idx + 1}.
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Generated Presentation Script</h3>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-700 leading-relaxed max-h-60 overflow-y-auto whitespace-pre-wrap">
                {analysis.presentationScript}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Free-Tier Model & Architecture Reference Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">Free-Tier Production Stack</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Every active agent in this workspace runs exclusively on zero-cost / free-tier AI models and local browser/FFmpeg media assembly.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">Architecture Component</th>
                <th className="py-3 px-6">Active Implementation</th>
                <th className="py-3 px-6 text-right">Cost Profile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {FREE_STACK_ROWS.map((row) => (
                <tr key={row.component} className="hover:bg-slate-50/60">
                  <td className="py-3 px-6 font-medium text-slate-900">{row.component}</td>
                  <td className="py-3 px-6 text-slate-600">{row.tool}</td>
                  <td className="py-3 px-6 text-right font-mono text-xs text-emerald-700 tabular-nums">
                    {row.tier}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
