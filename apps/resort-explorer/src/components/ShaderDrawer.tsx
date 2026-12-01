import React from 'react';
import type { ShaderPreset } from '../engine/SceneManager';

interface ShaderDrawerProps {
  open: boolean;
  onClose: () => void;
  preset: ShaderPreset;
  onChange: (partial: Partial<ShaderPreset>) => void;
  onReset: () => void;
  fps: number;
  drawCalls: number;
}

interface SliderRowProps {
  label: string;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (val: number) => void;
}

function SliderRow({ label, valueLabel, min, max, step, value, onChange }: SliderRowProps) {
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300 font-medium">{label}</span>
        <span className="font-mono text-sky-300 font-semibold">{valueLabel}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-sky-400 cursor-pointer h-1.5 bg-slate-700/80 rounded-lg"
      />
    </label>
  );
}

/**
 * Panel lateral de ajustes visuales del terreno y atmósfera alpina (Alpine Shader).
 * Todos los cambios se aplican en tiempo real sobre SceneManager y se persisten en localStorage.
 */
export const ShaderDrawer: React.FC<ShaderDrawerProps> = ({
  open,
  onClose,
  preset,
  onChange,
  onReset,
  fps,
  drawCalls,
}) => {
  if (!open) return null;

  return (
    <aside className="fixed top-20 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-white/15 bg-slate-950/85 backdrop-blur-xl p-4 text-slate-100 shadow-2xl">
      <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-3">
        <div>
          <h3 className="text-sm font-bold tracking-wide text-white">🎨 Alpine Shader</h3>
          <p className="text-[11px] text-slate-400">Presets guardados localmente</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:bg-white/15"
        >
          ✕
        </button>
      </div>

      <div className="space-y-3.5">
        <SliderRow
          label="Ángulo Solar"
          valueLabel={`${Math.round(preset.sunAngle)}°`}
          min={5}
          max={175}
          step={1}
          value={preset.sunAngle}
          onChange={(sunAngle) => onChange({ sunAngle })}
        />
        <SliderRow
          label="Sombras Lavanda"
          valueLabel={preset.lavenderStrength.toFixed(2)}
          min={0}
          max={0.45}
          step={0.01}
          value={preset.lavenderStrength}
          onChange={(lavenderStrength) => onChange({ lavenderStrength })}
        />
        <SliderRow
          label="Surcos Corduroy"
          valueLabel={preset.corduroyDepth.toFixed(2)}
          min={0}
          max={2}
          step={0.05}
          value={preset.corduroyDepth}
          onChange={(corduroyDepth) => onChange({ corduroyDepth })}
        />
        <SliderRow
          label="Huellas Vivas"
          valueLabel={preset.trackDepth.toFixed(2)}
          min={0}
          max={2}
          step={0.05}
          value={preset.trackDepth}
          onChange={(trackDepth) => onChange({ trackDepth })}
        />
        <SliderRow
          label="Roca Expuesta"
          valueLabel={preset.rockAmount.toFixed(2)}
          min={0}
          max={1.5}
          step={0.05}
          value={preset.rockAmount}
          onChange={(rockAmount) => onChange({ rockAmount })}
        />

        <label className="flex items-center justify-between pt-1 cursor-pointer">
          <span className="text-xs font-medium text-slate-300">Modo Wireframe</span>
          <input
            type="checkbox"
            checked={preset.wireframe}
            onChange={(e) => onChange({ wireframe: e.target.checked })}
            className="h-4 w-4 accent-sky-400 rounded"
          />
        </label>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs">
        <div className="flex items-center gap-3 font-mono text-slate-400">
          <span>{fps} FPS</span>
          <span>{drawCalls} calls</span>
        </div>
        <button
          type="button"
          onClick={onReset}
          className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 transition"
        >
          Restablecer
        </button>
      </div>
    </aside>
  );
};
