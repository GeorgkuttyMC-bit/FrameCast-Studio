export type WorkspaceTab = 'studio' | 'pipeline' | 'storyboard' | 'export';

export type VideoOutputStyle = 'realistic' | 'animated' | 'character' | 'human-actors' | 'cinema-webgl';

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

export interface CharacterFaceCrop {
  cx: number;
  cy: number;
  size: number;
}

export interface Character3DAppearance {
  skinToneHex: string;
  hairColorHex: string;
  hairStyleType: 'short-cropped' | 'wavy-medium' | 'long' | 'bun-updo' | 'bald';
  hasBeard: boolean;
  beardColorHex?: string;
  hasGlasses: boolean;
  outfitColorHex: string;
  secondaryOutfitHex: string;
  outfitStyle: 'suit' | 'casual' | 'traditional' | 'sporty' | 'jacket';
  bodyBuild: 'slim' | 'average' | 'broad';
  faceCrop: CharacterFaceCrop;
}

export type CharacterStoryAction =
  | 'walk-and-talk'
  | 'present-explain'
  | 'wave-greet'
  | 'hero-stride'
  | 'point-reveal'
  | 'thoughtful-nod'
  | 'celebrate'
  | 'dialogue-two-shot';

export type CharacterCameraShot =
  | 'medium-hero'
  | 'close-up-dialogue'
  | 'full-body-walk'
  | 'orbit-showcase'
  | 'two-shot';

export interface AttachedCharacterRef {
  id: string;
  name: string;
  role: string;
  imageDataUrl: string;
}

export interface CharacterBible {
  name: string;
  role: string;
  ageRange: string;
  appearanceSummary: string;
  facialFeatures: string;
  hairStyle: string;
  wardrobeLock: string;
  voiceToneHint?: string;
  seed: number;
  basePortraitPrompt: string;
  continuityRules: string[];
  masterPortraitUrl?: string;
  portraitProvider?: string;
  directorModelLabel: string;
  userUploadedReference?: boolean;
  directAnimateMode?: boolean;
  appearance3d?: Character3DAppearance;
  attachedCharacters?: {
    id: string;
    name: string;
    role: string;
    portraitUrl: string;
    appearance3d?: Character3DAppearance;
  }[];
}

export type CharacterRenderMode =
  | 'threejs-3d-character'
  | 'kontext-wan-video'
  | 'pulid-wan-video'
  | 'wan22-i2v-video'
  | 'wan21-i2v-video'
  | 'ltx-i2v-video'
  | 'wan-flf-video'
  | 'motion-video-local'
  | 'kontext-depth-3d'
  | 'pulid-depth-3d'
  | 'seed-flux-depth-3d'
  | 'reference-depth-3d';

export type CharacterFraming =
  | 'close-up'
  | 'medium-shot'
  | 'over-shoulder'
  | 'wide-establishing'
  | 'two-shot';

export interface CharacterSceneAsset {
  renderMode: CharacterRenderMode;
  videoUrl?: string;
  keyframeUrl?: string;
  secondaryFaceUrl?: string;
  framing: CharacterFraming;
  seed: number;
  kontextPrompt?: string;
  wanMotionPrompt?: string;
  directorNote: string;
  directorModelLabel: string;
  engineLabel: string;
  identitySource: string;
  characterName?: string;
  characterRole?: string;
  usedAttachedPortrait?: boolean;
  isRealAiVideo?: boolean;
  videoStatusNote?: string;
  storyAction?: CharacterStoryAction;
  cameraShot?: CharacterCameraShot;
  expression?: 'confident' | 'warm-smile' | 'serious' | 'excited' | 'thoughtful';
  appearance3d?: Character3DAppearance;
  secondaryAppearance3d?: Character3DAppearance;
  three3dSpec?: Three3DSceneSpec;
  loading?: boolean;
}

export function isCharacterSceneReady(asset?: CharacterSceneAsset): boolean {
  return Boolean(
    asset &&
      !asset.loading &&
      (asset.renderMode === 'threejs-3d-character' || asset.videoUrl || asset.keyframeUrl)
  );
}

export interface HumanActorProfile {
  id: string;
  name: string;
  role: string;
  ageRange: string;
  ethnicityAndLook: string;
  hairAndStyle: string;
  wardrobe: string;
  expressionStyle: string;
  lockedIdentityTag?: string;
  referencePortraitUrl?: string;
  faceLockSource?: string;
  voiceHint?: string;
  seed: number;
}

