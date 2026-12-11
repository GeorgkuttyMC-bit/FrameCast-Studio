import { CinemaColorGrade, CinemaOverlayStyle, VoicePersona } from '../types/studio';

export const VOICE_OPTIONS: {
  id: VoicePersona;
  label: string;
  descriptor: string;
  styleHint: string;
}[] = [
  {
    id: 'Charon',
    label: 'Charon',
    descriptor: 'Warm documentary narrator',
    styleHint: 'Measured, cinematic documentary narrator with rich vocal clarity',
  },
  {
    id: 'Kore',
    label: 'Kore',
    descriptor: 'Clear & authoritative',
    styleHint: 'Poised, crisp editorial narrator with natural pacing',
  },
  {
    id: 'Zephyr',
    label: 'Zephyr',
    descriptor: 'Bright & conversational',
    styleHint: 'Modern, engaging explainer voice with clear articulation',
  },
  {
    id: 'Puck',
    label: 'Puck',
    descriptor: 'Energetic storyteller',
    styleHint: 'Upbeat, expressive storyteller for dynamic short-form videos',
  },
  {
    id: 'Fenrir',
    label: 'Fenrir',
    descriptor: 'Deep & cinematic',
    styleHint: 'Deep, resonant film voiceover with dramatic gravitas',
  },
];

export const COLOR_GRADE_OPTIONS: {
  id: CinemaColorGrade;
  label: string;
  description: string;
}[] = [
  { id: 'cinematic-teal', label: 'Cinematic Film', description: 'Balanced shadows with subtle filmic contrast' },
  { id: 'warm-documentary', label: 'Warm Documentary', description: 'Golden natural highlights and rich warmth' },
  { id: 'editorial-clean', label: 'Editorial Crisp', description: 'True-to-life neutral photography grade' },
  { id: 'natural-emerald', label: 'Nature & Earth', description: 'Lush organic greens and deep clarity' },
  { id: 'nocturne-gold', label: 'Nocturne Amber', description: 'Moody twilight contrast with amber highlights' },
];

export const OVERLAY_STYLE_OPTIONS: {
  id: CinemaOverlayStyle;
  label: string;
}[] = [
  { id: 'lower-third', label: 'Minimal Chapter Lower-Third' },
  { id: 'clean-cinema', label: 'Pure Full-Screen Cinema (No Overlays)' },
  { id: 'metric-callout', label: 'Editorial Key Metric Overlay' },
  { id: 'title-card', label: 'Opening Cinema Title Card' },
];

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
    id: 'renewable-future',
    label: 'Clean Energy Transformation',
    category: 'Documentary Film',
    durationSec: 40,
    tone: 'Cinematic science documentary',
    audience: 'General curious viewers and sustainability leaders',
    content: `The Global Clean Energy Transition

Across deserts, coastlines, and mountain ridges, modern solar arrays and offshore wind turbines are reshaping how cities power daily life.

1. Solar Scale Breakthrough: Next-generation utility solar farms now deliver electricity at less than half the cost of a decade ago, turning sunlit plains into clean energy powerhouses.
2. Offshore Wind Corridors: Giant coastal turbines capture steady ocean winds day and night, supplying millions of homes with zero-emission power.
3. Smart Grid Storage: Grid-scale battery stations balance peak demand in milliseconds, storing midday sunshine for evening city skylines.
4. Cleaner Cities Ahead: Electric rail, quiet urban transit, and green architecture are already cutting urban emissions while creating cleaner air for the next generation.`,
  },
  {
    id: 'space-exploration',
    label: 'Deep Space Exploration',
    category: 'Science Explainer',
    durationSec: 45,
    tone: 'Inspiring cinematic documentary',
    audience: 'Science enthusiasts and students',
    content: `Exploring the Next Frontier in Orbit and Beyond

Earth observation satellites, space telescopes, and autonomous rovers are revealing our planet and solar system in unprecedented detail.

- Orbital Earth Watch: High-resolution satellites track ocean currents, forest canopies, and weather systems in real time to protect vulnerable coastlines.
- Lunar & Martian Horizons: New robotic missions test autonomous navigation, solar habitats, and water-ice extraction across distant craters.
- Deep-Field Telescopes: Infrared space observatories peer billions of light-years back in time, uncovering galaxies formed just after the dawn of the universe.
- Human Ingenuity: International engineering teams combine lightweight materials, AI flight control, and clean propulsion to push exploration farther than ever.`,
  },
  {
    id: 'kerala-backwaters',
    label: 'Kerala Backwaters & Heritage',
    category: 'Travel & Culture',
    durationSec: 35,
    tone: 'Warm travel documentary',
    audience: 'Global travelers and cultural storytellers',
    content: `Discovering the Tranquil Backwaters of Kerala

Along India's southwestern Malabar Coast lies a luminous network of palm-fringed lagoons, tranquil canals, and misty tea-covered hills.

1. Living Waterways: Traditional wooden kettuvallam houseboats glide peacefully past emerald rice paddies and quiet lakeside villages.
2. Western Ghats Highlands: Rising above the coast, Munnar's rolling green tea plantations and cool waterfalls shelter rich tropical wildlife.
3. Spice & Culinary Heritage: Fresh cardamom, black pepper, coconut, and coastal spices connect centuries of maritime trade with vibrant local cuisine.
4. Timeless Rhythm: From sunrise fishing nets in Kochi to golden sunset reflections on Vembanad Lake, Kerala blends nature and culture in serene harmony.`,
  },
];
