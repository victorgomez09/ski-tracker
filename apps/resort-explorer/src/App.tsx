import React, { useEffect, useRef, useState } from 'react';
import {
  SceneManager,
  loadShaderPreset,
  DEFAULT_SHADER_PRESET,
  type HudSnapshot,
  type ShaderPreset,
} from './engine/SceneManager';
import { Bridge } from './engine/Bridge';
import type { GraphicsConfig, QualityPreset } from './engine/GraphicsSettings';
import type { ResortDataPayload } from './engine/ResortDataService';
import { ShaderDrawer } from './components/ShaderDrawer';
import {
  GraphicsModal,
  PauseModal,
  MultiplayerModal,
  LeafletOverlays,
} from './components/GameModals';
import { ResortMapSelectorModal } from './components/ResortMapSelectorModal';
import { useMultiplayerSession } from './hooks/useMultiplayerSession';

type WeatherButtonMode = 'live' | 'dry' | 'snow' | 'night' | 'sunset' | 'random';

/** Estado inicial del HUD antes de que SceneManager emita la primera lectura de telemetría. */
const INITIAL_HUD: HudSnapshot = {
  isReady: false,
  resortId: '',
  resortName: '',
  summitAltitude: 0,
  baseAltitude: 0,
  pistesCount: 0,
  liveWeatherText: '🌐 --',
  fps: 60,
  drawCalls: 0,
  mode: 'skier',
  cameraMode: 'third_person',
  riderMode: 'ski',
  speedKmh: 0,
  altitudeMeters: 0,
  slopePercent: 0,
  pisteName: '',
  pisteColor: '#e2e8f0',
  nearbyLiftName: null,
  ridingLiftName: null,
  jumpToast: null,
  crashed: null,
  sessionDistanceKm: 0,
  sessionDropMeters: 0,
  sessionMaxSpeedKmh: 0,
  sessionRuns: 0,
  sessionTrackerEnabled: true,
  mpStatusText: 'Sin conectar',
  mpStatusColor: '#94a3b8',
  controlsHint: 'WASD / Flechas carvear · Shift/J saltar · Espacio frenar · R base',
};

/** Lee el parámetro de estación en la URL (?resortId=, ?resort= o ?estacion=) para saltar el selector inicial. */
function getInitialResortParam(): string | null {
  const params = new URLSearchParams(window.location.search);
  return params.get('resortId') || params.get('resort') || params.get('estacion');
}

/**
 * Componente raíz del explorador 3D:
 * - Monta el <canvas> WebGL y gestiona el ciclo de vida de SceneManager.
 * - Renderiza el HUD (barra superior, telemetría inferior, minimapa y controles táctiles).
 * - Coordina los modales (Selector de estación, Pausa, Gráficos, Multijugador y Alpine Shader).
 */