export interface HumanActorSceneAssignment {
  sceneIndex: number;
  sceneTitle: string;
  primaryActorId: string;
  actorIds: string[];
  location: string;
  continuityBeat: string;
  shotFraming: CharacterFraming;
}

export interface HumanActorCastBible {
  projectTitle: string;
  castingStyle: string;
  seed: number;
  actors: HumanActorProfile[];
  sceneAssignments?: HumanActorSceneAssignment[];
  continuityScriptText?: string;
  continuityRules: string[];
  directorModelLabel: string;
}

export type HumanActorRenderMode =
  | 'ltx-i2v-video'
  | 'ltx-t2v-video'
  | 'wan22-i2v-video'
  | 'flux-cinema-2shot';

export interface HumanActorSceneAsset {
  renderMode: HumanActorRenderMode;
  videoUrl?: string;
  keyframeUrl?: string;
  secondaryKeyframeUrl?: string;
  referencePortraitUrl?: string;
  primaryActorId?: string;
  actorIds?: string[];
  actorNames: string[];
  framing: CharacterFraming;
  cameraMovement: string;
  cinemaPrompt: string;
  motionPrompt: string;
  seed: number;
  engineLabel: string;
  identityLocked?: boolean;
  identityEngineLabel?: string;
  directorNote: string;
  directorModelLabel: string;
  isRealAiVideo: boolean;
  videoStatusNote?: string;
  loading?: boolean;
}

export function isHumanActorSceneReady(asset?: HumanActorSceneAsset): boolean {
  return Boolean(
    asset &&
      !asset.loading &&
      (asset.videoUrl || asset.keyframeUrl)
  );
}

export type CinemaWebglEnvironment =
  | 'rainy-highway-bus'
  | 'night-city-avenue'
  | 'misty-mountain-road'
  | 'coastal-bridge-storm'
  | 'neon-market-rain'
  | 'rural-temple-lane'
  | 'spice-coast-harbor'
  | 'royal-palace-courtyard'
  | 'futuristic-skyline'
  | 'deep-forest-sanctuary'
  | 'desert-caravan-dunes'
  | 'mountain-summit-camp'
  | 'spice-market-bazaar';

export type CinemaWebglTimeOfDay = 'night' | 'blue-hour' | 'rainy-dusk' | 'dawn-mist';

export type CinemaWebglHeroType =
  | 'vintage-bus'
  | 'modern-coach'
  | 'train-carriage'
  | 'car-convoy'
  | 'tram'
  | 'pedestrian-lantern'
  | 'wooden-sailing-ship'
  | 'traditional-boat'
  | 'royal-pavilion'
  | 'ancient-chariot'
  | 'futuristic-monolith'
  | 'mountain-camp'
  | 'spice-stall';

export type CinemaWebglCameraPreset =
  | 'low-wet-road-track'
  | 'hero-front-3q'
  | 'side-dolly-forest'
  | 'rear-tail-lights'
  | 'aerial-pullback'
  | 'window-pass-by';

export interface CinemaWebglSceneSpec {
  environment: CinemaWebglEnvironment;
  timeOfDay: CinemaWebglTimeOfDay;
  heroVehicleOrSubject: CinemaWebglHeroType;
  instancing: {
    trees: number;
    bushes: number;
    grassTufts: number;
  };
  weather: {
    rainIntensity: number;
    mistDensity: number;
    puddleCoverage: number;
    windStrength: number;
  };
  lighting: {
    lampColorHex: string;
    headlightColorHex: string;
    tailLightHex: string;
    windowGlowHex: string;
    skyTopHex: string;
    skyHorizonHex: string;
    fogHex: string;
    coolShadowHex: string;
    warmHighlightHex: string;
  };
  cameraPreset: CinemaWebglCameraPreset;
  seed: number;
  physics?: {
    verletWindStrength: number;
    suspensionStiffness: number;
    motionBlurStrength: number;
  };
}

export interface CinemaWebglSceneAsset {
  spec: CinemaWebglSceneSpec;
  directorNote: string;
  directorModelLabel: string;
  engineLabel: string;
  passSummary: string[];
  loading?: boolean;
}

export function isCinemaWebglSceneReady(asset?: CinemaWebglSceneAsset): boolean {
  return Boolean(asset && !asset.loading && asset.spec && asset.spec.environment);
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
  characterMedia?: CharacterSceneAsset;
  humanActorMedia?: HumanActorSceneAsset;
  cinemaWebglMedia?: CinemaWebglSceneAsset;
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
