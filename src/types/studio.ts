export type WorkspaceTab = 'studio' | 'pipeline' | 'storyboard' | 'export';

export type VideoOutputStyle = 'realistic' | 'animated';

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
    label: '16:9 Widescreen Cinema',
    shortLabel: '16:9',
    width: 1280,
    height: 720,
    platformHint: 'YouTube · Documentary · Web',
  },
  {
    id: '9:16',
    label: '9:16 Vertical Cinema',
    shortLabel: '9:16',
    width: 720,
    height: 1280,
    platformHint: 'Reels · Shorts · TikTok',
  },
  {
    id: '1:1',
    label: '1:1 Square Social',
    shortLabel: '1:1',
    width: 1080,
    height: 1080,
    platformHint: 'LinkedIn · Social Feed',
  },
  {
    id: '4:5',
    label: '4:5 Editorial Portrait',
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

export type CinemaOverlayStyle =
  | 'clean-cinema'
  | 'lower-third'
  | 'metric-callout'
  | 'title-card';

export type CinemaColorGrade =
  | 'cinematic-teal'
  | 'warm-documentary'
  | 'editorial-clean'
  | 'natural-emerald'
  | 'nocturne-gold';

export type VoicePersona = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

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
  | 'visual-assets'
  | 'voice-tts'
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

export interface BRollMediaAsset {
  mediaKind: 'video' | 'animated-image' | 'procedural';
  videoUrl?: string;
  imageUrl?: string;
  secondaryImageUrl?: string;
  tertiaryImageUrl?: string;
  posterUrl?: string;
  title: string;
  sourceLabel: string;
  searchQueryUsed: string;
  relevanceNote?: string;
  aiVerified?: boolean;
  loading?: boolean;
}

export type AnimatedAccentType =
  | 'sunbeams'
  | 'floating-sparks'
  | 'water-ripples'
  | 'starfield'
  | 'wind-flow'
  | 'pulse-rings'
  | 'leaf-drift';

export type AnimatedMotionStyle =
  | 'parallax-glide'
  | 'hero-float'
  | 'zoom-reveal'
  | 'wave-drift'
  | 'orbital-spin';

export type Three3DArchetype =
  | 'royal-palace'
  | 'nature-water'
  | 'futuristic-city'
  | 'space-cosmos'
  | 'cyber-network'
  | 'green-energy'
  | 'bio-science'
  | 'mountain-journey'
  | 'epic-battlefield-fire'
  | 'cinematic-studio';

export type Three3DLightingMood =
  | 'golden-hour'
  | 'twilight-glow'
  | 'night-neon'
  | 'sunlit-day'
  | 'dramatic-ember';

export type Three3DCameraRig =
  | 'dolly-in'
  | 'orbit-hero'
  | 'crane-reveal'
  | 'flythrough'
  | 'low-angle-pan';

export type Three3DParticleStyle =
  | 'embers'
  | 'dust-motes'
  | 'stars'
  | 'rain-sparks'
  | 'fireflies'
  | 'data-nodes';

export interface Three3DSceneSpec {
  archetype: Three3DArchetype;
  lightingMood: Three3DLightingMood;
  cameraRig: Three3DCameraRig;
  heroTitleHint: string;
  keyLightHex: string;
  rimLightHex: string;
  fogHex: string;
  groundHex: string;
  accentHex: string;
  waterReflective: boolean;
  particleStyle: Three3DParticleStyle;
}

export type AnimatedRenderMode = 'wan-video' | 'cgi-3d-depth' | 'threejs-3d-pbr';

export interface AnimatedSceneAsset {
  renderMode?: AnimatedRenderMode;
  wanVideoUrl?: string;
  cgiKeyframeUrl?: string;
  three3dSpec?: Three3DSceneSpec;
  wanMotionPrompt?: string;
  cgiImagePrompt?: string;
  backgroundSvgDataUrl?: string;
  midgroundSvgDataUrl?: string;
  foregroundSvgDataUrl?: string;
  motionStyle: AnimatedMotionStyle;
  animatedAccents: AnimatedAccentType;
  palette: {
    bgTop: string;
    bgBottom: string;
    accent: string;
    highlight: string;
  };
  artDirectionNote: string;
  modelUsed: string;
  engineLabel?: string;
  loading?: boolean;
}

export function isAnimatedSceneReady(anim?: AnimatedSceneAsset): boolean {
  return Boolean(
    anim &&
      !anim.loading &&
      (anim.wanVideoUrl ||
        anim.cgiKeyframeUrl ||
        anim.three3dSpec?.archetype ||
        anim.midgroundSvgDataUrl)
  );
}

export interface SceneVisualAsset {
  overlayStyle: CinemaOverlayStyle;
  colorGrade: CinemaColorGrade;
  kicker: string;
  headline: string;
  subheadline: string;
  accentHex: string;
  metrics: { label: string; value: string }[];
  captionHighlight: string;
  exactVisualSubject?: string;
  videoSearchQuery: string;
  secondaryShotQuery?: string;
  tertiaryShotQuery?: string;
  fallbackVideoQuery: string;
  shotPrompt: string;
  cameraMotion: CameraMotionType;
  bRollTheme: BRollTheme;
  bRollMedia?: BRollMediaAsset;
  animatedMedia?: AnimatedSceneAsset;
}

export interface StoryboardScene {
  id: string;
  sceneNumber: number;
  title: string;
  narration: string;
  emotion: 'confident' | 'enthusiastic' | 'thoughtful' | 'urgent' | 'warm';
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
  id: 'footage-continuity' | 'narration' | 'cinematography';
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

export interface SavedProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  sceneCount: number;
  durationSec: number;
  voice: VoicePersona;
}