export const App: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<SceneManager | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [weatherMode, setWeatherMode] = useState<WeatherButtonMode>('live');
  const [shaderOpen, setShaderOpen] = useState(false);
  const [shaderPreset, setShaderPreset] = useState<ShaderPreset>(() => loadShaderPreset());

  // Si no hay ?resortId / ?resort / ?estacion en la URL, abrir mapa al inicio sin botón cerrar
  const [hasChosenResort, setHasChosenResort] = useState<boolean>(() => Boolean(getInitialResortParam()));
  const [mapOpen, setMapOpen] = useState<boolean>(() => !getInitialResortParam());

  // Estado de modales replicando la lógica manualPauseOpen + graphicsModal del main.ts
  const [activeModal, setActiveModal] = useState<'none' | 'pause' | 'graphics' | 'mp'>('none');
  const [manualPauseOpen, setManualPauseOpen] = useState(false);
  const [graphicsConfig, setGraphicsConfig] = useState<GraphicsConfig | null>(null);

  const mp = useMultiplayerSession(sceneRef, activeModal === 'mp');
  const setMpAuthRef = useRef(mp.setAuth);
  setMpAuthRef.current = mp.setAuth;

  // 1. Inicialización de SceneManager, URL params y Bridge con React Native
  useEffect(() => {
    if (!canvasRef.current) return;
    let mounted = true;

    const manager = new SceneManager(
      canvasRef.current,
      (snap) => {
        if (mounted) setHud(snap);
      },
    );
    sceneRef.current = manager;
    setGraphicsConfig(manager.getGraphicsConfig());

    // Puente bidireccional (config y datos geoespaciales desde React Native)
    Bridge.init((config) => {
      if (!mounted) return;
      manager.applyResortConfig(config);
    });

    Bridge.on('SET_RESORT_DATA', (data: ResortDataPayload) => {
      if (!mounted) return;
      setHasChosenResort(true);
      setMapOpen(false);
      manager.applyResortData(data);
    });

    // Sesión multijugador desde URL params
    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = urlParams.get('token');
    const urlRoomId = urlParams.get('roomId');
    const urlApiBase = (urlParams.get('apiBaseUrl') || 'https://ski-explorer.viti-tech.es').replace(/\/$/, '');

    if (urlToken) {
      const auth = {
        apiBaseUrl: urlApiBase,
        token: urlToken,
        playerName: urlParams.get('playerName') || undefined,
      };
      setMpAuthRef.current(auth);

      // Solo conecta automáticamente si la URL ya trae una estación explícita
      const urlResortId = getInitialResortParam();
      if (urlRoomId && urlResortId) {
        manager.connectMultiplayer({ ...auth, roomId: urlRoomId, resortId: urlResortId });
      }
    }

    // Sesión multijugador desde la app móvil
    Bridge.on('SET_MULTIPLAYER_AUTH', (payload: any) => {
      if (!mounted || !payload?.token) return;
      const auth = {
        apiBaseUrl: (payload.apiBaseUrl || 'https://ski-explorer.viti-tech.es').replace(/\/$/, ''),
        token: payload.token,
        playerName: payload.playerName,
      };
      setMpAuthRef.current(auth);

      if (payload.roomId) {
        manager.connectMultiplayer({
          ...auth,
          roomId: payload.roomId,
          resortId: manager.getActiveResortInfo().id,
        });
      }
    });

    return () => {
      mounted = false;
      (manager as { dispose?: () => void }).dispose?.();
      sceneRef.current = null;
    };
  }, []);

  // 2. Sincronizar estado de pausa en el motor 3D
  useEffect(() => {
    const shouldPause = manualPauseOpen || activeModal === 'graphics' || activeModal === 'pause';
    sceneRef.current?.setPaused(shouldPause);
  }, [manualPauseOpen, activeModal]);

  // 3. Atajos de teclado (KeyP, Escape, KeyR) respetando inputs y overlays activos
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const expandedOpen =
        document.getElementById('expanded-minimap-overlay')?.style.display === 'flex';
      if (mapOpen || expandedOpen) return;

      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (activeModal === 'graphics') {
          setActiveModal(manualPauseOpen ? 'pause' : 'none');
        } else if (activeModal === 'mp') {
          setActiveModal('none');
        } else {
          const nextPause = !manualPauseOpen;
          setManualPauseOpen(nextPause);
          setActiveModal(nextPause ? 'pause' : 'none');
        }
      } else if (e.code === 'KeyR' && !e.repeat && activeModal === 'none') {
        sceneRef.current?.respawnSkier('base');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, mapOpen, manualPauseOpen]);

  // Handlers de modales y controles
  const handleSelectResort = async (resortData: ResortDataPayload) => {
    setHasChosenResort(true);
    setMapOpen(false);
    setHud((prev) => ({
      ...prev,
      isReady: false,
      resortId: resortData.id ?? '',
      resortName: resortData.name ?? 'Cargando...',
    }));
    await sceneRef.current?.applyResortData(resortData);
  };

  const handleSetManualPause = (open: boolean) => {
    setManualPauseOpen(open);
    setActiveModal(open ? 'pause' : 'none');
  };

  const handleOpenGraphics = () => {
    setActiveModal('graphics');
  };

  const handleCloseGraphics = () => {
    setActiveModal(manualPauseOpen ? 'pause' : 'none');
  };

  const handleWeatherChange = (next: WeatherButtonMode) => {
    setWeatherMode(next);
    sceneRef.current?.setWeatherMode(next);
  };

  const handleShaderChange = (partial: Partial<ShaderPreset>) => {
    if (!sceneRef.current) return;
    const updated = sceneRef.current.applyShaderPreset(partial);
    setShaderPreset(updated);
  };

  const handleShaderReset = () => {
    if (!sceneRef.current) return;
    const updated = sceneRef.current.applyShaderPreset(DEFAULT_SHADER_PRESET);
    setShaderPreset(updated);
  };

  const handleGraphicsPreset = (preset: QualityPreset) => {
    if (!sceneRef.current) return;
    setGraphicsConfig(sceneRef.current.setGraphicsPreset(preset));
  };

  const handleGraphicsUpdate = (partial: Partial<GraphicsConfig>) => {
    if (!sceneRef.current) return;
    setGraphicsConfig(sceneRef.current.updateGraphicsOption(partial));
  };

  const camLabels: Record<HudSnapshot['cameraMode'], string> = {
    third_person: '🎥 3ª Persona (C)',
    first_person: '🥽 1ª Persona (C)',
    cinematic: '🎬 Cine (C)',
  };

  const weatherOptions: { id: WeatherButtonMode; label: string }[] = [
    { id: 'live', label: '🌐 Real' },
    { id: 'dry', label: '☀️ Sol' },
    { id: 'snow', label: '❄️ Nieve' },
    { id: 'sunset', label: '🌅 Ocaso' },
    { id: 'night', label: '🌙 Noche' },
    { id: 'random', label: '🎲 Auto' },
  ];

  const bindTouchKey = (key: 'left' | 'right' | 'tuck' | 'brake') => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      sceneRef.current?.setSkierInput(key, true);
    },
    onPointerUp: (e: React.PointerEvent) => {
      e.preventDefault();
      sceneRef.current?.setSkierInput(key, false);
    },
    onPointerLeave: () => sceneRef.current?.setSkierInput(key, false),
    onPointerCancel: () => sceneRef.current?.setSkierInput(key, false),
  });

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-950 text-slate-100 select-none">
      <canvas ref={canvasRef} id="webgl-canvas" className="block h-full w-full" />

      {hasChosenResort && !hud.isReady && !mapOpen && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/95 text-center px-6">
          <div className="h-12 w-12 animate-spin rounded-full border-4 border-sky-400/25 border-t-sky-400 mb-4" />
          <h1 className="text-xl font-extrabold tracking-tight text-white">
            Cargando Estación 3D...
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Generando relieve alpino, pistas pisadas y remontes
          </p>
        </div>
      )}

      {/* Top HUD */}
      <header
        className={`pointer-events-none fixed top-0 inset-x-0 z-30 flex-wrap items-start justify-between gap-3 p-3 sm:p-4 ${
          hasChosenResort ? 'flex' : 'hidden'
        }`}
      >
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMapOpen(true)}
            className="flex items-center gap-2 rounded-2xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3.5 py-2 text-left shadow-lg hover:bg-slate-900/85 transition"
          >
            <span className="text-lg">🏔️</span>
            <div>
              <div className="text-sm font-extrabold text-white leading-tight">
                {hud.resortName}
              </div>
              <div className="text-[11px] text-slate-300">
                {hud.baseAltitude}m – {hud.summitAltitude}m · {hud.pistesCount} pistas
              </div>
            </div>
          </button>

          <div className="hidden md:inline-flex items-center rounded-full border border-white/15 bg-slate-950/65 backdrop-blur-md px-3 py-1.5 text-xs font-medium text-sky-100 shadow">
            {hud.liveWeatherText}
          </div>
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
          <div className="flex items-center rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md p-1 shadow-lg">
            {weatherOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleWeatherChange(opt.id)}
                className={`rounded-lg px-2 py-1 text-xs font-semibold transition ${
                  weatherMode === opt.id
                    ? 'bg-sky-500 text-slate-950 shadow'
                    : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => sceneRef.current?.setMode(hud.mode === 'skier' ? 'orbit' : 'skier')}
            className="rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            {hud.mode === 'skier' ? '🚁 Aérea' : '⛷️ Esquiar'}
          </button>

          <button
            type="button"
            onClick={() => sceneRef.current?.cycleCameraMode()}
            className="hidden sm:inline-flex rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            {camLabels[hud.cameraMode]}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = hud.riderMode === 'ski' ? 'snowboard' : 'ski';
              handleGraphicsUpdate({ riderMode: next });
            }}
            className="rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            {hud.riderMode === 'snowboard' ? '🏂 Snowboard' : '⛷️ Esquí'}
          </button>

          <button
            type="button"
            onClick={() => setActiveModal('mp')}
            className="rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            <span
              className="inline-block h-2 w-2 rounded-full mr-1.5"
              style={{ backgroundColor: hud.mpStatusColor }}
            />
            Amigos
          </button>

          <button
            type="button"
            aria-expanded={shaderOpen}
            onClick={() => setShaderOpen((v) => !v)}
            className={`rounded-xl border px-3 py-2 text-xs font-semibold backdrop-blur-md transition ${
              shaderOpen
                ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                : 'border-white/15 bg-slate-950/70 hover:bg-slate-900/85'
            }`}
          >
            🎨 Shader
          </button>

          <button
            type="button"
            onClick={handleOpenGraphics}
            className="rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            ⚙️
          </button>

          <button
            type="button"
            onClick={() => handleSetManualPause(!manualPauseOpen)}
            className="rounded-xl border border-white/15 bg-slate-950/70 backdrop-blur-md px-3 py-2 text-xs font-semibold hover:bg-slate-900/85 transition"
          >
            {manualPauseOpen ? '▶️' : '⏸️'}
          </button>
        </div>
      </header>

      {/* Center Action / Toast Banners */}
      {hud.jumpToast && (
        <div className="pointer-events-none fixed top-24 left-1/2 -translate-x-1/2 z-30 rounded-full border border-sky-400/40 bg-slate-950/85 px-4 py-1.5 text-sm font-extrabold text-sky-300 shadow-xl backdrop-blur-md">
          {hud.jumpToast}
        </div>
      )}

      {hud.crashed && (
        <div className="fixed top-28 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 rounded-2xl border border-rose-400/40 bg-rose-950/85 px-4 py-2.5 text-sm font-bold text-rose-100 shadow-2xl backdrop-blur-md">
          <span>
            💥 {hud.crashed.reason} · {hud.crashed.remainingSec.toFixed(1)}s
          </span>
          <button
            type="button"
            onClick={() => sceneRef.current?.recoverSkierCrash()}
            className="rounded-xl bg-white/15 px-3 py-1 text-xs font-bold text-white hover:bg-white/25"
          >
            Levantar ahora
          </button>
        </div>
      )}

      {(hud.ridingLiftName || hud.nearbyLiftName) && (
        <div className="fixed bottom-32 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 rounded-2xl border border-sky-400/35 bg-slate-950/85 px-4 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-md">
          <span>
            {hud.ridingLiftName
              ? `Subiendo en ${hud.ridingLiftName}...`
              : `Remonte: ${hud.nearbyLiftName}`}
          </span>
          {hud.ridingLiftName ? (
            <button
              type="button"
              onClick={() => sceneRef.current?.skipLiftRide()}
              className="rounded-lg bg-sky-500 px-3 py-1 font-bold text-slate-950 hover:bg-sky-400"
            >
              Saltar arriba (E)
            </button>
          ) : (
            <button
              type="button"
              onClick={() => sceneRef.current?.boardNearbyLift()}
              className="rounded-lg bg-emerald-500 px-3 py-1 font-bold text-slate-950 hover:bg-emerald-400"
            >
              Subir (E)
            </button>
          )}
        </div>
      )}

      {/* Bottom HUD */}
      <footer
        className={`pointer-events-none fixed bottom-0 inset-x-0 z-30 items-end justify-between gap-4 p-3 sm:p-4 ${
          hasChosenResort ? 'flex' : 'hidden'
        }`}
      >
        <div
          id="minimap-widget"
          className="pointer-events-auto relative h-39 w-39 sm:h-44 sm:w-44 rounded-full border-2 border-white/25 bg-slate-950/80 backdrop-blur-md shadow-2xl overflow-hidden cursor-pointer"
        >
          <canvas id="minimap-canvas" width={180} height={180} className="block h-full w-full" />
          <div className="absolute top-2 right-2 flex flex-col gap-1">
            <button
              id="minimap-zoom-in"
              type="button"
              className="h-6 w-6 rounded-md bg-slate-900/90 border border-white/15 text-xs font-bold hover:bg-slate-800"
            >
              +
            </button>
            <button
              id="minimap-zoom-out"
              type="button"
              className="h-6 w-6 rounded-md bg-slate-900/90 border border-white/15 text-xs font-bold hover:bg-slate-800"
            >
              −
            </button>
          </div>
        </div>

        {hud.mode === 'skier' && (
          <div className="pointer-events-auto flex flex-col items-center gap-2">
            <div className="flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-white/15 bg-slate-950/75 backdrop-blur-md px-4 py-2.5 shadow-2xl">
              <div className="text-center pr-2 border-r border-white/10">
                <div className="text-xl sm:text-2xl font-black font-mono text-white leading-none">
                  {hud.speedKmh}
                </div>
                <div className="text-[10px] uppercase tracking-wider text-slate-400">km/h</div>
              </div>
              <div className="text-center pr-2 border-r border-white/10">
                <div className="text-base sm:text-lg font-bold font-mono text-sky-300 leading-none">
                  {hud.altitudeMeters.toLocaleString()} m
                </div>
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Altitud</div>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: hud.pisteColor }}
                />
                <span className="text-xs font-semibold text-slate-100">
                  {hud.pisteName} · {hud.slopePercent}%
                </span>
              </div>
              {hud.sessionTrackerEnabled && (
                <div className="hidden lg:flex items-center gap-3 border-l border-white/10 pl-3 text-xs font-mono text-slate-300">
                  <span>{hud.sessionDistanceKm.toFixed(2)} km</span>
                  <span>↓ {hud.sessionDropMeters} m</span>
                  <span>Max {hud.sessionMaxSpeedKmh}</span>
                  <span>{hud.sessionRuns} bajadas</span>
                </div>
              )}
            </div>
            <div className="hidden sm:block text-[11px] text-slate-300/80 bg-slate-950/50 px-3 py-0.5 rounded-full backdrop-blur">
              {hud.controlsHint}
            </div>
          </div>
        )}

        {hud.mode === 'skier' && !hud.ridingLiftName && (
          <div className="pointer-events-auto flex sm:hidden items-center gap-1.5">
            <button
              type="button"
              {...bindTouchKey('left')}
              className="h-12 w-12 rounded-xl border border-white/15 bg-slate-950/80 text-lg font-bold active:bg-sky-500/40"
            >
              ◀
            </button>
            <button
              type="button"
              {...bindTouchKey('brake')}
              className="h-12 w-12 rounded-xl border border-white/15 bg-slate-950/80 text-xs font-bold active:bg-rose-500/40"
            >
              FRENO
            </button>
            <button
              type="button"
              {...bindTouchKey('tuck')}
              className="h-12 w-12 rounded-xl border border-white/15 bg-slate-950/80 text-xs font-bold active:bg-sky-500/40"
            >
              TUCK
            </button>
            <button
              type="button"
              {...bindTouchKey('right')}
              className="h-12 w-12 rounded-xl border border-white/15 bg-slate-950/80 text-lg font-bold active:bg-sky-500/40"
            >
              ▶
            </button>
          </div>
        )}
      </footer>

      <ShaderDrawer
        open={shaderOpen}
        onClose={() => setShaderOpen(false)}
        preset={shaderPreset}
        onChange={handleShaderChange}
        onReset={handleShaderReset}
        fps={hud.fps}
        drawCalls={hud.drawCalls}
      />

      {graphicsConfig && (
        <GraphicsModal
          open={activeModal === 'graphics'}
          onClose={handleCloseGraphics}
          config={graphicsConfig}
          fps={hud.fps}
          onPreset={handleGraphicsPreset}
          onUpdate={handleGraphicsUpdate}
        />
      )}

      <PauseModal
        open={activeModal === 'pause'}
        resortName={hud.resortName}
        onResume={() => handleSetManualPause(false)}
        onOpenGraphics={handleOpenGraphics}
        onRespawnBase={() => {
          sceneRef.current?.respawnSkier('base');
          handleSetManualPause(false);
        }}
        onRespawnSummit={() => {
          sceneRef.current?.respawnSkier('summit');
          handleSetManualPause(false);
        }}
        onOpenResortMap={() => {
          handleSetManualPause(false);
          setMapOpen(true);
        }}
      />

      <MultiplayerModal
        open={activeModal === 'mp'}
        onClose={() => setActiveModal('none')}
        statusText={mp.statusMessage || hud.mpStatusText}
        roomId={mp.roomId}
        peers={mp.peers}
        onConnect={(roomCode, displayName) => mp.joinRoomByCode(roomCode, displayName)}
        onDisconnect={mp.leaveRoom}
        onTeleportPeer={(userId) => {
          if (sceneRef.current?.teleportToPeer(userId)) {
            setActiveModal('none');
          }
        }}
        // Si amplías MultiplayerModal para soportar amigos, invitaciones y crear sala:
        // hasAuth={Boolean(mp.auth)}
        // invites={mp.invites}
        // friends={mp.friends}
        // invitedIds={mp.invitedIds}
        // onCreateRoom={mp.createRoom}
        // onJoinInvite={mp.joinInvite}
        // onInviteFriend={mp.inviteFriend}
      />

      <ResortMapSelectorModal
        open={mapOpen}
        canClose={hasChosenResort}
        onClose={() => setMapOpen(false)}
        onSelect={handleSelectResort}
      />

      <LeafletOverlays />
    </div>
  );
};