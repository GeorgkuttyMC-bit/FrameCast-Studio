import { FaceLandmarks, HumanBodyPreset, PresenterPreset, VoicePersona } from '../types/studio';

export const HUMAN_BODY_PRESETS: HumanBodyPreset[] = [
  {
    id: 'exec-male',
    label: 'Executive Male (Navy Suit)',
    outfitNote: 'Midnight navy blazer, white shirt & charcoal trousers',
    imageUrl: '/src/assets/images/human_body_exec_male_1796720306548.jpg',
    headCenterX: 0.5,
    headCenterY: 0.132,
    neckCutY: 0.194,
    headWidthRatio: 0.215,
    headHeightRatio: 0.162,
    feetY: 0.96,
    hipY: 0.545,
    shoulderY: 0.235,
    gestureHandX: 0.59,
    gestureHandY: 0.41,
  },
  {
    id: 'keynote-male',
    label: 'Keynote Male (Smart Jacket)',
    outfitNote: 'Slate casual jacket, black tee & navy trousers',
    imageUrl: '/src/assets/images/human_body_keynote_male_1796720306900.jpg',
    headCenterX: 0.502,
    headCenterY: 0.126,
    neckCutY: 0.19,
    headWidthRatio: 0.218,
    headHeightRatio: 0.162,
    feetY: 0.96,
    hipY: 0.535,
    shoulderY: 0.228,
    gestureHandX: 0.62,
    gestureHandY: 0.365,
  },
  {
    id: 'exec-female',
    label: 'Executive Female (Charcoal Suit)',
    outfitNote: 'Charcoal structured blazer & ivory silk blouse',
    imageUrl: '/src/assets/images/human_body_exec_female_1796720308307.jpg',
    headCenterX: 0.503,
    headCenterY: 0.138,
    neckCutY: 0.204,
    headWidthRatio: 0.228,
    headHeightRatio: 0.168,
    feetY: 0.946,
    hipY: 0.525,
    shoulderY: 0.24,
    gestureHandX: 0.56,
    gestureHandY: 0.425,
  },
  {
    id: 'broadcast-female',
    label: 'Broadcast Female (Burgundy Blazer)',
    outfitNote: 'Deep burgundy blazer, cream blouse & navy trousers',
    imageUrl: '/src/assets/images/human_body_broadcast_female_1796720309265.jpg',
    headCenterX: 0.504,
    headCenterY: 0.166,
    neckCutY: 0.23,
    headWidthRatio: 0.224,
    headHeightRatio: 0.165,
    feetY: 0.956,
    hipY: 0.545,
    shoulderY: 0.262,
    gestureHandX: 0.615,
    gestureHandY: 0.372,
  },
];

export const PRESENTER_PRESETS: PresenterPreset[] = [
  {
    id: 'elena',
    name: 'Elena Vance',
    role: 'Technology Anchor',
    recommendedVoice: 'Kore',
    voiceStyle: 'Clear, poised executive news anchor with warm articulation',
    imageUrl: '/src/assets/images/presenter_elena_studio_1796712848880.jpg',
    defaultBodyId: 'exec-female',
  },
  {
    id: 'marcus',
    name: 'Marcus Reid',
    role: 'Broadcast Educator',
    recommendedVoice: 'Charon',
    voiceStyle: 'Confident, measured studio educator with crisp pacing',
    imageUrl: '/src/assets/images/presenter_marcus_studio_1796712851630.jpg',
    defaultBodyId: 'exec-male',
  },
  {
    id: 'priya',
    name: 'Priya Nair',
    role: 'Product Narrator',
    recommendedVoice: 'Zephyr',
    voiceStyle: 'Approachable, modern product presenter with energetic clarity',
    imageUrl: '/src/assets/images/presenter_priya_studio_1796712850447.jpg',
    defaultBodyId: 'broadcast-female',
  },
];

export const VOICE_OPTIONS: {
  id: VoicePersona;
  label: string;
  descriptor: string;
}[] = [
  { id: 'Kore', label: 'Kore', descriptor: 'Clear & composed' },
  { id: 'Charon', label: 'Charon', descriptor: 'Warm & authoritative' },
  { id: 'Zephyr', label: 'Zephyr', descriptor: 'Bright & conversational' },
  { id: 'Puck', label: 'Puck', descriptor: 'Upbeat & expressive' },
  { id: 'Fenrir', label: 'Fenrir', descriptor: 'Deep & steady' },
];

