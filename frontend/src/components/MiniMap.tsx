import React, { useMemo, useRef, useEffect, useCallback } from 'react';
import { addAfterEffect } from '@react-three/fiber';
import { Compass, ZoomIn, ZoomOut, RotateCcw, ChevronDown } from 'lucide-react';
import { Location, Road } from '../types/city';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../store/cityStore';
import { useIsDarkClass } from '../hooks/useIsDarkClass';
import { boxOf } from '../utils/grid';


interface MiniMapProps {
  locations: Location[];
  roads: Road[];
}

const CANVAS_W = 208;
const CANVAS_H = 156;

export function MiniMap({ locations, roads }: MiniMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = React.useState(1);

  /*
    Folds to its header. The map sits under the view controls in the same
    column, and on a screen shorter than about a thousand pixels the two do not
    both fit — the controls' last rows end up behind a scroll. Folding the map
    hands that height back. Remembered per viewer; storage may be unavailable,
    in which case it simply starts open.
  */
  const [collapsed, setCollapsed] = React.useState(() => {
    try { return localStorage.getItem('minimap-collapsed') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('minimap-collapsed', collapsed ? '1' : '0'); } catch { /* not persisted */ }
  }, [collapsed]);
  const isDarkMode = useIsDarkClass();
  const { flyToCameraLocation, selectedLocation } = useCityStore(useShallow(s => ({
    flyToCameraLocation: s.flyToCameraLocation, selectedLocation: s.selectedLocation
  })));

  /** Square bounds keep the aspect ratio honest instead of stretching the city. */
  const bounds = useMemo(() => {
    if (locations.length === 0 && roads.length === 0) {
      return { minX: -300, maxX: 300, minZ: -300, maxZ: 300 };
    }
    const { x0, z0, x1, z1 } = boxOf([
      ...locations.map(({ position: [x, , z] }): [number, number] => [x, z]), ...roads.flatMap(r => r.path)
    ]);
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    const half = Math.max(60, (x1 - x0) / 2, (z1 - z0) / 2) * 1.05;
    return { minX: cx - half, maxX: cx + half, minZ: cz - half, maxZ: cz + half };
  }, [locations, roads]);

  const worldToCanvas = useCallback(
    (x: number, z: number): [number, number] => {
      const { minX, maxX, minZ, maxZ } = bounds;
      const cx = CANVAS_W / 2;
      const cy = CANVAS_H / 2;
      const nx = ((x - minX) / (maxX - minX) - 0.5) * CANVAS_W * zoom;
      const nz = ((z - minZ) / (maxZ - minZ) - 0.5) * CANVAS_H * zoom;
      return [cx + nx, cy + nz];
    },
    [bounds, zoom]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Render at device pixel ratio; the old version drew at CSS size and looked
    // soft on any HiDPI screen.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = CANVAS_W * dpr;
    canvas.height = CANVAS_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = isDarkMode ? '#0b1220' : '#e8eef4';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Grid
    ctx.strokeStyle = isDarkMode ? 'rgba(148,163,184,0.10)' : 'rgba(15,23,42,0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const x = (CANVAS_W / 6) * i;
      const y = (CANVAS_H / 6) * i;
      ctx.beginPath();
      ctx.moveTo(x, 0); ctx.lineTo(x, CANVAS_H);
      ctx.moveTo(0, y); ctx.lineTo(CANVAS_W, y);
      ctx.stroke();
    }

    // Roads
    ctx.strokeStyle = isDarkMode ? 'rgba(148,163,184,0.5)' : 'rgba(71,85,105,0.45)';
    ctx.lineCap = 'round';
    roads.forEach(road => {
      ctx.lineWidth = road.type === 'main' ? 2.5 : road.type === 'secondary' ? 1.8 : 1.1;
      ctx.beginPath();
      road.path.forEach(([x, z], i) => {
        const at = worldToCanvas(x, z);
        if (i === 0) ctx.moveTo(...at); else ctx.lineTo(...at);
      });
      ctx.stroke();
    });

    // Locations. Thousands at the usual size would hide the streets.
    const dot = locations.length > 1000 ? 1.2 : 5;
    locations.forEach(location => {
      const [x, z] = worldToCanvas(location.position[0], location.position[2]);
      const isSel = selectedLocation?.id === location.id;
      ctx.fillStyle = location.color || '#60a5fa';

      if (location.type === 'Park') {
        ctx.beginPath();
        ctx.arc(x, z, isSel ? 5 : dot * 0.7, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const s = isSel ? 7 : dot;
        ctx.fillRect(x - s / 2, z - s / 2, s, s);
      }

      if (isSel) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, z, 9, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  }, [locations, roads, zoom, worldToCanvas, isDarkMode, selectedLocation]);

  /** Where the camera is, moved by itself: drawing the city again each frame would be a waste. */
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const follow = () => {
      const at = useCityStore.getState().cameraState.camera?.position;
      if (!marker.current || !at) return;
      const [x, y] = worldToCanvas(at.x, at.z);
      marker.current.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    };
    follow();
    return addAfterEffect(follow);
  }, [worldToCanvas]);

  /** Click to fly the camera there — previously this prop was never supplied. */
  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    const { minX, maxX, minZ, maxZ } = bounds;
    const nx = (px - CANVAS_W / 2) / (CANVAS_W * zoom) + 0.5;
    const nz = (py - CANVAS_H / 2) / (CANVAS_H * zoom) + 0.5;
    const worldX = nx * (maxX - minX) + minX;
    const worldZ = nz * (maxZ - minZ) + minZ;

    flyToCameraLocation([worldX, 0, worldZ]);
  };

  return (
    <div className="panel shrink-0 p-3">
      <div className={`flex items-center justify-between ${collapsed ? '' : 'mb-2'}`}>
        <button
          type="button"
          onClick={() => setCollapsed(c => !c)}
          aria-expanded={!collapsed}
          className="panel-heading -m-1 flex items-center gap-1.5 rounded p-1 transition-colors
                     hover:text-slate-700 dark:hover:text-slate-200"
        >
          <Compass className="h-3.5 w-3.5" />
          Mini map
          <ChevronDown className={`h-3 w-3 transition-transform ${collapsed ? '-rotate-90' : ''}`} />
        </button>
        <div className={`items-center gap-0.5 ${collapsed ? 'hidden' : 'flex'}`}>
          <button
            type="button"
            onClick={() => setZoom(z => Math.min(3, z * 1.25))}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(z => Math.max(0.5, z / 1.25))}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
            title="Reset zoom"
            aria-label="Reset zoom"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Hidden rather than unmounted, so the drawing survives a fold. */}
      <div className={collapsed ? 'hidden' : ''}>
      <div className="relative overflow-hidden rounded-lg">
        <canvas
          ref={canvasRef}
          style={{ width: CANVAS_W, height: CANVAS_H }}
          className="cursor-crosshair rounded-lg ring-1 ring-slate-900/10 dark:ring-white/10"
          onClick={handleCanvasClick}
          title="Click to fly the camera here"
        />
        <span
          ref={marker} aria-hidden="true"
          className="pointer-events-none absolute -left-1 -top-1 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white/80"
        />
        <div className="pointer-events-none absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-white/85 text-[11px] font-bold text-slate-700 shadow-sm dark:bg-slate-800/85 dark:text-slate-200">
          N
        </div>
      </div>

      <div className="mt-2 flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-[2px] bg-sky-400" /> Buildings
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-emerald-400" /> Parks
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-rose-500" /> Camera
        </span>
      </div>
      </div>
    </div>
  );
}
