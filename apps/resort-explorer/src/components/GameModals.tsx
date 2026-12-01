import React, { useState } from 'react';
import type { GraphicsConfig, QualityPreset } from '../engine/GraphicsSettings';
import type { PeerSummary } from '../engine/MultiplayerManager';

interface GraphicsModalProps {
  open: boolean;
  onClose: () => void;
  config: GraphicsConfig;
  fps: number;
  onPreset: (preset: QualityPreset) => void;
  onUpdate: (partial: Partial<GraphicsConfig>) => void;
}

/**
 * Modal de configuración gráfica (calidad, resolución, distancia de visión, densidad de vegetación)
 * y opciones del rider (stance de snowboard y tracker de sesión).
 */
export const GraphicsModal: React.FC<GraphicsModalProps> = ({
  open,
  onClose,
  config,
  fps,
  onPreset,
  onUpdate,
}) => {
  if (!open) return null;

  const presets: { id: QualityPreset; label: string }[] = [
    { id: 'low', label: 'Bajo' },
    { id: 'medium', label: 'Medio' },
    { id: 'high', label: 'Alto' },
    { id: 'ultra', label: 'Ultra' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4">
      <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-slate-900/95 p-6 text-slate-100 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-4">
          <div>
            <h2 className="text-lg font-bold text-white">⚙️ Ajustes Gráficos y Rider</h2>
            <p className="text-xs text-slate-400">Rendimiento actual: {fps} FPS</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/20"
          >
            Cerrar
          </button>
        </div>

        <div className="space-y-4 text-sm">
          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Preset de Calidad</div>
            <div className="grid grid-cols-4 gap-2">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onPreset(p.id)}
                  className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    config.preset === p.id
                      ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                      : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-xs text-slate-300">Escala Pixel Ratio ({config.pixelRatioMax}x)</span>
              <input
                type="range"
                min={0.75}
                max={2}
                step={0.25}
                value={config.pixelRatioMax}
                onChange={(e) => onUpdate({ pixelRatioMax: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-slate-300">Distancia Visión ({config.drawDistance} m)</span>
              <input
                type="range"
                min={2500}
                max={12000}
                step={500}
                value={config.drawDistance}
                onChange={(e) => onUpdate({ drawDistance: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-slate-300">Árboles ({config.treeCount})</span>
              <input
                type="range"
                min={0}
                max={5000}
                step={250}
                value={config.treeCount}
                onChange={(e) => onUpdate({ treeCount: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-slate-300">Rocas ({config.rockCount})</span>
              <input
                type="range"
                min={0}
                max={1500}
                step={100}
                value={config.rockCount}
                onChange={(e) => onUpdate({ rockCount: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 cursor-pointer">
              <span className="text-xs text-slate-200">Sombras</span>
              <input
                type="checkbox"
                checked={config.shadowsEnabled}
                onChange={(e) => onUpdate({ shadowsEnabled: e.target.checked })}
                className="accent-sky-400"
              />
            </label>
            <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 cursor-pointer">
              <span className="text-xs text-slate-200">Tráfico / Pisapistas</span>
              <input
                type="checkbox"
                checked={config.trafficEnabled}
                onChange={(e) => onUpdate({ trafficEnabled: e.target.checked })}
                className="accent-sky-400"
              />
            </label>
            <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 cursor-pointer">
              <span className="text-xs text-slate-200">Tracker de Sesión</span>
              <input
                type="checkbox"
                checked={config.sessionTrackerEnabled !== false}
                onChange={(e) => onUpdate({ sessionTrackerEnabled: e.target.checked })}
                className="accent-sky-400"
              />
            </label>
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2">
              <span className="text-xs text-slate-200">Stance</span>
              <select
                value={config.snowboardStance || 'regular'}
                onChange={(e) => onUpdate({ snowboardStance: e.target.value as 'regular' | 'goofy' })}
                className="bg-slate-800 text-xs text-white rounded px-2 py-0.5 border border-white/10"
              >
                <option value="regular">Regular</option>
                <option value="goofy">Goofy</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

interface PauseModalProps {
  open: boolean;
  resortName: string;
  onResume: () => void;
  onOpenGraphics: () => void;
  onRespawnBase: () => void;
  onRespawnSummit: () => void;
  onOpenResortMap: () => void;
}

/**
 * Menú de pausa principal: permite reanudar, teletransportarse a cima/base, cambiar de estación o abrir gráficos.
 */
export const PauseModal: React.FC<PauseModalProps> = ({
  open,
  resortName,
  onResume,
  onOpenGraphics,
  onRespawnBase,
  onRespawnSummit,
  onOpenResortMap,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4">
      <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-slate-900/95 p-6 text-center text-slate-100 shadow-2xl space-y-3">
        <h2 className="text-xl font-extrabold text-white">⏸️ Pausa</h2>
        <p className="text-xs text-slate-400 pb-2">{resortName}</p>
        <button
          type="button"
          onClick={onResume}
          className="w-full rounded-xl bg-sky-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-sky-400 transition"
        >
          Reanudar Descenso
        </button>
        <button
          type="button"
          onClick={onRespawnSummit}
          className="w-full rounded-xl border border-white/15 bg-white/5 py-2.5 text-sm font-semibold hover:bg-white/10 transition"
        >
          🏔️ Ir a la Cima
        </button>
        <button
          type="button"
          onClick={onRespawnBase}
          className="w-full rounded-xl border border-white/15 bg-white/5 py-2.5 text-sm font-semibold hover:bg-white/10 transition"
        >
          🏠 Volver a la Base
        </button>
        <button
          type="button"
          onClick={onOpenResortMap}
          className="w-full rounded-xl border border-white/15 bg-white/5 py-2.5 text-sm font-semibold hover:bg-white/10 transition"
        >
          🗺️ Cambiar Estación
        </button>
        <button
          type="button"
          onClick={onOpenGraphics}
          className="w-full rounded-xl border border-white/15 bg-white/5 py-2.5 text-sm font-semibold hover:bg-white/10 transition"
        >
          ⚙️ Ajustes Gráficos
        </button>
      </div>
    </div>
  );
};

interface MultiplayerModalProps {
  open: boolean;
  onClose: () => void;
  statusText: string;
  roomId: string | null;
  peers: PeerSummary[];
  onConnect: (roomCode: string, displayName: string) => void;
  onDisconnect: () => void;
  onTeleportPeer: (userId: string) => void;
}

/**
 * Modal de sesión multijugador: conexión a sala por código, lista de compañeros conectados y teletransporte hacia ellos.
 */
export const MultiplayerModal: React.FC<MultiplayerModalProps> = ({
  open,
  onClose,
  statusText,
  roomId,
  peers,
  onConnect,
  onDisconnect,
  onTeleportPeer,
}) => {
  const [roomInput, setRoomInput] = useState('ALPINE-1');
  const [nameInput, setNameInput] = useState('Rider');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/15 bg-slate-900/95 p-6 text-slate-100 shadow-2xl space-y-4">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div>
            <h2 className="text-lg font-bold text-white">👥 Amigos en Pista</h2>
            <p className="text-xs text-slate-400">{statusText}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/20"
          >
            Cerrar
          </button>
        </div>

        {!roomId ? (
          <div className="space-y-3">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">Tu Nombre en Pista</span>
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-400"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">Código de Sala</span>
              <input
                type="text"
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 text-sm font-mono text-white outline-none focus:border-sky-400"
              />
            </label>
            <button
              type="button"
              onClick={() => onConnect(roomInput.trim() || 'ALPINE-1', nameInput.trim() || 'Rider')}
              className="w-full rounded-xl bg-sky-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-sky-400 transition"
            >
              Conectar a la Sala
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <span>
                Sala activa: <strong className="font-mono text-emerald-300">{roomId}</strong>
              </span>
              <button
                type="button"
                onClick={onDisconnect}
                className="rounded-lg bg-rose-500/20 px-2.5 py-1 text-rose-200 font-semibold hover:bg-rose-500/30"
              >
                Salir
              </button>
            </div>
            <div className="space-y-2 max-h-52 overflow-y-auto">
              {peers.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4">Esperando a otros esquiadores en la sala...</p>
              ) : (
                peers.map((peer) => (
                  <div
                    key={peer.userId}
                    className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-white">{peer.name}</div>
                      <div className="text-slate-400">{Math.round(peer.speedKmh)} km/h</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onTeleportPeer(peer.userId)}
                      className="rounded-lg bg-sky-500/20 px-2.5 py-1 text-sky-200 font-semibold hover:bg-sky-500/30"
                    >
                      Ir a
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * Contenedores DOM con IDs fijos que monta TacticalMinimap para el mapa táctico ampliado con Leaflet
 * (rotación, zoom y tarjeta de confirmación de teletransporte #expanded-selection-menu).
 */
export const LeafletOverlays: React.FC = () => (
  <>
    <div
      id="expanded-minimap-overlay"
      className="fixed inset-0 z-50 hidden flex-col bg-slate-950/92 backdrop-blur-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/90 px-4 py-3 text-slate-100">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold">🗺️ Mapa Táctico y Teletransporte</span>
          <span className="text-xs text-slate-400 hidden sm:inline">Haz clic en cualquier pista o remonte</span>
        </div>
        <div className="flex items-center gap-2">
          <button id="exp-rotate-left" type="button" className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs hover:bg-white/15">↺</button>
          <input id="exp-rotate-slider" type="range" min={0} max={360} defaultValue={0} className="w-24 accent-sky-400" />
          <span id="exp-rotate-label" className="text-xs font-mono w-9 text-center">0°</span>
          <button id="exp-rotate-right" type="button" className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs hover:bg-white/15">↻</button>
          <button id="exp-rotate-reset" type="button" className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs hover:bg-white/15">Norte</button>
          <button id="exp-zoom-in" type="button" className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs hover:bg-white/15">+</button>
          <button id="exp-zoom-out" type="button" className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs hover:bg-white/15">−</button>
          <button id="expanded-minimap-close" type="button" className="rounded-lg bg-rose-500/20 border border-rose-400/30 px-3 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/30">
            Cerrar (M)
          </button>
        </div>
      </div>
      <div className="expanded-minimap-body relative flex-1 overflow-hidden">
        <div id="expanded-map-rotator" className="absolute">
          <div id="expanded-leaflet-map" className="w-full h-full" />
        </div>
        <div
          id="expanded-selection-menu"
          className="hidden absolute bottom-5 left-1/2 -translate-x-1/2 z-1000 w-[92vw] max-w-md flex-col gap-3 rounded-2xl border border-white/15 bg-slate-950/95 backdrop-blur-xl p-4 text-slate-100 shadow-2xl"
        />
      </div>
    </div>
  </>
);
