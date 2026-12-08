import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Pause, Play, RotateCcw, Subtitles, Volume2, VolumeX } from 'lucide-react';
import { HUMAN_BODY_PRESETS } from '../data/presets';
import {
  FaceLandmarks,
  getVideoDimensions,
  HumanBodyId,
  PresenterFraming,
  StoryboardScene,
  VIDEO_LANGUAGE_OPTIONS,
  VideoAspectRatio,
  VideoLanguage,
} from '../types/studio';
import { renderCompositeFrame } from '../engine/sceneRenderer';
import {
  loadImageElement,
  loadVideoElement,
  sampleSpeechVisemes,
  VisemeVector,
} from '../engine/videoComposer';

interface VideoMonitorProps {
  projectTitle: string;
  presenterName: string;
  presenterImageSrc: string;
  humanBodyId: HumanBodyId;
  landmarks: FaceLandmarks;
  scenes: StoryboardScene[];
  activeSceneIndex: number;
  onSelectSceneIndex: (index: number) => void;
  defaultFraming: PresenterFraming;
  aspectRatio: VideoAspectRatio;
  language: VideoLanguage;
  showSubtitles: boolean;
  onToggleSubtitles: () => void;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

export function VideoMonitor({
  projectTitle,
  presenterName,
  presenterImageSrc,
  humanBodyId,
  landmarks,
  scenes,
  activeSceneIndex,
  onSelectSceneIndex,
  defaultFraming,
  aspectRatio,
  language,
  showSubtitles,
  onToggleSubtitles,
}: VideoMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const presenterImgRef = useRef<HTMLImageElement | null>(null);
  const bodyImgRef = useRef<HTMLImageElement | null>(null);
  const bRollVideoRef = useRef<HTMLVideoElement | null>(null);
  const bRollImageRef = useRef<HTMLImageElement | null>(null);

  const { width: canvasW, height: canvasH } = useMemo(
    () => getVideoDimensions(aspectRatio),
    [aspectRatio]
  );
  const activeLanguageLabel =
    VIDEO_LANGUAGE_OPTIONS.find((opt) => opt.id === language)?.label || 'English';

  const [isPlaying, setIsPlaying] = useState(false);
  const [isTestingLipSync, setIsTestingLipSync] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [showLandmarkMesh, setShowLandmarkMesh] = useState(false);
  const [sceneElapsedSec, setSceneElapsedSec] = useState(0);

  // Audio playback refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const playStartWallRef = useRef<number>(0);
  const smoothVisemeRef = useRef<VisemeVector>({
    jawOpen: 0,
    mouthWide: 0,
    lipRound: 0,
    energy: 0,
    browRaise: 0,
  });
  const timeBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(128)));
  const freqBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(128)));

  // Fallback idle scene before pipeline generates scenes
  const fallbackScene: StoryboardScene = useMemo(
    () => ({
      id: 'preview-idle',
      sceneNumber: 1,
      title: 'VR Spatial Explainer Stage',
      narration:
        'Step inside your content with a photorealistic AI human presenter walking through a 360-degree VR visual space and explaining live holographic insights.',
      emotion: 'warm',
      framing: defaultFraming,
      estimatedDurationSec: 12,
      visual: {
        kind: 'ai-broll-video',
        kicker: 'VR SPATIAL STAGE',
        headline: projectTitle || 'Immersive VR Presenter Studio',
        subheadline: 'Walk-In Human Kinematics · 360° AI B-Roll · Spatial Callouts',
        accentHex: '#3B82F6',
        backgroundMood: 'midnight',
        bullets: [
          'Presenter walks deeper into the 3D VR scene and turns toward content',
          'Articulated walking stride, breathing, and voice-synced hand gestures',
        ],
        metrics: [
          { label: 'Realistic Human Gait & VR Depth', value: '60 FPS Spatial' },
        ],
        chartData: [],
        flowNodes: [
          {
            title: 'Walk Into Content',
            subtitle: 'Live 3D camera parallax & perspective VR floor tracking',
          },
          {
            title: 'Interactive Explaining',
            subtitle: 'Voice-synced facial lip-sync, eye gaze & spatial hand focus',
          },
        ],
        bRollMotion: 'pulse-flow',
        captionHighlight: 'Photorealistic presenter walking inside your VR content world',
        videoSearchQuery: 'modern technology network',
        fallbackVideoQuery: 'technology',
        shotPrompt: 'Cinematic wide tracking shot of glowing neural network architecture and volumetric light beams',
        cameraMotion: 'dolly-in',
        bRollTheme: 'tech-network',
      },
    }),
    [defaultFraming, projectTitle]
  );

  const effectiveScenes = scenes.length > 0 ? scenes : [fallbackScene];
  const safeIndex = Math.min(activeSceneIndex, effectiveScenes.length - 1);
  const currentScene = effectiveScenes[safeIndex];
  const currentDuration = Math.max(
    2,
    currentScene.actualAudioDurationSec || currentScene.estimatedDurationSec || 6
  );

  const totalDurationSec = useMemo(
    () =>
      effectiveScenes.reduce(
        (acc, s) => acc + Math.max(2, s.actualAudioDurationSec || s.estimatedDurationSec || 6),
        0
      ),
    [effectiveScenes]
  );

  const elapsedBeforeCurrent = useMemo(
    () =>
      effectiveScenes
        .slice(0, safeIndex)
        .reduce((acc, s) => acc + Math.max(2, s.actualAudioDurationSec || s.estimatedDurationSec || 6), 0),
    [effectiveScenes, safeIndex]
  );

  // Load presenter image whenever source changes
  useEffect(() => {
    let cancelled = false;
    loadImageElement(presenterImageSrc)
      .then((img) => {
        if (!cancelled) {
          presenterImgRef.current = img;
        }
      })
      .catch(() => {
        if (!cancelled) {
          presenterImgRef.current = null;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [presenterImageSrc]);

  // Load photorealistic AI full-body human character sprite whenever humanBodyId changes
  useEffect(() => {
    let cancelled = false;
    const preset = HUMAN_BODY_PRESETS.find((b) => b.id === humanBodyId) || HUMAN_BODY_PRESETS[0];
    loadImageElement(preset.imageUrl)
      .then((img) => {
        if (!cancelled) {
          bodyImgRef.current = img;
        }
      })
      .catch(() => {
        if (!cancelled) {
          bodyImgRef.current = null;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [humanBodyId]);

  // Load & auto-play active scene AI B-Roll video (or high-res motion photo)
  const bRollVideoUrl = currentScene.visual.bRollMedia?.videoUrl;
  const bRollImageUrl =
    currentScene.visual.bRollMedia?.imageUrl || currentScene.visual.bRollMedia?.posterUrl;

  useEffect(() => {
    let cancelled = false;
    let loadedVid: HTMLVideoElement | null = null;

    // Clear previous scene media cleanly before switching
    if (bRollVideoRef.current) {
      try {
        bRollVideoRef.current.pause();
        bRollVideoRef.current.removeAttribute('src');
        bRollVideoRef.current.load();
      } catch {
        // Ignore cleanup errors
      }
      bRollVideoRef.current = null;
    }
    bRollImageRef.current = null;

    if (bRollImageUrl) {
      loadImageElement(bRollImageUrl)
        .then((img) => {
          if (!cancelled) {
            bRollImageRef.current = img;
          }
        })
        .catch(() => {
          if (!cancelled) {
            bRollImageRef.current = null;
          }
        });
    }

    if (bRollVideoUrl) {
      loadVideoElement(bRollVideoUrl)
        .then((vid) => {
          if (cancelled) {
            vid.pause();
            vid.removeAttribute('src');
            vid.load();
            return;
          }
          loadedVid = vid;
          bRollVideoRef.current = vid;
          vid.currentTime = 0;
          vid.play().catch(() => {});
        })
        .catch(() => {
          if (!cancelled) {
            bRollVideoRef.current = null;
          }
        });
    }

    return () => {
      cancelled = true;
      if (loadedVid) {
        try {
          loadedVid.pause();
          loadedVid.removeAttribute('src');
          loadedVid.load();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [bRollVideoUrl, bRollImageUrl]);

  const stopAudioSource = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Ignore already stopped source
      }
      activeSourceRef.current = null;
    }
  }, []);

  // Update mute state immediately on active gain node
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = isMuted ? 0 : 1;
    }
  }, [isMuted]);

  // Play the current scene audio when isPlaying === true
  useEffect(() => {
    if (!isPlaying) {
      stopAudioSource();
      return;
    }

    let cancelled = false;
    let silentTimer: number | null = null;

    const advanceOrStop = () => {
      if (cancelled) return;
      if (safeIndex < effectiveScenes.length - 1) {
        setSceneElapsedSec(0);
        onSelectSceneIndex(safeIndex + 1);
      } else {
        setIsPlaying(false);
        setSceneElapsedSec(0);
      }
    };

    const startPlayback = async () => {
      stopAudioSource();
      playStartWallRef.current = performance.now();

      if (!currentScene.audioDataUrl) {
        // Fallback timed playback when audio hasn't been synthesized yet
        analyserRef.current = null;
        silentTimer = window.setTimeout(advanceOrStop, currentDuration * 1000);
        return;
      }

      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioContext();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }

        const resp = await fetch(currentScene.audioDataUrl);
        const arrBuf = await resp.arrayBuffer();
        if (cancelled) return;

        const audioBuffer = await ctx.decodeAudioData(arrBuf.slice(0));
        if (cancelled) return;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        timeBufRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        freqBufRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

        const gain = ctx.createGain();
        gain.gain.value = isMuted ? 0 : 1;

        const src = ctx.createBufferSource();
        src.buffer = audioBuffer;
        src.connect(analyser);
        analyser.connect(gain);
        gain.connect(ctx.destination);

        analyserRef.current = analyser;
        gainNodeRef.current = gain;
        activeSourceRef.current = src;
        playStartWallRef.current = performance.now();

        src.onended = () => {
          advanceOrStop();
        };
        src.start(0);
      } catch {
        analyserRef.current = null;
        silentTimer = window.setTimeout(advanceOrStop, currentDuration * 1000);
      }
    };

    startPlayback();

    return () => {
      cancelled = true;
      if (silentTimer !== null) {
        window.clearTimeout(silentTimer);
      }
      stopAudioSource();
    };
  }, [
    isPlaying,
    safeIndex,
    currentScene.audioDataUrl,
    currentDuration,
    effectiveScenes.length,
    isMuted,
    onSelectSceneIndex,
    stopAudioSource,
  ]);

  // Continuous 60fps broadcast canvas render loop (even while idle, presenter breathes and blinks!)
  useEffect(() => {
    let rafId = 0;
    const loop = (nowMs: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (ctx) {
        const wallSec = nowMs / 1000;
        let localElapsed = sceneElapsedSec;
        if (isPlaying) {
          localElapsed = Math.min(currentDuration, (nowMs - playStartWallRef.current) / 1000);
          setSceneElapsedSec(localElapsed);
        }

        const speakingFallback = isTestingLipSync || (isPlaying && !currentScene.audioDataUrl);
        smoothVisemeRef.current = sampleSpeechVisemes(
          isPlaying && currentScene.audioDataUrl ? analyserRef.current : null,
          timeBufRef.current,
          freqBufRef.current,
          smoothVisemeRef.current,
          speakingFallback,
          wallSec
        );

        const v = smoothVisemeRef.current;
        renderCompositeFrame(ctx, {
          scene: currentScene,
          totalScenes: effectiveScenes.length,
          projectTitle: projectTitle || 'FrameCast Studio',
          presenterName,
          presenterImage: presenterImgRef.current,
          bodyImage: bodyImgRef.current,
          bodyId: humanBodyId,
          landmarks,
          sceneElapsedSec: isPlaying ? localElapsed : wallSec % currentDuration,
          sceneDurationSec: currentDuration,
          speechAnim: {
            timeSec: wallSec,
            jawOpen: v.jawOpen,
            mouthWide: v.mouthWide,
            lipRound: v.lipRound,
            energy: v.energy,
            browRaise: v.browRaise,
            isSpeaking: isPlaying || isTestingLipSync,
            emotion: currentScene.emotion,
            showLandmarkOverlay: showLandmarkMesh,
          },
          showSubtitles,
          bRollVideo: bRollVideoRef.current,
          bRollImage: bRollImageRef.current,
        });
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [
    currentScene,
    currentDuration,
    effectiveScenes.length,
    humanBodyId,
    isPlaying,
    isTestingLipSync,
    landmarks,
    presenterName,
    projectTitle,
    sceneElapsedSec,
    showLandmarkMesh,
    showSubtitles,
  ]);

  // Clean up AudioContext on unmount
  useEffect(() => {
    return () => {
      stopAudioSource();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [stopAudioSource]);

  const handleTogglePlay = () => {
    setIsTestingLipSync(false);
    setIsPlaying((prev) => {
      if (!prev) {
        setSceneElapsedSec(0);
      }
      return !prev;
    });
  };

  const handleRestart = () => {
    setIsPlaying(false);
    setSceneElapsedSec(0);
    onSelectSceneIndex(0);
    window.setTimeout(() => setIsPlaying(true), 60);
  };

  const globalElapsed = elapsedBeforeCurrent + (isPlaying ? sceneElapsedSec : 0);

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Studio Monitor Viewport — adapts gracefully to 16:9, 9:16, 1:1, and 4:5 */}
      <div className="relative bg-[#0B0F17] w-full flex items-center justify-center overflow-hidden">
        <div
          className="w-full flex items-center justify-center"
          style={{
            aspectRatio: `${canvasW} / ${canvasH}`,
            maxHeight: aspectRatio === '16:9' ? undefined : '540px',
          }}
        >
          <canvas
            ref={canvasRef}
            width={canvasW}
            height={canvasH}
            className="max-w-full max-h-full w-auto h-full object-contain block"
          />
        </div>
      </div>

      {/* Transport & Timeline Controls */}
      <div className="p-4 border-t border-slate-200 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTogglePlay}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{isPlaying ? 'Pause' : scenes.length > 0 ? 'Play Video' : 'Preview Stage'}</span>
            </button>

            <button
              type="button"
              onClick={handleRestart}
              aria-label="Restart from scene 1"
              className="p-2 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                if (isPlaying) setIsPlaying(false);
                setIsTestingLipSync((p) => !p);
              }}
              className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                isTestingLipSync
                  ? 'bg-blue-50 border-blue-200 text-blue-700'
                  : 'border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              {isTestingLipSync ? 'Stop Lip-Sync Test' : 'Test Lip-Sync'}
            </button>
          </div>

          <div className="flex items-center gap-4">
            <span className="font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
              {formatTimecode(globalElapsed)} / {formatTimecode(totalDurationSec)}
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleSubtitles}
                title="Toggle subtitles"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  showSubtitles
                    ? 'bg-slate-100 border-slate-300 text-slate-900'
                    : 'border-slate-200 text-slate-500 hover:text-slate-900'
                }`}
              >
                <Subtitles className="w-3.5 h-3.5" />
                <span>Captions</span>
              </button>

              <button
                type="button"
                onClick={() => setShowLandmarkMesh((p) => !p)}
                title="Toggle Gemini Vision facial landmark overlay"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  showLandmarkMesh
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'border-slate-200 text-slate-500 hover:text-slate-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Face Mesh</span>
              </button>

              <button
                type="button"
                onClick={() => setIsMuted((m) => !m)}
                aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
                className="p-1.5 text-slate-500 hover:text-slate-900 border border-slate-200 rounded-md transition-colors"
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Multi-Scene Narration Timeline Track */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="truncate">
              Narration Timeline · Scene {currentScene.sceneNumber} of {effectiveScenes.length} ·{' '}
              {currentScene.title}
            </span>
            <span className="font-mono tabular-nums whitespace-nowrap">
              {aspectRatio} · {activeLanguageLabel} ·{' '}
              {currentScene.visual.bRollMedia?.sourceLabel || 'AI Motion Cinema'} ·{' '}
              {currentScene.audioDataUrl ? '24kHz WAV synced' : 'Preview mode'}
            </span>
          </div>

          <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${effectiveScenes.length}, minmax(0, 1fr))` }}>
            {effectiveScenes.map((scene, idx) => {
              const active = idx === safeIndex;
              const dur = scene.actualAudioDurationSec || scene.estimatedDurationSec || 6;
              return (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => {
                    setSceneElapsedSec(0);
                    onSelectSceneIndex(idx);
                  }}
                  className={`text-left px-3 py-2 rounded-lg border transition-colors ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono tabular-nums opacity-75">0{scene.sceneNumber}</span>
                    <span className="font-mono tabular-nums opacity-75">{dur.toFixed(1)}s</span>
                  </div>
                  <div className="text-xs font-medium truncate mt-0.5">{scene.title}</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
