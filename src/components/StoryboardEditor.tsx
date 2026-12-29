import { Clapperboard, Eye, Film, Layers, Loader2, RefreshCw, Sparkles, UserCheck, Volume2 } from 'lucide-react';
import { COLOR_GRADE_OPTIONS, OVERLAY_STYLE_OPTIONS } from '../data/presets';
import {
  CameraMotionType,
  CinemaColorGrade,
  CinemaOverlayStyle,
  isAnimatedSceneReady,
  isCharacterSceneReady,
  isCinemaWebglSceneReady,
  isHumanActorSceneReady,
  StoryboardScene,
  VideoOutputStyle,
} from '../types/studio';

interface StoryboardEditorProps {
  scenes: StoryboardScene[];
  videoStyle: VideoOutputStyle;
  bRollLoadingSceneId: string | null;
  animLoadingSceneId: string | null;
  charLoadingSceneId: string | null;
  humanActorLoadingSceneId: string | null;
  cinemaWebglLoadingSceneId: string | null;
  onUpdateScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  onRegenerateSceneVoice: (sceneId: string) => void;
  onRegenerateSceneBRoll: (sceneId: string) => void;
  onRegenerateSceneAnimation: (sceneId: string) => void;
  onRegenerateCharacterScene: (sceneId: string) => void;
  onRegenerateHumanActorScene: (sceneId: string) => void;
  onRegenerateCinemaWebglScene: (sceneId: string) => void;
  onPreviewSceneInStudio: (index: number) => void;
  onGoToStudio: () => void;
}

const CAMERA_MOTIONS: { value: CameraMotionType; label: string }[] = [
  { value: 'dolly-in', label: 'Slow Dolly In' },
  { value: 'pan-right', label: 'Smooth Pan Right' },
  { value: 'pan-left', label: 'Smooth Pan Left' },
  { value: 'crane-up', label: 'Aerial Crane Up' },
  { value: 'orbit-zoom', label: 'Gentle Drift Zoom' },
];

