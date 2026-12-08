import { useEffect, useRef } from 'react';
import { createNoise2D } from 'simplex-noise';
import seedrandom from 'seedrandom';

/**
 * The hero's site plan: contours, streets, a roundabout and traffic, drawn the
 * way a surveyor's sheet is. Illustrative, not a live project - but every
 * mark is something the planner itself models, and the contour values sit in
 * the range of the Pune site the templates open on (532-573 m).
 *
 * Contours are drawn once per size or theme change; only the vehicles animate,
 * and only while the plan is on screen and motion is allowed.
 */

type Pt = [number, number];

/** Streets in plan, in 0-1 sheet coordinates. */
const STREETS: Array<{ points: Pt[]; width: number; main?: boolean }> = [
  // The arterial, curving with the hill.
  { points: [[-0.05, 0.72], [0.18, 0.66], [0.38, 0.55], [0.55, 0.5], [0.74, 0.47], [1.05, 0.41]], width: 0.022, main: true },
  // Cross street through the signalised junction.
  { points: [[0.55, -0.05], [0.56, 0.2], [0.55, 0.5], [0.52, 0.78], [0.5, 1.05]], width: 0.016 },
  // Local streets.
  { points: [[0.18, 0.66], [0.2, 0.86], [0.24, 1.05]], width: 0.011 },
  { points: [[0.74, 0.47], [0.79, 0.68], [0.86, 0.84], [1.05, 0.9]], width: 0.011 },
  { points: [[0.38, 0.55], [0.33, 0.3], [0.3, 0.08], [0.28, -0.05]], width: 0.011 }
];

/** The roundabout where the north-east street meets the arterial. */
const ROUNDABOUT = { at: [0.74, 0.47] as Pt, r: 0.034 };
/** Signalised junction; vehicles slow as they approach it. */
const SIGNAL: Pt = [0.55, 0.5];

/** Building footprints: centre, size, rotation. */
const BUILDINGS: Array<[number, number, number, number, number]> = [
  [0.42, 0.38, 0.07, 0.05, -0.35], [0.47, 0.27, 0.05, 0.04, -0.2], [0.66, 0.34, 0.06, 0.05, -0.15],
  [0.64, 0.6, 0.05, 0.06, -0.12], [0.43, 0.67, 0.06, 0.045, -0.28], [0.3, 0.75, 0.045, 0.05, -0.2],
  [0.86, 0.6, 0.05, 0.04, 0.5], [0.12, 0.55, 0.05, 0.04, -0.25], [0.22, 0.42, 0.05, 0.06, -0.3],
  [0.9, 0.3, 0.06, 0.05, -0.2], [0.68, 0.78, 0.045, 0.04, -0.4]
];

function readTheme(el: HTMLElement) {
  const s = getComputedStyle(el);
  const v = (name: string) => s.getPropertyValue(name).trim();
  return {
    paper: v('--plan-paper'), grid: v('--plan-grid'), contour: v('--plan-contour'),
    index: v('--plan-contour-index'), label: v('--plan-label'), road: v('--plan-road'),
    roadEdge: v('--plan-road-edge'), building: v('--plan-building'), car: v('--plan-car'),
    slow: v('--plan-slow'), ink: v('--plan-ink')
  };
}

