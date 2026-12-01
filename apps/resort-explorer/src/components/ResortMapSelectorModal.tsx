import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ResortDataService,
  type ResortDataPayload,
  type ResortSummary,
} from '../engine/ResortDataService';

export interface ResortMapSelectorModalProps {
  /** Controla si el mapa a pantalla completa está visible */
  open: boolean;
  /** Permite cerrar sin elegir (false al arrancar si aún no hay estación cargada) */
  canClose: boolean;
  onClose: () => void;
  onSelect: (data: ResortDataPayload) => void | Promise<void>;
}

/**
 * Selector de estaciones a pantalla completa con buscador lateral y mapa interactivo Leaflet.
 * Se muestra al arrancar cuando no se recibe ?resortId= en la URL (con canClose=false hasta elegir una).
 */
export const ResortMapSelectorModal: React.FC<ResortMapSelectorModalProps> = ({
  open,
  canClose,
  onClose,
  onSelect,
}) => {
  const [resorts, setResorts] = useState<ResortSummary[]>([]);
  const [selectedResort, setSelectedResort] = useState<ResortSummary | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [search, setSearch] = useState('');
  const [isTraveling, setIsTraveling] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  // 1. Cargar catálogo inicial y hacer polling cada 2.5s mientras el backend no esté live
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;

    const applyCatalog = (result: { resorts: ResortSummary[]; isLive: boolean }) => {
      if (cancelled) return;
      setResorts(result.resorts);
      setIsLive(result.isLive);
      setSelectedResort((prev) => prev ?? result.resorts[0] ?? null);
    };

    const loadInitial = async () => {
      if (resorts.length === 0 || !isLive) {
        const result = await ResortDataService.fetchResortsCatalog();
        applyCatalog(result);
        if (result.isLive || cancelled) return;
      }

      if (!isLive && !cancelled) {
        retryTimer = window.setInterval(async () => {
          const result = await ResortDataService.fetchResortsCatalog();
          if (result.isLive && !cancelled) {
            applyCatalog(result);
            if (retryTimer !== null) {
              clearInterval(retryTimer);
              retryTimer = null;
            }
          }
        }, 2500);
      }
    };

    loadInitial();

    return () => {
      cancelled = true;
      if (retryTimer !== null) {
        clearInterval(retryTimer);
      }
    };
  }, [open, isLive, resorts.length]);

  // 2. Inicializar y destruir instancia de Leaflet limpiamente al abrir/cerrar
  useEffect(() => {
    if (!open || !mapContainerRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [40.35, -2.8],
      zoom: 6,
      minZoom: 5,
      maxZoom: 14,
      zoomControl: true,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 18,
      className: 'leaflet-snow-layer',
    }).addTo(map);

    const markersLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    markersLayerRef.current = markersLayer;

    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 60);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
    };
  }, [open]);

  // 3. Filtrado reactivo de estaciones
  const filteredResorts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return resorts;
    return resorts.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.region || '').toLowerCase().includes(q) ||
        r.country.toLowerCase().includes(q)
    );
  }, [resorts, search]);

  // 4. Sincronizar marcadores Leaflet al cambiar la lista filtrada o la selección
  useEffect(() => {
    if (!open || !markersLayerRef.current) return;
    const layer = markersLayerRef.current;
    layer.clearLayers();

    filteredResorts.forEach((r) => {
      const isSelected = selectedResort?.id === r.id;
      const marker = L.circleMarker([r.latitude, r.longitude], {
        radius: isSelected ? 9 : 6,
        color: '#ffffff',
        weight: 2,
        fillColor: isSelected ? '#f97316' : '#0284c7',
        fillOpacity: 1,
      });

      if (isSelected) {
        marker
          .bindTooltip(r.name, {
            permanent: true,
            direction: 'top',
            offset: [0, -10],
          })
          .openTooltip();
      }

      marker.on('click', () => {
        setSelectedResort(r);
      });

      marker.addTo(layer);
    });
  }, [open, filteredResorts, selectedResort]);

  const handleSelectFromList = (r: ResortSummary) => {
    setSelectedResort(r);
    if (mapRef.current) {
      mapRef.current.flyTo([r.latitude, r.longitude], Math.max(mapRef.current.getZoom(), 8), {
        duration: 0.6,
      });
    }
  };

  const handleTravel = async () => {
    if (!selectedResort || isTraveling) return;
    setIsTraveling(true);

    try {
      const liveData = await ResortDataService.fetchFromBackend(selectedResort.id);
      const payload = liveData || ResortDataService.buildOfflineResortFallback(selectedResort);
      await onSelect(payload);
    } finally {
      setIsTraveling(false);
    }
  };

  if (!open) return null;

  const hasAlts =
    selectedResort !== null &&
    selectedResort.base_altitude > 0 &&
    selectedResort.summit_altitude > 0;
  const verticalDrop =
    hasAlts && selectedResort
      ? Math.max(0, selectedResort.summit_altitude - selectedResort.base_altitude)
      : 0;

  return (
    <div
      id="resort-map-overlay"
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur-xl text-slate-100"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-slate-900/90 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <h2 className="text-base sm:text-lg font-extrabold tracking-tight text-white">
            🏔️ Estaciones de Esquí ({resorts.length})
          </h2>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              isLive
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30'
                : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
            }`}
          >
            {isLive ? '● Backend en vivo' : '● Esperando Backend...'}
          </span>
        </div>

        <div>
          {canClose ? (
            <button
              type="button"
              title="Cerrar mapa"
              onClick={onClose}
              className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-white/15 transition"
            >
              ✕ Cerrar
            </button>
          ) : (
            <span className="text-xs text-slate-400">
              Selecciona una estación para empezar a esquiar
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex flex-1 flex-col md:flex-row overflow-hidden">
        {/* Sidebar */}
        <aside className="flex w-full md:w-80 lg:w-96 flex-col border-b md:border-b-0 md:border-r border-white/10 bg-slate-900/70 max-h-[42vh] md:max-h-none">
          <div className="p-3 border-b border-white/10">
            <input
              type="text"
              placeholder="Buscar estación (ej. Valdesquí, Baqueira...)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-400 outline-none focus:border-sky-400"
            />
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredResorts.map((r) => {
              const isSelected = selectedResort?.id === r.id;
              const altLabel =
                r.base_altitude > 0 && r.summit_altitude > 0
                  ? ` · ${r.base_altitude}m–${r.summit_altitude}m`
                  : '';

              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => handleSelectFromList(r)}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition ${
                    isSelected
                      ? 'border-sky-400 bg-sky-500/20 text-white shadow'
                      : 'border-white/5 bg-white/5 text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <div className="text-sm font-bold leading-snug">{r.name}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {r.region ? `${r.region} · ` : ''}
                    {r.country}
                    {altLabel}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Map + Floating Detail Card */}
        <div className="relative flex-1 bg-slate-950">
          <div ref={mapContainerRef} className="h-full w-full" />

          {selectedResort && (
            <div className="absolute bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:bottom-6 z-[1000] flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-white/15 bg-slate-950/90 backdrop-blur-xl p-4 shadow-2xl sm:min-w-[420px] sm:max-w-xl">
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-white leading-tight">
                  {selectedResort.name}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {selectedResort.region ? `${selectedResort.region} · ` : ''}
                  {selectedResort.country}
                </p>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-300">
                  <span>
                    Base:{' '}
                    <b className="text-white">
                      {selectedResort.base_altitude > 0
                        ? `${selectedResort.base_altitude}m`
                        : 'N/D'}
                    </b>
                  </span>
                  <span>
                    Cumbre:{' '}
                    <b className="text-white">
                      {selectedResort.summit_altitude > 0
                        ? `${selectedResort.summit_altitude}m`
                        : 'N/D'}
                    </b>
                  </span>
                  <span>
                    Desnivel:{' '}
                    <b className="text-white">{verticalDrop > 0 ? `${verticalDrop}m` : 'N/D'}</b>
                  </span>
                  {selectedResort.pistes_count ? (
                    <span>
                      Pistas: <b className="text-white">{selectedResort.pistes_count}</b>
                    </span>
                  ) : null}
                </div>
              </div>

              <button
                type="button"
                disabled={isTraveling}
                onClick={handleTravel}
                className="shrink-0 rounded-xl bg-sky-500 px-5 py-3 text-sm font-extrabold text-slate-950 shadow-lg hover:bg-sky-400 disabled:opacity-60 transition cursor-pointer"
              >
                {isTraveling ? 'Cargando pistas...' : 'Viajar a la Estación 🎿'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