export function StoryboardEditor({
  scenes,
  videoStyle,
  bRollLoadingSceneId,
  animLoadingSceneId,
  charLoadingSceneId,
  humanActorLoadingSceneId,
  cinemaWebglLoadingSceneId,
  onUpdateScene,
  onRegenerateSceneVoice,
  onRegenerateSceneBRoll,
  onRegenerateSceneAnimation,
  onRegenerateCharacterScene,
  onRegenerateHumanActorScene,
  onRegenerateCinemaWebglScene,
  onPreviewSceneInStudio,
  onGoToStudio,
}: StoryboardEditorProps) {
  if (scenes.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">No cinema storyboard generated yet</h2>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Run the AI Cinema Agents in the Studio above to generate timed scenes, realistic HD footage shots, and multilingual voiceover tracks.
        </p>
        <button
          type="button"
          onClick={onGoToStudio}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
        >
          Go to Studio
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Cinema Storyboard & Shot Direction
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Fine-tune narration, camera motion, color grade, or visual search queries for any scene—then re-scout fresh HD footage or re-voice instantly.
          </p>
        </div>
        <div className="font-mono text-xs text-slate-500 tabular-nums">
          {scenes.length} scenes ·{' '}
          {scenes
            .reduce((acc, s) => acc + (s.actualAudioDurationSec || s.estimatedDurationSec || 6), 0)
            .toFixed(1)}
          s total
        </div>
      </div>

      <div className="space-y-4">
        {scenes.map((scene, index) => {
          const duration = scene.actualAudioDurationSec || scene.estimatedDurationSec || 6;
          const bRoll = scene.visual.bRollMedia;
          const anim = scene.visual.animatedMedia;
          const charMedia = scene.visual.characterMedia;
          const humanMedia = scene.visual.humanActorMedia;
          const cinemaMedia = scene.visual.cinemaWebglMedia;
          const isScouting = bRollLoadingSceneId === scene.id;
          const isAnimating = animLoadingSceneId === scene.id;
          const isCharShooting = charLoadingSceneId === scene.id;
          const isHumanShooting = humanActorLoadingSceneId === scene.id;
          const isCinemaDirecting = cinemaWebglLoadingSceneId === scene.id;
          const thumbUrl = bRoll?.posterUrl || bRoll?.imageUrl;
          const showAnimPreview = videoStyle === 'animated' && isAnimatedSceneReady(anim);
          const showCharPreview = videoStyle === 'character' && isCharacterSceneReady(charMedia);
          const showHumanPreview = videoStyle === 'human-actors' && isHumanActorSceneReady(humanMedia);
          const showCinemaPreview = videoStyle === 'cinema-webgl' && isCinemaWebglSceneReady(cinemaMedia);

          return (
            <article
              key={scene.id}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              {/* Scene Header Row */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-xs font-semibold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-md shrink-0">
                    Scene 0{scene.sceneNumber}
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                      {scene.title}
                    </h3>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="font-mono">{duration.toFixed(1)}s</span>
                      <span>·</span>
                      <span>{bRoll?.sourceLabel || 'HD Cinema Engine'}</span>
                      {(bRoll?.tertiaryImageUrl || bRoll?.secondaryImageUrl) && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-700 font-medium">
                            {bRoll?.tertiaryImageUrl ? '3-Shot Sequence Ready' : '2-Shot Cutaway Ready'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onPreviewSceneInStudio(index)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Preview</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateSceneBRoll(scene.id)}
                    disabled={isScouting}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {isScouting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Film className="w-3.5 h-3.5" />
                    )}
                    <span>{isScouting ? 'Scouting…' : 'Re-Scout Footage'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateSceneAnimation(scene.id)}
                    disabled={isAnimating}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {isAnimating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Layers className="w-3.5 h-3.5" />
                    )}
                    <span>{isAnimating ? 'Animating…' : anim ? 'Re-Animate' : 'Animate Scene'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateCharacterScene(scene.id)}
                    disabled={isCharShooting}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {isCharShooting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <UserCheck className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isCharShooting
                        ? 'Animating…'
                        : charMedia
                          ? charMedia.renderMode === 'threejs-3d-character'
                            ? 'Re-Animate 3D'
                            : charMedia.isRealAiVideo
                              ? 'Re-Animate Cast'
                              : 'Retry AI Video'
                          : 'Animate Cast'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateHumanActorScene(scene.id)}
                    disabled={isHumanShooting}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {isHumanShooting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Clapperboard className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isHumanShooting
                        ? 'Filming AI…'
                        : humanMedia
                          ? 'Re-Shoot Actor'
                          : 'Shoot AI Actor'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateCinemaWebglScene(scene.id)}
                    disabled={isCinemaDirecting}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {isCinemaDirecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isCinemaDirecting
                        ? 'Directing 3D…'
                        : cinemaMedia
                          ? 'Re-Direct 3D'
                          : 'Direct 3D'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerateSceneVoice(scene.id)}
                    disabled={scene.audioLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    {scene.audioLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>{scene.audioLoading ? 'Voicing…' : 'Re-Voice'}</span>
                  </button>
                </div>
              </div>

              {/* Body: Visual Thumbnail + Editable Narration & Cinematography */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Left 3 cols: Footage Shot Thumbnails */}
                <div className="lg:col-span-3 space-y-2">
                  <div className="relative aspect-video rounded-lg overflow-hidden bg-slate-900 border border-slate-200">
                    {showHumanPreview && humanMedia ? (
                      humanMedia.videoUrl ? (
                        <video
                          src={humanMedia.videoUrl}
                          poster={humanMedia.keyframeUrl}
                          muted
                          loop
                          autoPlay
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <img
                          src={humanMedia.keyframeUrl}
                          alt={`${scene.title} AI actor`}
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : showCharPreview && charMedia ? (
                      charMedia.videoUrl ? (
                        <video
                          src={charMedia.videoUrl}
                          poster={charMedia.keyframeUrl}
                          muted
                          loop
                          autoPlay
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : charMedia.renderMode === 'threejs-3d-character' ? (
                        <div
                          className="w-full h-full flex flex-col items-center justify-center p-3 text-center gap-1.5"
                          style={{
                            background: `radial-gradient(circle at 50% 35%, ${charMedia.three3dSpec?.accentHex || '#3b82f6'}55, ${charMedia.three3dSpec?.fogHex || '#0f172a'} 72%)`,
                          }}
                        >
                          <div className="flex -space-x-2">
                            {charMedia.keyframeUrl && (
                              <img
                                src={charMedia.keyframeUrl}
                                alt={charMedia.characterName || '3D Character'}
                                className="w-10 h-10 rounded-full object-cover border-2 border-white/80 shadow"
                              />
                            )}
                            {charMedia.secondaryFaceUrl && (
                              <img
                                src={charMedia.secondaryFaceUrl}
                                alt="Co-star"
                                className="w-10 h-10 rounded-full object-cover border-2 border-white/80 shadow"
                              />
                            )}
                          </div>
                          <span className="text-[11px] font-semibold text-white capitalize">
                            3D {(charMedia.storyAction || 'present-explain').replace(/-/g, ' ')}
                          </span>
                          <span className="text-[10px] text-white/75 capitalize">
                            {(charMedia.three3dSpec?.archetype || 'cinematic-studio').replace(/-/g, ' ')}
                          </span>
                        </div>
                      ) : (
                        <img
                          src={charMedia.keyframeUrl}
                          alt={`${scene.title} consistent character`}
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : showAnimPreview && anim ? (
                      anim.wanVideoUrl ? (
                        <video
                          src={anim.wanVideoUrl}
                          poster={anim.cgiKeyframeUrl}
                          muted
                          loop
                          autoPlay
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : anim.cgiKeyframeUrl ? (
                        <img
                          src={anim.cgiKeyframeUrl}
                          alt={`${scene.title} 3D CGI keyframe`}
                          className="w-full h-full object-cover"
                        />
                      ) : anim.midgroundSvgDataUrl ? (
                        <>
                          {anim.backgroundSvgDataUrl && (
                            <img
                              src={anim.backgroundSvgDataUrl}
                              alt={`${scene.title} animated background`}
                              className="absolute inset-0 w-full h-full object-cover"
                            />
                          )}
                          <img
                            src={anim.midgroundSvgDataUrl}
                            alt={`${scene.title} animated subject`}
                            className="absolute inset-0 w-full h-full object-cover"
                          />
                        </>
                      ) : (
                        <div
                          className="w-full h-full flex flex-col items-center justify-center p-3 text-center"
                          style={{
                            background: `linear-gradient(135deg, ${anim.palette.bgTop}, ${anim.palette.bgBottom})`,
                          }}
                        >
                          <span className="text-[11px] font-semibold text-white/90 capitalize">
                            3D World: {(anim.three3dSpec?.archetype || 'cinematic-studio').replace(/-/g, ' ')}
                          </span>
                          <span className="text-[10px] text-white/70 mt-0.5 capitalize">
                            {(anim.three3dSpec?.lightingMood || 'golden-hour').replace(/-/g, ' ')} ·{' '}
                            {anim.three3dSpec?.cameraRig || 'dolly-in'}
                          </span>
                        </div>
                      )
                    ) : showCinemaPreview && cinemaMedia ? (
                      <div
                        className="w-full h-full flex flex-col items-center justify-center p-3 text-center gap-1"
                        style={{
                          background: `linear-gradient(155deg, ${cinemaMedia.spec.lighting.skyTopHex}, ${cinemaMedia.spec.lighting.skyHorizonHex} 58%, ${cinemaMedia.spec.lighting.fogHex})`,
                        }}
                      >
                        <Sparkles className="w-4 h-4 text-amber-300" />
                        <span className="text-[11px] font-semibold text-white capitalize">
                          {cinemaMedia.spec.environment.replace(/-/g, ' ')}
                        </span>
                        <span className="text-[10px] text-amber-100/85 capitalize">
                          {cinemaMedia.spec.heroVehicleOrSubject.replace(/-/g, ' ')} · {cinemaMedia.spec.timeOfDay.replace(/-/g, ' ')}
                        </span>
                        <span className="text-[9px] font-mono text-white/75">
                          {cinemaMedia.spec.instancing.trees}T · {cinemaMedia.spec.instancing.bushes.toLocaleString()}B · {cinemaMedia.spec.instancing.grassTufts.toLocaleString()}G
                        </span>
                      </div>
                    ) : thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={scene.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                        {videoStyle === 'cinema-webgl'
                          ? '9-Pass WebGL Cinema Scene'
                          : videoStyle === 'character'
                            ? 'Character Cast Shot'
                            : videoStyle === 'animated'
                              ? '3D AI Animated Scene'
                              : 'HD Cinema Shot'}
                      </div>
                    )}
                    <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 text-[10px] font-mono bg-black/75 text-white rounded">
                      {showCinemaPreview
                        ? '9-PASS WEBGL'
                        : showHumanPreview && humanMedia
                          ? humanMedia.renderMode === 'ltx-i2v-video' || humanMedia.renderMode === 'ltx-t2v-video'
                            ? humanMedia.identityLocked
                              ? 'FACE LOCKED · LTX I2V'
                              : 'LTX AI VIDEO'
                            : humanMedia.renderMode === 'wan22-i2v-video'
                              ? humanMedia.identityLocked
                                ? 'FACE LOCKED · WAN 2.2'
                                : 'WAN 2.2 VIDEO'
                              : humanMedia.identityLocked
                                ? 'FACE LOCKED · 2-SHOT'
                                : 'FLUX 2-SHOT'
                          : showCharPreview && charMedia
                            ? charMedia.renderMode === 'threejs-3d-character'
                              ? `3D CHARACTER · ${(charMedia.storyAction || 'acting').replace(/-/g, ' ').toUpperCase()}`
                              : charMedia.renderMode === 'wan-flf-video'
                                ? 'WAN FLF VIDEO'
                                : charMedia.renderMode === 'wan22-i2v-video' || charMedia.renderMode === 'kontext-wan-video' || charMedia.renderMode === 'pulid-wan-video'
                                  ? 'WAN 2.2 VIDEO'
                                  : charMedia.renderMode === 'wan21-i2v-video'
                                    ? 'WAN 2.1 VIDEO'
                                    : charMedia.renderMode === 'ltx-i2v-video'
                                      ? 'LTX AI VIDEO'
                                      : `CAST · #${charMedia.seed}`
                            : showAnimPreview
                              ? anim?.renderMode === 'wan-video'
                                ? 'WAN 3D AI VIDEO'
                                : anim?.renderMode === 'cgi-3d-depth'
                                  ? '3D CGI DEPTH'
                                  : 'THREE.JS 3D PBR'
                              : bRoll?.mediaKind === 'video'
                                ? 'HD VIDEO'
                                : 'HD PHOTO'}
                    </span>
                  </div>

                  {!showAnimPreview && (bRoll?.secondaryImageUrl || bRoll?.tertiaryImageUrl) && (
                    <div className="grid grid-cols-2 gap-1.5">
                      {bRoll?.secondaryImageUrl && (
                        <div className="relative aspect-video rounded overflow-hidden border border-slate-200 bg-slate-900">
                          <img
                            src={bRoll.secondaryImageUrl}
                            alt="Cutaway Shot B"
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1 left-1 px-1 py-0.5 text-[9px] font-mono bg-black/70 text-white rounded">
                            SHOT B
                          </span>
                        </div>
                      )}
                      {bRoll?.tertiaryImageUrl && (
                        <div className="relative aspect-video rounded overflow-hidden border border-slate-200 bg-slate-900">
                          <img
                            src={bRoll.tertiaryImageUrl}
                            alt="Detail Shot C"
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1 left-1 px-1 py-0.5 text-[9px] font-mono bg-black/70 text-white rounded">
                            SHOT C
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {showHumanPreview && humanMedia?.videoStatusNote ? (
                    <p className="text-[11px] text-slate-600 leading-snug bg-blue-50/50 border border-blue-100 rounded-md px-2.5 py-1.5">
                      {humanMedia.actorNames?.length ? `${humanMedia.actorNames.join(' & ')}: ` : ''}
                      {humanMedia.videoStatusNote}
                    </p>
                  ) : showCharPreview && charMedia?.videoStatusNote ? (
                    <p className="text-[11px] text-slate-600 leading-snug bg-blue-50/50 border border-blue-100 rounded-md px-2.5 py-1.5">
                      {charMedia.characterName ? `${charMedia.characterName}: ` : ''}
                      {charMedia.videoStatusNote}
                    </p>
                  ) : showAnimPreview && anim?.artDirectionNote ? (
                    <p className="text-[11px] text-slate-600 leading-snug bg-blue-50/50 border border-blue-100 rounded-md px-2.5 py-1.5">
                      {anim.artDirectionNote} ({anim.motionStyle})
                    </p>
                  ) : (
                    bRoll?.relevanceNote && (
                      <p className="text-[11px] text-slate-600 leading-snug bg-slate-50 border border-slate-100 rounded-md px-2.5 py-1.5">
                        {bRoll.relevanceNote}
                      </p>
                    )
                  )}

                  {scene.audioDataUrl && (
                    <div className="pt-1">
                      <div className="inline-flex items-center gap-1 text-[11px] text-slate-500 mb-1">
                        <Volume2 className="w-3 h-3" />
                        <span>Scene Voiceover</span>
                      </div>
                      <audio controls src={scene.audioDataUrl} className="w-full h-8" />
                    </div>
                  )}
                  {scene.audioError && (
                    <p className="text-xs text-red-600">{scene.audioError}</p>
                  )}
                </div>

                {/* Right 9 cols: Script + Shot Queries + Cinema Controls */}
                <div className="lg:col-span-9 space-y-4">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Voiceover Narration</span>
                    <textarea
                      value={scene.narration}
                      onChange={(e) => onUpdateScene(scene.id, { narration: e.target.value })}
                      rows={3}
                      className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600 leading-relaxed"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Shot 1 Query (Establishing)
                      </span>
                      <input
                        type="text"
                        value={scene.visual.videoSearchQuery}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: { ...scene.visual, videoSearchQuery: e.target.value },
                          })
                        }
                        className="w-full px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Shot 2 Query (Cutaway)
                      </span>
                      <input
                        type="text"
                        value={scene.visual.secondaryShotQuery || ''}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: { ...scene.visual, secondaryShotQuery: e.target.value },
                          })
                        }
                        placeholder="e.g. close up wind turbine ocean"
                        className="w-full px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Shot 3 Query (Detail / Closing)
                      </span>
                      <input
                        type="text"
                        value={scene.visual.tertiaryShotQuery || ''}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: { ...scene.visual, tertiaryShotQuery: e.target.value },
                          })
                        }
                        placeholder="e.g. solar farm golden sunset"
                        className="w-full px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Camera Motion</span>
                      <select
                        value={scene.visual.cameraMotion}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: {
                              ...scene.visual,
                              cameraMotion: e.target.value as CameraMotionType,
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                      >
                        {CAMERA_MOTIONS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Overlay Style</span>
                      <select
                        value={scene.visual.overlayStyle}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: {
                              ...scene.visual,
                              overlayStyle: e.target.value as CinemaOverlayStyle,
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                      >
                        {OVERLAY_STYLE_OPTIONS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Color Grade</span>
                      <select
                        value={scene.visual.colorGrade}
                        onChange={(e) =>
                          onUpdateScene(scene.id, {
                            visual: {
                              ...scene.visual,
                              colorGrade: e.target.value as CinemaColorGrade,
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                      >
                        {COLOR_GRADE_OPTIONS.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    </label>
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