/** Point and heading at distance `d` along a polyline in pixels. */
function along(points: Pt[], lengths: number[], d: number): { p: Pt; angle: number } {
  for (let i = 0; i < lengths.length; i++) {
    if (d <= lengths[i] || i === lengths.length - 1) {
      const [a, b] = [points[i], points[i + 1]];
      const t = Math.min(1, d / (lengths[i] || 1));
      return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    d -= lengths[i];
  }
  return { p: points[0], angle: 0 };
}

export function SitePlan({ className = '' }: { className?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const traffic = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = wrap.current;
    const baseCanvas = base.current;
    const carCanvas = traffic.current;
    if (!host || !baseCanvas || !carCanvas) return;

    const rng = seedrandom('pune-site-plan');
    const noise = createNoise2D(rng);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');

    let w = 0;
    let h = 0;
    let dpr = 1;
    let theme = readTheme(host);
    let frame = 0;
    let visible = true;

    // Vehicles: which street, how far along, speed, direction.
    const routes = STREETS.slice(0, 2);
    const cars = Array.from({ length: 26 }, (_, i) => ({
      route: i % 5 === 0 ? 1 : 0,
      offset: rng(),
      speed: 0.035 + rng() * 0.025,
      forward: rng() > 0.5
    }));

    /** Ground height in metres at a sheet point: a ridge falling to the south-west. */
    const height = (x: number, y: number) =>
      552 + 14 * (0.55 - y) + 9 * (x - 0.4) + 7 * noise(x * 1.7, y * 1.7) + 2.2 * noise(x * 5, y * 5);

    const px = (p: Pt): Pt => [p[0] * w, p[1] * h];

    function drawBase() {
      const ctx = baseCanvas!.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = theme.paper;
      ctx.fillRect(0, 0, w, h);

      // Grid at 100 m, with a 1:2500-ish feel: a square every eighth of the sheet.
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      const step = Math.max(48, w / 8);
      for (let x = step; x < w; x += step) { ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, h); ctx.stroke(); }
      for (let y = step; y < h; y += step) { ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(w, Math.round(y) + 0.5); ctx.stroke(); }

      // Contours every 2 m by marching squares; every 10 m drawn heavier and labelled.
      const cols = Math.ceil(w / 7);
      const rows = Math.ceil(h / 7);
      const cw = w / cols;
      const ch = h / rows;
      const field: number[] = [];
      for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) field.push(height(c / cols, r / rows));
      const at = (c: number, r: number) => field[r * (cols + 1) + c];
      const labelled = new Set<number>();

      for (let level = 532; level <= 574; level += 2) {
        const major = level % 10 === 0;
        ctx.strokeStyle = major ? theme.index : theme.contour;
        ctx.lineWidth = major ? 1.3 : 0.8;
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const v = [at(c, r), at(c + 1, r), at(c + 1, r + 1), at(c, r + 1)];
            const corner: Pt[] = [[c * cw, r * ch], [(c + 1) * cw, r * ch], [(c + 1) * cw, (r + 1) * ch], [c * cw, (r + 1) * ch]];
            const hits: Pt[] = [];
            for (let e = 0; e < 4; e++) {
              const a = v[e];
              const b = v[(e + 1) % 4];
              if ((a < level) !== (b < level)) {
                const t = (level - a) / (b - a);
                const [p, q] = [corner[e], corner[(e + 1) % 4]];
                hits.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
              }
            }
            for (let k = 0; k + 1 < hits.length; k += 2) {
              ctx.moveTo(hits[k][0], hits[k][1]);
              ctx.lineTo(hits[k + 1][0], hits[k + 1][1]);
              if (major && !labelled.has(level) && c / cols > 0.06 && c / cols < 0.14) {
                labelled.add(level);
                const [lx, ly] = hits[k];
                ctx.save();
                ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
                const text = `${level}`;
                const tw = ctx.measureText(text).width;
                ctx.fillStyle = theme.paper;
                ctx.fillRect(lx - tw / 2 - 3, ly - 7, tw + 6, 13);
                ctx.fillStyle = theme.label;
                ctx.textAlign = 'center';
                ctx.fillText(text, lx, ly + 3.5);
                ctx.restore();
              }
            }
          }
        }
        ctx.stroke();
      }

      // Buildings.
      ctx.fillStyle = theme.building;
      for (const [x, y, bw, bh, rot] of BUILDINGS) {
        ctx.save();
        ctx.translate(x * w, y * h);
        ctx.rotate(rot);
        ctx.fillRect((-bw * w) / 2, (-bh * w) / 2, bw * w, bh * w);
        ctx.restore();
      }

      // Streets: kerb edge, then carriageway, then the centre line on the arterial.
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const pass of ['edge', 'fill'] as const) {
        for (const s of STREETS) {
          ctx.beginPath();
          s.points.map(px).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.strokeStyle = pass === 'edge' ? theme.roadEdge : theme.road;
          ctx.lineWidth = s.width * w + (pass === 'edge' ? 3 : 0);
          ctx.stroke();
        }
      }
      const main = STREETS[0];
      ctx.beginPath();
      main.points.map(px).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.setLineDash([6, 7]);
      ctx.strokeStyle = theme.paper;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      // Roundabout island.
      const [rx, ry] = px(ROUNDABOUT.at);
      ctx.beginPath();
      ctx.arc(rx, ry, ROUNDABOUT.r * w, 0, Math.PI * 2);
      ctx.fillStyle = theme.road;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(rx, ry, ROUNDABOUT.r * w * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = theme.building;
      ctx.fill();

      // Stop bars either side of the signal.
      const [sx, sy] = px(SIGNAL);
      ctx.strokeStyle = theme.slow;
      ctx.lineWidth = 2;
      for (const dx of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sx + dx * 0.03 * w, sy - 0.012 * w);
        ctx.lineTo(sx + dx * 0.03 * w, sy + 0.012 * w);
        ctx.stroke();
      }

      // North arrow and scale bar.
      ctx.fillStyle = theme.ink;
      ctx.strokeStyle = theme.ink;
      ctx.font = '600 11px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      const nx = w - 30;
      const ny = 34;
      ctx.beginPath();
      ctx.moveTo(nx, ny - 16); ctx.lineTo(nx + 7, ny + 6); ctx.lineTo(nx, ny + 1); ctx.lineTo(nx - 7, ny + 6); ctx.closePath();
      ctx.fill();
      ctx.fillText('N', nx, ny + 22);

      const bar = Math.round(w / 8);
      const bx = 20;
      const by = h - 22;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, bar / 2, 4);
      ctx.strokeRect(bx + bar / 2, by + 0.5, bar / 2, 3);
      ctx.textAlign = 'left';
      ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
      ctx.fillText('0', bx - 2, by - 5);
      ctx.fillText('100 m', bx + bar - 14, by - 5);
    }

    const pathLengths = routes.map(r => {
      const pts = r.points;
      return pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
    });

    function drawCars(t: number) {
      const ctx = carCanvas!.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const car of cars) {
        const lengths = pathLengths[car.route];
        const total = lengths.reduce((a, b) => a + b, 0);
        let d = (car.offset + t * car.speed) % 1;
        if (!car.forward) d = 1 - d;
        const { p, angle } = along(routes[car.route].points, lengths, d * total);
        // Within a short distance of the signal, traffic bunches and slows.
        const near = Math.hypot(p[0] - SIGNAL[0], p[1] - SIGNAL[1]) < 0.09;
        const side = (car.forward ? 1 : -1) * routes[car.route].width * 0.25;
        const x = (p[0] - Math.sin(angle) * side) * w;
        const y = (p[1] + Math.cos(angle) * side) * h;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.fillStyle = near ? theme.slow : theme.car;
        ctx.fillRect(-4.5, -2, 9, 4);
        ctx.restore();
      }
    }

    // Slowing near the signal, as time-warp: cars there advance less per tick.
    let clock = 0;
    let last = performance.now();
    function tick(now: number) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      clock += dt;
      for (const car of cars) {
        const lengths = pathLengths[car.route];
        const total = lengths.reduce((a, b) => a + b, 0);
        let d = (car.offset + clock * car.speed) % 1;
        if (!car.forward) d = 1 - d;
        const { p } = along(routes[car.route].points, lengths, d * total);
        if (Math.hypot(p[0] - SIGNAL[0], p[1] - SIGNAL[1]) < 0.09) car.offset -= dt * car.speed * 0.7;
      }
      drawCars(clock);
      frame = visible && !still.matches ? requestAnimationFrame(tick) : 0;
    }

    function start() {
      if (frame || still.matches || !visible) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function resize() {
      const rect = host!.getBoundingClientRect();
      w = Math.max(1, Math.round(rect.width));
      h = Math.max(1, Math.round(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const c of [baseCanvas!, carCanvas!]) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      drawBase();
      drawCars(clock);
    }

    const sizeWatch = new ResizeObserver(resize);
    sizeWatch.observe(host);

    // Redraw on theme change: the app toggles a class on <html>.
    const themeWatch = new MutationObserver(() => {
      theme = readTheme(host);
      drawBase();
      drawCars(clock);
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) start();
    });
    seen.observe(host);

    const motionChange = () => (still.matches ? drawCars(clock) : start());
    still.addEventListener('change', motionChange);

    resize();
    start();

    return () => {
      cancelAnimationFrame(frame);
      sizeWatch.disconnect();
      themeWatch.disconnect();
      seen.disconnect();
      still.removeEventListener('change', motionChange);
    };
  }, []);

  return (
    <div ref={wrap} className={`relative ${className}`}>
      <canvas ref={base} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      <canvas ref={traffic} className="absolute inset-0 h-full w-full" aria-hidden="true" />
    </div>
  );
}