export const DEFAULT_FACE_LANDMARKS: FaceLandmarks = {
  faceDetected: true,
  confidence: 0.94,
  faceBox: { x: 0.31, y: 0.14, width: 0.38, height: 0.44 },
  leftEye: { x: 0.435, y: 0.285, width: 0.068, height: 0.026 },
  rightEye: { x: 0.565, y: 0.285, width: 0.068, height: 0.026 },
  leftEyebrow: { x: 0.435, y: 0.252, width: 0.085 },
  rightEyebrow: { x: 0.565, y: 0.252, width: 0.085 },
  mouthCenter: { x: 0.5, y: 0.422 },
  mouthWidth: 0.135,
  mouthHeight: 0.028,
  upperLipY: 0.412,
  lowerLipY: 0.435,
  chinY: 0.505,
  skinToneHex: '#d8b098',
  lipToneHex: '#b36e6b',
  shadowToneHex: '#7d5646',
  backgroundToneHex: '#848b92',
  presenterStyleNote: 'Centered studio headshot with balanced front lighting.',
};

export interface SampleBrief {
  id: string;
  label: string;
  category: string;
  durationSec: number;
  tone: string;
  audience: string;
  content: string;
}

export const SAMPLE_BRIEFS: SampleBrief[] = [
  {
    id: 'agentic-pipeline',
    label: 'Agentic Video Architecture',
    category: 'Technical Briefing',
    durationSec: 40,
    tone: 'Clear technical keynote',
    audience: 'Engineering leaders and product builders',
    content: `Agentic Presenter Video Generation Pipeline Overview

Modern teams turn static documents—PDFs, slide decks, product specs, and web articles—into studio presenter videos in minutes using coordinated AI agents.

1. Content Processing Agent: Extracts structured text from PDF, DOCX, PPTX, and web URLs, then distills key takeaways and writes a natural spoken narration script.
2. Storyboard & Visual Agent: Divides the script into 4 crisp scenes with varied visual formats—slides, data charts, architecture diagrams, and roadmaps—synchronized to a narration timeline.
3. Parallel Synthesis: While the Voice Agent generates 24kHz studio narration with Gemini 3.8 Flash TTS, the Presenter Vision Agent maps facial landmarks onto the attached portrait photo to drive realistic jaw lip-sync, natural blinking, and subtle head motion.
4. Video Composer & Quality Review: All tracks assemble into a 1280x720 HD video with synchronized captions and FFmpeg H.264 MP4 output, verified by an automated Quality Review Agent checking lip-sync alignment, speaking pace (135-155 WPM), and visual contrast.

Key impact metrics: 92% faster production turnaround, zero studio camera setup, and near-free inference cost using lightweight Gemini Flash models.`,
  },
  {
    id: 'q4-product-launch',
    label: 'Q4 Product Release',
    category: 'Executive Update',
    durationSec: 45,
    tone: 'Confident executive briefing',
    audience: 'Enterprise customers and stakeholders',
    content: `Q4 Platform Release Highlights — SolarGrid Analytics

This quarter we shipped three core upgrades that reduce energy forecasting latency and simplify fleet monitoring across 1,400 commercial microgrids.

- Predictive Load Engine: Cut 24-hour demand forecast error from 6.8% down to 2.1%, saving mid-sized facilities an average of $18,400 per quarter in peak-tariff charges.
- Automated Battery Dispatch: New rule-based agent schedules charge/discharge windows automatically around real-time wholesale pricing, increasing storage ROI by 31%.
- Unified Site Telemetry: Consolidated 14 legacy sensor feeds into a single sub-second timeline dashboard with automated anomaly alerts.

Rollout Roadmap:
Phase 1 (October): Early access across 120 flagship sites.
Phase 2 (November): Full API & webhook migration for utility partners.
Phase 3 (December): Global general availability with zero-downtime upgrade.`,
  },
  {
    id: 'onboarding-explainer',
    label: 'Customer Onboarding Guide',
    category: 'Training Module',
    durationSec: 35,
    tone: 'Warm, approachable educator',
    audience: 'New customers getting started',
    content: `Welcome to Meridian Workspace — Your First 5 Minutes

Getting your team up and running takes three straightforward steps:

Step 1: Connect your knowledge sources. Import project briefs, PDF handbooks, or shared documentation so every teammate works from the same verified source of truth.
Step 2: Configure weekly digest cadences. Choose Monday planning summaries and Friday risk rollups so stakeholders stay aligned without extra status meetings.
Step 3: Invite collaborators with role-based permissions. Assign editors, reviewers, and read-only guests in under 30 seconds.

Teams that complete setup in their first session report 44% fewer recurring status calls and 2.3x faster project handoffs within their first month.`,
  },
];
