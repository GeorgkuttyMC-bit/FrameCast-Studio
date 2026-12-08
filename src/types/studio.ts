export type WorkspaceTab = 'studio' | 'pipeline' | 'storyboard' | 'export';

export type PresenterFraming = 'split' | 'pip' | 'full';

export type VoicePersona = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type SceneVisualKind =
  | 'slide-bullets'
  | 'data-chart'
  | 'architecture-flow'
  | 'timeline-roadmap'
  | 'comparison-grid'
  | 'editorial-quote';

export type AgentStageId =
  | 'content-extract'
  | 'content-analysis'
  | 'storyboard'
  | 'presenter-landmarks'
  | 'voice-tts'
  | 'visual-assets'
  | 'video-composer'
  | 'quality-review';

export type AgentStageStatus = 'idle' | 'running' | 'done' | 'error';

export interface AgentStageState {
  id: AgentStageId;
  label: string;
  agentGroup: string;
  modelLabel: string;
  status: AgentStageStatus;
  detail: string;
  durationMs?: number;
}

export interface FaceLandmarks {
  faceDetected: boolean;
  confidence: number;
  faceBox: { x: number; y: number; width: number; height: number };
  leftEye: { x: number; y: number; width: number; height: number };
  rightEye: { x: number; y: number; width: number; height: number };
  leftEyebrow: { x: number; y: number; width: number };
  rightEyebrow: { x: number; y: number; width: number };
  mouthCenter: { x: number; y: number };
  mouthWidth: number;
  mouthHeight: number;
  upperLipY: number;
  lowerLipY: number;
  chinY: number;
  skinToneHex: string;
  lipToneHex: string;
  shadowToneHex: string;
  backgroundToneHex: string;
  presenterStyleNote: string;
}

export interface ChartDatum {
  label: string;
  value: number;
  unit?: string;
}

export interface FlowNodeSpec {
  title: string;
  subtitle: string;
}

export interface SceneVisualAsset {
  kind: SceneVisualKind;
  kicker: string;
  headline: string;
  subheadline: string;
  accentHex: string;
  backgroundMood: 'midnight' | 'slate' | 'cobalt' | 'emerald' | 'warm-graphite';
  bullets: string[];
  metrics: { label: string; value: string }[];
  chartData: ChartDatum[];
  flowNodes: FlowNodeSpec[];
  bRollMotion: 'pan-zoom' | 'parallax-grid' | 'pulse-flow' | 'rise-bars';
  captionHighlight: string;
}

export interface StoryboardScene {
  id: string;
  sceneNumber: number;
  title: string;
  narration: string;
  emotion: 'confident' | 'enthusiastic' | 'thoughtful' | 'urgent' | 'warm';
  framing: PresenterFraming;
  estimatedDurationSec: number;
  actualAudioDurationSec?: number;
  audioDataUrl?: string;
  audioLoading?: boolean;
  audioError?: string;
  visual: SceneVisualAsset;
}

export interface ContentAnalysisResult {
  projectTitle: string;
  summary: string;
  audience: string;
  tone: string;
  keyTakeaways: string[];
  presentationScript: string;
  extractedSourceChars: number;
}

export interface QualityCheckItem {
  id: 'lip-sync' | 'narration' | 'visual-quality';
  title: string;
  status: 'passed' | 'attention';
  metricLabel: string;
  summary: string;
  recommendation: string;
}

export interface QualityReviewResult {
  overallVerdict: 'ready' | 'needs-tuning';
  averageWpm: number;
  totalDurationSec: number;
  checks: QualityCheckItem[];
  editorSummary: string;
  suggestedScriptPolish?: {
    sceneNumber: number;
    revisedNarration: string;
    reason: string;
  }[];
}

export interface PresenterPreset {
  id: string;
  name: string;
  role: string;
  recommendedVoice: VoicePersona;
  voiceStyle: string;
  imageUrl: string;
}

export interface SavedProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  sceneCount: number;
  durationSec: number;
  voice: VoicePersona;
}
