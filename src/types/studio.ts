export type WorkspaceTab = 'studio' | 'pipeline' | 'storyboard' | 'export';

export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:5';

export type VideoLanguage = 'en' | 'ml' | 'de';

export interface VideoAspectOption {
  id: VideoAspectRatio;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  platformHint: string;
}

export const VIDEO_ASPECT_OPTIONS: VideoAspectOption[] = [
  {
    id: '16:9',
    label: '16:9 Landscape',
    shortLabel: '16:9',
    width: 1280,
    height: 720,
    platformHint: 'YouTube · Presentations',
  },
  {
    id: '9:16',
    label: '9:16 Vertical',
    shortLabel: '9:16',
    width: 720,
    height: 1280,
    platformHint: 'Reels · Shorts · TikTok',
  },
  {
    id: '1:1',
    label: '1:1 Square',
    shortLabel: '1:1',
    width: 1080,
    height: 1080,
    platformHint: 'LinkedIn · Social Feed',
  },
  {
    id: '4:5',
    label: '4:5 Portrait',
    shortLabel: '4:5',
    width: 864,
    height: 1080,
    platformHint: 'Instagram Portrait',
  },
];

export interface VideoLanguageOption {
  id: VideoLanguage;
  label: string;
  nativeLabel: string;
  bcp47: string;
}

export const VIDEO_LANGUAGE_OPTIONS: VideoLanguageOption[] = [
  { id: 'en', label: 'English', nativeLabel: 'English', bcp47: 'en-US' },
  { id: 'ml', label: 'Malayalam', nativeLabel: 'മലയാളം', bcp47: 'ml-IN' },
  { id: 'de', label: 'German', nativeLabel: 'Deutsch', bcp47: 'de-DE' },
];

export function getVideoDimensions(aspectRatio: VideoAspectRatio): { width: number; height: number } {
  const found = VIDEO_ASPECT_OPTIONS.find((opt) => opt.id === aspectRatio);
  return found ? { width: found.width, height: found.height } : { width: 1280, height: 720 };
}

export type PresenterFraming =
  | 'full-body-left'
  | 'full-body-right'
  | 'split'
  | 'pip'
  | 'full';

export type HumanBodyId =
  | 'exec-male'
  | 'keynote-male'
  | 'exec-female'
  | 'broadcast-female';

export interface HumanBodyPreset {
  id: HumanBodyId;
  label: string;
  outfitNote: string;
  imageUrl: string;
  headCenterX: number;
  headCenterY: number;
  neckCutY: number;
  headWidthRatio: number;
  headHeightRatio: number;
  feetY: number;
  hipY: number;
  shoulderY: number;
  gestureHandX: number;
  gestureHandY: number;
}

export type VoicePersona = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type SceneVisualKind =
  | 'ai-broll-video'
  | 'cinematic-motion'
  | 'slide-bullets'
  | 'data-chart'
  | 'architecture-flow'
  | 'timeline-roadmap'
  | 'comparison-grid'
  | 'editorial-quote';

export type BRollTheme =
  | 'tech-network'
  | 'energy-nature'
  | 'urban-future'
  | 'space-science'
  | 'studio-abstract'
  | 'business-workspace';

export type CameraMotionType =
  | 'dolly-in'
  | 'pan-right'
  | 'pan-left'
  | 'crane-up'
  | 'orbit-zoom';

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
  suggestedBodyId?: HumanBodyId;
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

export interface BRollMediaAsset {
  mediaKind: 'video' | 'animated-image' | 'procedural';
  videoUrl?: string;
  imageUrl?: string;
  posterUrl?: string;
  title: string;
  sourceLabel: string;
  searchQueryUsed: string;
  loading?: boolean;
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
  // AI B-Roll Video Direction fields
  videoSearchQuery?: string;
  fallbackVideoQuery?: string;
  shotPrompt?: string;
  cameraMotion?: CameraMotionType;
  bRollTheme?: BRollTheme;
  bRollMedia?: BRollMediaAsset;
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
  defaultBodyId: HumanBodyId;
}

export interface SavedProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  sceneCount: number;
  durationSec: number;
  voice: VoicePersona;
}
