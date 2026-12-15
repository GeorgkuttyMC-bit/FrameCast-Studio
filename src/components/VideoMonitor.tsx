import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Film,
  Layers,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Subtitles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { renderStudioFrame } from '../engine/sceneRenderer';
import {
  AnimatedSceneAsset,
  BRollMediaAsset,
  CinemaColorGrade,
  CinemaOverlayStyle,
  getVideoDimensions,
  isAnimatedSceneReady,
  StoryboardScene,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
  VideoOutputStyle,
} from '../types/studio';

interface VideoMonitorProps {
  projectTitle: string;
  scenes: StoryboardScene[];
  activeSceneIndex: number;
  onSelectSceneIndex: (index: number) => void;
  defaultColorGrade: CinemaColorGrade;
  defaultOverlayStyle: CinemaOverlayStyle;
  aspectRatio: VideoAspectRatio;
  language: VideoLanguage;
  videoStyle: VideoOutputStyle;
  onVideoStyleChange: (style: VideoOutputStyle) => void;
  isGeneratingAnimation: boolean;
  onGenerateAnimatedVideo: () => void;
  showSubtitles: boolean;
  onToggleSubtitles: () => void;
}

export function VideoMonitor({
  projectTitle,
  scenes,
  activeSceneIndex,
  onSelectSceneIndex,
  defaultColorGrade,
  defaultOverlayStyle,
  aspectRatio,
  language,
  videoStyle,
  onVideoStyleChange,
  isGeneratingAnimation,
  onGenerateAnimatedVideo,
  showSubtitles,
  onToggleSubtitles,
}: VideoMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Per-scene cached realistic media elements
  const bRollVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const bRollImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const secondaryImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const tertiaryImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  // Per-scene cached animated 3D video (Wan 2.2/2.1), 3D CGI keyframes (FLUX), and optional legacy layers
  const animWanVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const animCgiImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const animBgRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const animMidRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const animFgRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [sceneElapsedSec, setSceneElapsedSec] = useState(0);
  const [sampleBRoll, setSampleBRoll] = useState<BRollMediaAsset | null>(null);
  const [sampleAnimated, setSampleAnimated] = useState<AnimatedSceneAsset | null>(null);
  const [sampleAnimLoading, setSampleAnimLoading] = useState(false);

  const isPlayingRef = useRef(false);
  const activeIdxRef = useRef(activeSceneIndex);
  const elapsedRef = useRef(0);
  const lastFrameTsRef = useRef<number>(0);

  isPlayingRef.current = isPlaying;
  activeIdxRef.current = activeSceneIndex;

  // Automatically scout real HD footage on initial studio load so the monitor opens with genuine moving cinema footage
  useEffect(() => {
    if (scenes.length > 0 || sampleBRoll) return;
    let cancelled = false;
    fetch('/api/agents/generate-broll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exactVisualSubject: 'photovoltaic solar power farm and offshore wind turbines',
        videoSearchQuery: 'solar power farm aerial panels',
        secondaryShotQuery: 'offshore wind turbines ocean',
        tertiaryShotQuery: 'solar panels sunset energy',
        fallbackVideoQuery: 'solar panels wind turbine',
        shotPrompt: 'Wide sunny shot of modern solar farm arrays cutting to offshore wind turbines over the ocean.',
        narration:
          'Across sunlit plains and coastal horizons, modern renewable technology is transforming how cities power everyday life.',
        sceneTitle: 'Clean Energy Transformation',
        sceneIndex: 0,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.bRollMedia) {
          setSampleBRoll(data.bRollMedia as BRollMediaAsset);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scenes.length, sampleBRoll]);

  // Auto-generate a free-tier animated preview scene when user switches to AI Animated mode before generating a full storyboard
  useEffect(() => {
    if (scenes.length > 0 || videoStyle !== 'animated' || sampleAnimated || sampleAnimLoading) {
      return;
    }
    let cancelled = false;
    setSampleAnimLoading(true);
    fetch('/api/agents/generate-animated-scene', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sceneTitle: 'Clean Energy Transformation',
        exactVisualSubject: 'sunlit photovoltaic solar farm and coastal offshore wind turbines at golden hour',
        shotPrompt: 'Photorealistic 3D animated Unreal Engine 5 cinema shot of sunlit solar arrays and graceful spinning coastal wind turbines at golden hour with volumetric light rays',
        narration:
          'Across sunlit plains and coastal horizons, modern renewable technology is transforming how cities power everyday life.',
        accentHex: '#38bdf8',
        colorGrade: defaultColorGrade,
        aspectRatio,
        sceneIndex: 0,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.animatedMedia) {
          setSampleAnimated(data.animatedMedia as AnimatedSceneAsset);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSampleAnimLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scenes.length, videoStyle, sampleAnimated, sampleAnimLoading, defaultColorGrade, aspectRatio]);

  const fallbackSampleScene: StoryboardScene = useMemo(
    () => ({
      id: 'sample-preview',
      sceneNumber: 1,
      title: 'The Global Clean Energy Transition',
      narration:
        'Across sunlit plains and coastal horizons, modern renewable technology is transforming how cities power everyday life.',
      emotion: 'warm',
      estimatedDurationSec: 12,
      visual: {
        overlayStyle: defaultOverlayStyle,
        colorGrade: defaultColorGrade,
        kicker: videoStyle === 'animated' ? '3D AI ANIMATED PREVIEW' : 'CINEMA PREVIEW',
        headline: 'The Global Clean Energy Transition',
        subheadline:
          videoStyle === 'animated'
            ? 'Realistic 3D AI animated video via free Wan 2.2 / FLUX 3D CGI & Three.js PBR'
            : 'Realistic HD footage with multi-shot cuts and synchronized voiceover',
        accentHex: '#38bdf8',
        metrics: [{ label: 'Clean Power Growth', value: '2.4×' }],
        captionHighlight:
          videoStyle === 'animated' ? 'Realistic 3D AI animated video' : 'Realistic AI-directed cinema',
        videoSearchQuery: 'solar farm aerial landscape',
        secondaryShotQuery: 'wind turbines ocean sunset',
        fallbackVideoQuery: 'renewable energy landscape',
        shotPrompt: 'Wide aerial shot of sunlit solar panels and coastal wind turbines',
        cameraMotion: 'dolly-in',
        bRollTheme: 'energy-nature',
        bRollMedia: sampleBRoll || {
          mediaKind: 'procedural',
          title: 'Clean Energy Preview',
          sourceLabel: 'Scouting HD Footage',
          searchQueryUsed: 'solar farm aerial landscape',
          loading: true,
        },
        animatedMedia: sampleAnimated || undefined,
      },
    }),
    [defaultColorGrade, defaultOverlayStyle, sampleBRoll, sampleAnimated, videoStyle]
  );

  const effectiveScenes = scenes.length > 0 ? scenes : [fallbackSampleScene];
  const currentScene = effectiveScenes[Math.min(activeSceneIndex, effectiveScenes.length - 1)];
  const currentDuration = Math.max(
    3,
    currentScene.actualAudioDurationSec || currentScene.estimatedDurationSec || 8
  );
  const { width: canvasWidth, height: canvasHeight } = getVideoDimensions(aspectRatio);

  // Preload primary video, primary image, and secondary montage shot for all effective scenes
  useEffect(() => {
    const validIds = new Set(effectiveScenes.map((s) => s.id));

    for (const [id, vid] of bRollVideosRef.current.entries()) {
      if (!validIds.has(id)) {
        vid.pause();
        vid.src = '';
        bRollVideosRef.current.delete(id);
      }
    }
    for (const id of bRollImagesRef.current.keys()) {
      if (!validIds.has(id)) bRollImagesRef.current.delete(id);
    }
    for (const id of secondaryImagesRef.current.keys()) {
      if (!validIds.has(id)) secondaryImagesRef.current.delete(id);
    }
    for (const id of tertiaryImagesRef.current.keys()) {
      if (!validIds.has(id)) tertiaryImagesRef.current.delete(id);
    }
    for (const [id, vid] of animWanVideosRef.current.entries()) {
      if (!validIds.has(id)) {
        vid.pause();
        vid.src = '';
        animWanVideosRef.current.delete(id);
      }
    }
    for (const id of animCgiImagesRef.current.keys()) {
      if (!validIds.has(id)) animCgiImagesRef.current.delete(id);
    }
    for (const id of animBgRef.current.keys()) {
      if (!validIds.has(id)) animBgRef.current.delete(id);
    }
    for (const id of animMidRef.current.keys()) {
      if (!validIds.has(id)) animMidRef.current.delete(id);
    }
    for (const id of animFgRef.current.keys()) {
      if (!validIds.has(id)) animFgRef.current.delete(id);
    }

    for (const sc of effectiveScenes) {
      // Preload 3D Animated media (Wan 2.2/2.1 MP4 video, FLUX 3D CGI keyframe, and legacy layers)
      const anim = sc.visual.animatedMedia;
      if (anim) {
        if (anim.wanVideoUrl) {
          const exVid = animWanVideosRef.current.get(sc.id);
          if (!exVid || exVid.dataset.src !== anim.wanVideoUrl) {
            if (exVid) {
              exVid.pause();
              exVid.src = '';
            }
            const video = document.createElement('video');
            video.dataset.src = anim.wanVideoUrl;
            video.crossOrigin = 'anonymous';
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            video.preload = 'auto';
            video.src = anim.wanVideoUrl;
            video.load();
            video.play().catch(() => {});
            animWanVideosRef.current.set(sc.id, video);
          }
        } else {
          const exVid = animWanVideosRef.current.get(sc.id);
          if (exVid) {
            exVid.pause();
            exVid.src = '';
            animWanVideosRef.current.delete(sc.id);
          }
        }
        if (anim.cgiKeyframeUrl) {
          const exCgi = animCgiImagesRef.current.get(sc.id);
          if (!exCgi || exCgi.dataset.src !== anim.cgiKeyframeUrl) {
            const img = new Image();
            img.dataset.src = anim.cgiKeyframeUrl;
            img.crossOrigin = 'anonymous';
            img.src = anim.cgiKeyframeUrl;
            animCgiImagesRef.current.set(sc.id, img);
          }
        } else {
          animCgiImagesRef.current.delete(sc.id);
        }
        if (anim.backgroundSvgDataUrl) {
          const ex = animBgRef.current.get(sc.id);
          if (!ex || ex.dataset.src !== anim.backgroundSvgDataUrl) {
            const img = new Image();
            img.dataset.src = anim.backgroundSvgDataUrl;
            img.src = anim.backgroundSvgDataUrl;
            animBgRef.current.set(sc.id, img);
          }
        }
        if (anim.midgroundSvgDataUrl) {
          const ex = animMidRef.current.get(sc.id);
          if (!ex || ex.dataset.src !== anim.midgroundSvgDataUrl) {
            const img = new Image();
            img.dataset.src = anim.midgroundSvgDataUrl;
            img.src = anim.midgroundSvgDataUrl;
            animMidRef.current.set(sc.id, img);
          }
        }
        if (anim.foregroundSvgDataUrl) {
          const ex = animFgRef.current.get(sc.id);
          if (!ex || ex.dataset.src !== anim.foregroundSvgDataUrl) {
            const img = new Image();
            img.dataset.src = anim.foregroundSvgDataUrl;
            img.src = anim.foregroundSvgDataUrl;
            animFgRef.current.set(sc.id, img);
          }
        }
      }

      const bRoll = sc.visual.bRollMedia;
      if (!bRoll) continue;

      if (bRoll.videoUrl) {
        const existing = bRollVideosRef.current.get(sc.id);
        if (!existing || existing.dataset.src !== bRoll.videoUrl) {
          if (existing) {
            existing.pause();
            existing.src = '';
          }
          const video = document.createElement('video');
          video.dataset.src = bRoll.videoUrl;
          video.crossOrigin = 'anonymous';
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.preload = 'auto';
          video.src = bRoll.videoUrl;
          video.load();
          video.play().catch(() => {});
          bRollVideosRef.current.set(sc.id, video);
        }
      } else {
        const existing = bRollVideosRef.current.get(sc.id);
        if (existing) {
          existing.pause();
          existing.src = '';
          bRollVideosRef.current.delete(sc.id);
        }
      }

      const primaryImgUrl = bRoll.imageUrl || bRoll.posterUrl;
      if (primaryImgUrl) {
        const existingImg = bRollImagesRef.current.get(sc.id);
        if (!existingImg || existingImg.dataset.src !== primaryImgUrl) {
          const img = new Image();
          img.dataset.src = primaryImgUrl;
          img.crossOrigin = 'anonymous';
          img.src = primaryImgUrl;
          bRollImagesRef.current.set(sc.id, img);
        }
      }

      if (bRoll.secondaryImageUrl) {
        const existingSec = secondaryImagesRef.current.get(sc.id);
        if (!existingSec || existingSec.dataset.src !== bRoll.secondaryImageUrl) {
          const img2 = new Image();
          img2.dataset.src = bRoll.secondaryImageUrl;
          img2.crossOrigin = 'anonymous';
          img2.src = bRoll.secondaryImageUrl;
          secondaryImagesRef.current.set(sc.id, img2);
        }
      }

      if (bRoll.tertiaryImageUrl) {
        const existingTert = tertiaryImagesRef.current.get(sc.id);
        if (!existingTert || existingTert.dataset.src !== bRoll.tertiaryImageUrl) {
          const img3 = new Image();
          img3.dataset.src = bRoll.tertiaryImageUrl;
          img3.crossOrigin = 'anonymous';
          img3.src = bRoll.tertiaryImageUrl;
          tertiaryImagesRef.current.set(sc.id, img3);
        }
      }
    }
  }, [effectiveScenes]);

  // Cleanup all videos on unmount
  useEffect(() => {
    return () => {
      for (const vid of bRollVideosRef.current.values()) {
        vid.pause();
        vid.src = '';
      }
      bRollVideosRef.current.clear();
      for (const vid of animWanVideosRef.current.values()) {
        vid.pause();
        vid.src = '';
      }
      animWanVideosRef.current.clear();
    };
  }, []);

  // Keep active scene's HD cinema or Wan 3D video clip playing smoothly
  useEffect(() => {
    for (const [id, vid] of bRollVideosRef.current.entries()) {
      if (id === currentScene.id) {
        if (vid.paused) vid.play().catch(() => {});
      } else {
        if (!vid.paused) vid.pause();
      }
    }
    for (const [id, vid] of animWanVideosRef.current.entries()) {
      if (id === currentScene.id) {
        if (vid.paused) vid.play().catch(() => {});
      } else {
        if (!vid.paused) vid.pause();
      }
    }
  }, [currentScene.id, isPlaying]);

  // Reset elapsed counter when user switches scenes manually
  useEffect(() => {
    elapsedRef.current = 0;
    setSceneElapsedSec(0);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [activeSceneIndex, scenes.length]);

  // Sync HTMLAudioElement narration playback with active scene
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = isMuted;

    if (!isPlaying) {
      audio.pause();
      return;
    }

    if (currentScene.audioDataUrl) {
      if (audio.dataset.sceneId !== currentScene.id || audio.src !== currentScene.audioDataUrl) {
        audio.src = currentScene.audioDataUrl;
        audio.dataset.sceneId = currentScene.id;
        audio.currentTime = elapsedRef.current;
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [isPlaying, isMuted, currentScene.id, currentScene.audioDataUrl]);

  // 60fps Cinema Canvas Loop
  useEffect(() => {
    let rafId = 0;
    lastFrameTsRef.current = performance.now();

    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - lastFrameTsRef.current) / 1000);
      lastFrameTsRef.current = now;

      const idx = Math.min(activeIdxRef.current, effectiveScenes.length - 1);
      const scene = effectiveScenes[idx];
      const dur = Math.max(3, scene.actualAudioDurationSec || scene.estimatedDurationSec || 8);

      if (isPlayingRef.current) {
        const audio = audioRef.current;
        if (audio && scene.audioDataUrl && !audio.paused && audio.readyState >= 2) {
          elapsedRef.current = audio.currentTime;
        } else {
          elapsedRef.current += dt;
        }

        if (elapsedRef.current >= dur) {
          if (idx + 1 < effectiveScenes.length) {
            elapsedRef.current = 0;
            onSelectSceneIndex(idx + 1);
          } else {
            elapsedRef.current = 0;
            setIsPlaying(false);
          }
        }
        setSceneElapsedSec(elapsedRef.current);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Gentle live Ken Burns motion even while paused on idle preview so footage feels alive
          const idleMotionTime = isPlayingRef.current
            ? elapsedRef.current
            : (now / 1000) % dur;

          renderStudioFrame({
            ctx,
            width: canvasWidth,
            height: canvasHeight,
            scene,
            totalScenes: effectiveScenes.length,
            projectTitle,
            sceneElapsedSec: idleMotionTime,
            sceneDurationSec: dur,
            showSubtitles,
            videoStyle,
            bRollVideo: bRollVideosRef.current.get(scene.id) || null,
            bRollImage: bRollImagesRef.current.get(scene.id) || null,
            secondaryImage: secondaryImagesRef.current.get(scene.id) || null,
            tertiaryImage: tertiaryImagesRef.current.get(scene.id) || null,
            animWanVideo: animWanVideosRef.current.get(scene.id) || null,
            animCgiImage: animCgiImagesRef.current.get(scene.id) || null,
            animBgImage: animBgRef.current.get(scene.id) || null,
            animMidImage: animMidRef.current.get(scene.id) || null,
            animFgImage: animFgRef.current.get(scene.id) || null,
          });
        }
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [
    effectiveScenes,
    projectTitle,
    showSubtitles,
    videoStyle,
    canvasWidth,
    canvasHeight,
    onSelectSceneIndex,
  ]);

  const handlePlayPause = () => {
    if (!isPlaying && elapsedRef.current >= currentDuration - 0.1) {
      elapsedRef.current = 0;
      setSceneElapsedSec(0);
    }
    setIsPlaying((p) => !p);
  };

  const handleRestart = () => {
    elapsedRef.current = 0;
    setSceneElapsedSec(0);
    if (audioRef.current) {
      audioRef.current.currentTime = 0;
    }
    onSelectSceneIndex(0);
    setIsPlaying(true);
  };

  const bRollSource = currentScene.visual.bRollMedia?.sourceLabel || 'HD Cinema Engine';
  const animAsset = currentScene.visual.animatedMedia;
  const hasAnimatedScenes =
    scenes.length > 0 && scenes.some((s) => isAnimatedSceneReady(s.visual.animatedMedia));
  const langLabel = VIDEO_LANGUAGE_OPTIONS.find((l) => l.id === language)?.label || 'English';
  const progressPct = Math.min(100, (sceneElapsedSec / currentDuration) * 100);

  const handleSelectAnimatedTab = () => {
    onVideoStyleChange('animated');
    if (scenes.length > 0 && !hasAnimatedScenes && !isGeneratingAnimation) {
      onGenerateAnimatedVideo();
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
      <audio ref={audioRef} className="hidden" />

      {/* Cinema Canvas Viewport */}
      <div className="relative bg-[#070B12] flex items-center justify-center overflow-hidden">
        <canvas
          ref={canvasRef}
          width={canvasWidth}
          height={canvasHeight}
          className="block max-w-full max-h-[540px] w-auto h-auto mx-auto"
          style={{
            aspectRatio: `${canvasWidth} / ${canvasHeight}`,
          }}
        />
        {(isGeneratingAnimation || (videoStyle === 'animated' && sampleAnimLoading)) && (
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 text-white px-4 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
            <span className="text-xs font-medium">
              Generating realistic 3D animated scene (Wan 2.2 / FLUX 3D CGI / Three.js PBR)…
            </span>
          </div>
        )}
      </div>

      {/* Scrub Progress Bar */}
      <div className="h-1 bg-slate-200 w-full">
        <div
          className="h-full bg-blue-600 transition-[width] duration-150"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Playback Controls */}
      <div className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePlayPause}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-4 h-4 fill-current" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  <span>
                    {scenes.length > 0
                      ? 'Play Video'
                      : videoStyle === 'animated'
                        ? 'Preview Animation'
                        : 'Preview Cinema'}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleRestart}
              title="Restart from Scene 1"
              className="p-2 text-slate-600 hover:text-slate-900 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <span className="font-mono text-xs text-slate-600 tabular-nums ml-1">
              {sceneElapsedSec.toFixed(1)}s / {currentDuration.toFixed(1)}s
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Live Realistic vs AI Animated Preview Switcher */}
            <div className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg">
              <button
                type="button"
                onClick={() => onVideoStyleChange('realistic')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  videoStyle === 'realistic'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Film className="w-3 h-3" />
                <span>Realistic</span>
              </button>
              <button
                type="button"
                onClick={handleSelectAnimatedTab}
                disabled={isGeneratingAnimation}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors disabled:opacity-60 ${
                  videoStyle === 'animated'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>3D AI Video</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleSubtitles}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors ${
                showSubtitles
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
              }`}
            >
              <Subtitles className="w-3.5 h-3.5" />
              <span>Captions</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              title={isMuted ? 'Unmute voiceover' : 'Mute voiceover'}
              className="p-2 text-slate-600 hover:text-slate-900 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
            >
              {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Active Footage / Animation Info */}
        <div className="space-y-1 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div className="inline-flex items-center gap-1.5 min-w-0">
              {videoStyle === 'animated' ? (
                <Layers className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              ) : (
                <Film className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
              <span className="truncate">
                {videoStyle === 'animated'
                  ? animAsset
                    ? `${animAsset.engineLabel || 'Realistic 3D AI Video'} · ${animAsset.three3dSpec?.archetype || animAsset.motionStyle}`
                    : '3D AI Video Engine (Wan 2.2 / FLUX / Three.js) · Click 3D AI Video'
                  : `${bRollSource}${
                      currentScene.visual.bRollMedia?.tertiaryImageUrl
                        ? ' · 3-Shot Sequence'
                        : currentScene.visual.bRollMedia?.secondaryImageUrl
                          ? ' · 2-Shot Cut'
                          : ''
                    }`}
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500 shrink-0">
              {aspectRatio} ({canvasWidth}×{canvasHeight}) · {langLabel} ·{' '}
              {videoStyle === 'animated'
                ? animAsset?.three3dSpec?.cameraRig || animAsset?.motionStyle || 'dolly-in'
                : currentScene.visual.cameraMotion}
            </span>
          </div>
          {videoStyle === 'animated' && animAsset?.artDirectionNote && (
            <p className="text-[11px] text-slate-500 truncate">
              3D direction: {animAsset.artDirectionNote}
            </p>
          )}
          {videoStyle === 'realistic' && currentScene.visual.bRollMedia?.relevanceNote && (
            <p className="text-[11px] text-slate-500 truncate">
              Visual match: {currentScene.visual.bRollMedia.relevanceNote}
            </p>
          )}
        </div>

        {/* Scene Timeline Selector */}
        {scenes.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            {scenes.map((sc, idx) => {
              const active = idx === activeSceneIndex;
              const dur = (sc.actualAudioDurationSec || sc.estimatedDurationSec || 6).toFixed(1);
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => {
                    onSelectSceneIndex(idx);
                    elapsedRef.current = 0;
                    setSceneElapsedSec(0);
                  }}
                  className={`text-left px-3 py-2 rounded-lg border transition-colors ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                      : 'border-slate-200 bg-slate-50/50 text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                    <span>Scene 0{sc.sceneNumber}</span>
                    <span>{dur}s</span>
                  </div>
                  <div className="text-xs font-medium truncate mt-0.5">{sc.title}</div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
