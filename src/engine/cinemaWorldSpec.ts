import type {
  CinemaWebglCameraPreset,
  CinemaWebglEnvironment,
  CinemaWebglHeroType,
  CinemaWebglSceneSpec,
  CinemaWebglTimeOfDay,
} from '../types/studio';

export const ROAD_BASED_ENVIRONMENTS = new Set<CinemaWebglEnvironment>([
  'rainy-highway-bus',
  'night-city-avenue',
  'misty-mountain-road',
  'coastal-bridge-storm',
  'neon-market-rain',
  'rural-temple-lane',
]);

export function isRoadEnvironment(env: CinemaWebglEnvironment): boolean {
  return ROAD_BASED_ENVIRONMENTS.has(env);
}

/**
 * Infers a content-matched 9-pass CinemaWebglSceneSpec in English, Malayalam, or German
 * so scenes never fall back to an unrelated highway bus when a scene hasn't been directed yet.
 */
export function inferCinemaSpecFromText(
  sceneTitle: string,
  narration: string,
  exactVisualSubject: string,
  sceneNumber = 1,
  totalScenes = 4
): CinemaWebglSceneSpec {
  const lower = `${sceneTitle} ${narration} ${exactVisualSubject}`.toLowerCase();

  let environment: CinemaWebglEnvironment = 'deep-forest-sanctuary';
  let heroVehicleOrSubject: CinemaWebglHeroType = 'pedestrian-lantern';
  let timeOfDay: CinemaWebglTimeOfDay = sceneNumber === totalScenes ? 'dawn-mist' : 'blue-hour';
  let cameraPreset: CinemaWebglCameraPreset =
    (['hero-front-3q', 'low-wet-road-track', 'side-dolly-forest', 'aerial-pullback'] as const)[
      (Math.max(1, sceneNumber) - 1) % 4
    ];

  let lampColorHex = '#ffb566';
  let headlightColorHex = '#fff0cc';
  let tailLightHex = '#ff4a3d';
  let windowGlowHex = '#ffcb77';
  let skyTopHex = '#061021';
  let skyHorizonHex = '#19314d';
  let fogHex = '#0e1d30';
  let coolShadowHex = '#16314c';
  let warmHighlightHex = '#ffd29d';
  let rainIntensity = 0.25;
  let mistDensity = 0.48;
  let puddleCoverage = 0.72;
  let windStrength = 0.52;

  const isCoastOrSpicePort =
    /coast|shore|sea|ocean|harbor|harbour|port|malabar|kochi|calicut|kozhikode|beach|wave|sail|ship|dhow|voyage|island|maritime|fragrant|spice route|trade port|bay|lighthouse|tide|boat|ferry|kettuvallam|തീര|തീരം|തീരത്തേക്ക്|കടൽ|തുറമുഖ|കപ്പൽ|വള്ളം|മണമുള്ള|സുഗന്ധ|കൊച്ചി|കോഴിക്കോട്|മലബാർ|തിര|കടലോരം|küste|meer|hafen|schiff|segel|strand|ozean|duft/.test(
      lower
    );
  const isPalaceOrHistory =
    /palace|king|queen|royal|empire|throne|history|ancient|myth|temple|fort|citadel|kingdom|warrior|crown|dynasty|kaikesi|ravana|ramayana|mahabharata|epic|heritage|monument|castle|sanctum|battle|fire|war|கொട്ടാരം|കൊട്ടാരം|രാജാവ്|രാജ്ഞി|ക്ഷേത്രം|ചരിത്രം|ഇതിഹാസം|യുദ്ധം|കൈകേസി|രാവണൻ|കുംഭകർണ്ണൻ|തീ|കോട്ട|palast|könig|königin|reich|geschichte|tempel|burg|schlacht/.test(
      lower
    );
  const isSpiceMarket =
    /market|bazaar|spice|pepper|cardamom|cinnamon|turmeric|chili|coffee|tea|cook|food|recipe|kitchen|festival|street food|shop|merchant|silk|craft|ചന്ത|സുഗന്ധവ്യഞ്ജന|കുരുമുളക്|ഏലക്ക|കറി|ഭക്ഷണം|ഉത്സവം|കച്ചവടം|വ്യാപാര|markt|gewürz|basar|handel|essen|fest/.test(
      lower
    );
  const isFutureTech =
    /ai\b|tech|robot|cyber|future|futuristic|data|network|cloud|software|chip|digital|quantum|science|space|rocket|orbit|planet|startup|finance|stock|economy|code|algorithm|innovation|satellite|സാങ്കേതിക|ഭവിഷ്യ|റോക്കറ്റ്|ബഹിരാകാശ|കമ്പ്യൂട്ടർ|ശാസ്ത്രം|zukunft|technik|digital|wissenschaft|weltraum|daten/.test(
      lower
    );
  const isDesert =
    /desert|dune|oasis|caravan|camel|sand|arab|egypt|pyramid|silk road|sahara|canyon|മരുഭൂമി|മണൽ|ഒട്ടകം|wüste|düne|oase|karawane|sand/.test(
      lower
    );
  const isMountainSummit =
    /summit|peak|himalaya|everest|climb|trek|snow|glacier|alpine|ridge|mountain top|mount|മല|കൊടുമുടി|ഹിമാലയം|മഞ്ഞ്|പർവ്വതം|gipfel|berg|alpen|schnee/.test(
      lower
    );
  const isForestNature =
    /forest|jungle|nature|tree|river|waterfall|wildlife|ayurveda|herb|monsoon|rainforest|wood|valley|garden|farm|leaf|കാട്|വനം|നദി|മഴ|പ്രകൃതി|മരം|ആയുർവേദ|ഔഷധ|പൂവ്|wald|fluss|natur|dschungel|regenwald/.test(
      lower
    );
  const isBusRoad =
    /\bbus\b|highway|coach|road trip|express 407|interstate|drive|driving|motorway|ബസ്|ഹൈവേ|വണ്ടി|യാത്രാബസ്|autobahn|reisebus/.test(
      lower
    );
  const isTrain = /\btrain\b|railway|locomotive|metro rail|station|ട്രെയിൻ|തീവണ്ടി|റയിൽ|zug|bahnhof/.test(
    lower
  );
  const isCity =
    /city|urban|downtown|skyscraper|avenue|traffic|neon|tokyo|manhattan|metro|നഗരം|ടവർ|stadt|hochhaus/.test(
      lower
    );

  if (isCoastOrSpicePort) {
    environment = 'spice-coast-harbor';
    heroVehicleOrSubject = /boat|canoe|kettuvallam|ferry|backwater|വള്ളം|കായൽ|boot/.test(lower)
      ? 'traditional-boat'
      : 'wooden-sailing-ship';
    timeOfDay = sceneNumber === totalScenes ? 'dawn-mist' : 'blue-hour';
    skyTopHex = '#071429';
    skyHorizonHex = '#2c4866';
    fogHex = '#152a40';
    lampColorHex = '#ffbd69';
    windowGlowHex = '#ffd27d';
    warmHighlightHex = '#ffd08f';
    rainIntensity = /storm|rain|monsoon|മഴ|കൊടുങ്കാറ്റ്|sturm/.test(lower) ? 0.65 : 0.14;
    mistDensity = 0.44;
    puddleCoverage = 0.85;
    windStrength = 0.68;
    cameraPreset = sceneNumber % 2 === 1 ? 'hero-front-3q' : 'aerial-pullback';
  } else if (isPalaceOrHistory) {
    environment = 'royal-palace-courtyard';
    heroVehicleOrSubject = /chariot|battle|war|army|യുദ്ധ|രഥം/.test(lower)
      ? 'ancient-chariot'
      : 'royal-pavilion';
    timeOfDay = 'rainy-dusk';
    skyTopHex = '#140c1f';
    skyHorizonHex = '#4a2a38';
    fogHex = '#231628';
    lampColorHex = '#ffaa44';
    headlightColorHex = '#ffd285';
    windowGlowHex = '#ffbd5c';
    coolShadowHex = '#2b1f40';
    warmHighlightHex = '#ffcb7a';
    rainIntensity = 0.1;
    mistDensity = 0.38;
    windStrength = 0.58;
    cameraPreset = sceneNumber % 2 === 1 ? 'hero-front-3q' : 'low-wet-road-track';
  } else if (isSpiceMarket) {
    environment = 'spice-market-bazaar';
    heroVehicleOrSubject = 'spice-stall';
    timeOfDay = 'blue-hour';
    skyTopHex = '#0e1424';
    skyHorizonHex = '#3b2b2c';
    fogHex = '#1e1920';
    lampColorHex = '#ffae4f';
    windowGlowHex = '#ffcf70';
    rainIntensity = 0.22;
    mistDensity = 0.32;
    cameraPreset = 'low-wet-road-track';
  } else if (isFutureTech) {
    environment = 'futuristic-skyline';
    heroVehicleOrSubject = 'futuristic-monolith';
    timeOfDay = 'night';
    skyTopHex = '#040a18';
    skyHorizonHex = '#0c2748';
    fogHex = '#07162a';
    lampColorHex = '#38bdf8';
    headlightColorHex = '#67e8f9';
    tailLightHex = '#a855f7';
    windowGlowHex = '#7dd3fc';
    coolShadowHex = '#0f294a';
    warmHighlightHex = '#8be9fd';
    rainIntensity = 0.18;
    mistDensity = 0.35;
    cameraPreset = 'hero-front-3q';
  } else if (isDesert) {
    environment = 'desert-caravan-dunes';
    heroVehicleOrSubject = 'royal-pavilion';
    timeOfDay = 'rainy-dusk';
    skyTopHex = '#10142a';
    skyHorizonHex = '#59342b';
    fogHex = '#2a1d1f';
    lampColorHex = '#ffba5c';
    rainIntensity = 0.0;
    mistDensity = 0.26;
    windStrength = 0.72;
    cameraPreset = 'aerial-pullback';
  } else if (isMountainSummit) {
    environment = 'mountain-summit-camp';
    heroVehicleOrSubject = 'mountain-camp';
    timeOfDay = 'blue-hour';
    skyTopHex = '#081428';
    skyHorizonHex = '#2c4a6e';
    fogHex = '#1b2e47';
    lampColorHex = '#ffbc66';
    rainIntensity = 0.08;
    mistDensity = 0.56;
    windStrength = 0.78;
    cameraPreset = 'hero-front-3q';
  } else if (isTrain) {
    environment = 'coastal-bridge-storm';
    heroVehicleOrSubject = 'train-carriage';
    timeOfDay = 'night';
    rainIntensity = 0.55;
    cameraPreset = 'side-dolly-forest';
  } else if (isBusRoad) {
    environment = 'rainy-highway-bus';
    heroVehicleOrSubject = /modern|luxury/.test(lower) ? 'modern-coach' : 'vintage-bus';
    timeOfDay = 'night';
    rainIntensity = 0.62;
    cameraPreset = 'hero-front-3q';
  } else if (isCity) {
    environment = 'night-city-avenue';
    heroVehicleOrSubject = 'car-convoy';
    timeOfDay = 'night';
    rainIntensity = 0.42;
    cameraPreset = 'low-wet-road-track';
  } else if (isForestNature) {
    environment = 'deep-forest-sanctuary';
    heroVehicleOrSubject = 'pedestrian-lantern';
    timeOfDay = 'dawn-mist';
    skyTopHex = '#06151c';
    skyHorizonHex = '#1d3c3f';
    fogHex = '#112628';
    lampColorHex = '#ffc16e';
    rainIntensity = 0.35;
    mistDensity = 0.62;
    cameraPreset = 'side-dolly-forest';
  }

  return {
    environment,
    timeOfDay,
    heroVehicleOrSubject,
    instancing: { trees: 700, bushes: 1500, grassTufts: 5000 },
    weather: {
      rainIntensity,
      mistDensity,
      puddleCoverage,
      windStrength,
    },
    lighting: {
      lampColorHex,
      headlightColorHex,
      tailLightHex,
      windowGlowHex,
      skyTopHex,
      skyHorizonHex,
      fogHex,
      coolShadowHex,
      warmHighlightHex,
    },
    cameraPreset,
    seed: 1001 + sceneNumber * 137,
    physics: {
      verletWindStrength: Math.min(0.85, Math.max(0.35, windStrength)),
      suspensionStiffness: 0.72,
      motionBlurStrength: isRoadEnvironment(environment) ? 0.52 : 0.32,
    },
  };
}
