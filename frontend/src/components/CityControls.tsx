import { useMemo } from 'react';
import {
  Cloud, Snowflake, Sun, Moon, Sunrise, Map, Gauge, Mountain, Leaf, type LucideIcon
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useCityStore } from '../store/cityStore';
import { CONGESTION_BANDS } from '../utils/assignment';
import { dayLength, shadowRatio, KEY_DAYS } from '../utils/solar';
import { useSun } from '../hooks/useSun';
import { computeTrafficDemand } from '../utils/trafficDemand';

const weatherOptions = [
  { id: 'clear', label: 'Clear', icon: Sun },
  { id: 'rain', label: 'Rain', icon: Cloud },
  { id: 'snow', label: 'Snow', icon: Snowflake }
] as const;

/** Quick jumps so the user isn't forced to drag for a specific hour. */
const timePresets = [
  { label: 'Dawn', hour: 6.5, icon: Sunrise },
  { label: 'Noon', hour: 12, icon: Sun },
  { label: 'Dusk', hour: 18, icon: Sunrise },
  { label: 'Night', hour: 22, icon: Moon }
];

export function CityControls() {
  const {
    timeOfDay, setTimeOfDay,
    weather, setWeather,
    showGeoMap, setShowGeoMap,
    showCongestion, setShowCongestion,
    showContours, setShowContours,
    graphics, setGraphics,
    trafficRate, setTrafficRate,
    latitude, dayOfYear, setDayOfYear,
    locations, roads
  } = useCityStore(useShallow(s => ({
    timeOfDay: s.timeOfDay, setTimeOfDay: s.setTimeOfDay, weather: s.weather, setWeather: s.setWeather,
    showGeoMap: s.showGeoMap, setShowGeoMap: s.setShowGeoMap, showCongestion: s.showCongestion,
    setShowCongestion: s.setShowCongestion, showContours: s.showContours,
    setShowContours: s.setShowContours, graphics: s.graphics, setGraphics: s.setGraphics,
    trafficRate: s.trafficRate, setTrafficRate: s.setTrafficRate, latitude: s.latitude,
    dayOfYear: s.dayOfYear, setDayOfYear: s.setDayOfYear, locations: s.locations, roads: s.roads
  })));

  // Where the sun is for this site, date and hour.
  const { sun } = useSun();
  const daylight = useMemo(() => dayLength(latitude, dayOfYear), [latitude, dayOfYear]);

  // Shown live so the effect of the slider — and of adding buildings — is legible.
  const demand = useMemo(
    () => computeTrafficDemand(locations, roads, timeOfDay, trafficRate),
    [locations, roads, timeOfDay, trafficRate]
  );

  const timeFormatted = useMemo(() => {
    const hours = Math.floor(timeOfDay);
    const minutes = Math.floor((timeOfDay % 1) * 60);
    const period = hours >= 12 ? 'PM' : 'AM';
    const displayHours = hours % 12 || 12;
    return `${displayHours}:${minutes.toString().padStart(2, '0')} ${period}`;
  }, [timeOfDay]);

  return (
    <div
      className="panel custom-scrollbar min-h-0 w-[260px] max-w-full overflow-y-auto p-4"
    >
      {/* Time of day */}
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="panel-heading">Time of day</h3>
          <span className="flex items-center gap-1.5 font-mono text-sm font-medium text-slate-800 dark:text-slate-100">
            {sun.isUp
              ? <Sun className="h-3.5 w-3.5 text-amber-500" />
              : <Moon className="h-3.5 w-3.5 text-indigo-400" />}
            {timeFormatted}
          </span>
        </div>

        <input
          type="range"
          min="0"
          max="24"
          step="0.25"
          value={timeOfDay}
          onChange={(e) => setTimeOfDay(parseFloat(e.target.value))}
          className="slider w-full cursor-pointer"
          aria-label="Time of day"
        />

        <div className="mt-2 grid grid-cols-4 gap-1">
          {timePresets.map(({ label, hour, icon: Icon }) => {
            const active = Math.abs(timeOfDay - hour) < 0.3;
            return (
              <button
                key={label}
                type="button"
                onClick={() => setTimeOfDay(hour)}
                className={`flex flex-col items-center gap-1 rounded-md px-1 py-1.5 text-[11px]
                            font-medium transition-colors ${
                  active
                    ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                    : 'text-slate-500 hover:bg-slate-900/5 dark:text-slate-400 dark:hover:bg-white/5'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="my-3.5 h-px bg-slate-900/[0.07] dark:bg-white/[0.08]" />

      {/* Season and sun. The three days a shadow study is actually run on. */}
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="panel-heading">Season</h3>
          <span className="font-mono text-xs font-medium tabular-nums text-slate-800 dark:text-slate-100">
            {sun.isUp ? `${Math.round(sun.elevation)}° up` : 'below horizon'}
          </span>
        </div>

        <div className="segment">
          {KEY_DAYS.map(({ label, short, day, hint }) => (
            <button
              key={label}
              type="button"
              title={`${label} — ${hint}`}
              onClick={() => setDayOfYear(day)}
              className={`segment-item min-w-0 flex-1 justify-center ${
                dayOfYear === day ? 'segment-item-active' : ''
              }`}
            >
              {short}
            </button>
          ))}
        </div>

        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          <dt className="text-slate-500 dark:text-slate-400">Daylight</dt>
          <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
            {daylight === null ? '—' : `${daylight.toFixed(1)} h`}
          </dd>
          <dt className="text-slate-500 dark:text-slate-400">Shadow length</dt>
          <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
            {sun.isUp ? `${shadowRatio(sun.elevation).toFixed(1)}× height` : '—'}
          </dd>
          <dt className="text-slate-500 dark:text-slate-400">Latitude</dt>
          <dd className="text-right font-medium tabular-nums text-slate-700 dark:text-slate-200">
            {Math.abs(latitude).toFixed(2)}°{latitude >= 0 ? 'N' : 'S'}
          </dd>
        </dl>
      </div>

      <div className="my-3.5 h-px bg-slate-900/[0.07] dark:bg-white/[0.08]" />

      {/* Weather */}
      <div>
        <h3 className="panel-heading mb-2">Weather</h3>
        <div className="segment">
          {weatherOptions.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setWeather(id)}
              className={`segment-item flex-1 justify-center ${
                weather === id ? 'segment-item-active' : ''
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="my-3.5 h-px bg-slate-900/[0.07] dark:bg-white/[0.08]" />

      {/* Traffic rate */}
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="panel-heading">Traffic</h3>
          <span className="font-mono text-sm font-medium tabular-nums text-slate-800 dark:text-slate-100">
            {demand.vehicles} <span className="font-sans text-[11px] font-normal text-slate-500 dark:text-slate-400">vehicles shown</span>
          </span>
        </div>

        <input
          type="range"
          min="0"
          max="3"
          step="0.1"
          value={trafficRate}
          onChange={(e) => setTrafficRate(parseFloat(e.target.value))}
          className="slider w-full cursor-pointer"
          aria-label="Traffic rate"
        />

        <div className="mt-1.5 flex items-baseline justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>
            {trafficRate === 0
              ? 'No traffic'
              : `${trafficRate.toFixed(1)}× modelled demand`}
          </span>
          <span>
            {demand.capped
              ? 'capped'
              : `${demand.occupants.toLocaleString()} people out`}
          </span>
        </div>
      </div>

      <div className="my-3.5 h-px bg-slate-900/[0.07] dark:bg-white/[0.08]" />

      <Switch icon={Map} label="Geo map" hint="Toggle background map" on={showGeoMap} onChange={setShowGeoMap} />

      <Switch
        icon={Mountain} label="Contours" hint="Draw a contour line every five metres of height"
        on={showContours} onChange={setShowContours}
      />

      <Switch
        icon={Leaf} label="High detail" hint="Grass, contact shadows and light shafts. Turn off on a slow computer"
        on={graphics === 'high'} onChange={on => setGraphics(on ? 'high' : 'low')}
      />

      <Switch
        icon={Gauge} label="Congestion" hint="Colour roads by how full they are"
        on={showCongestion} onChange={setShowCongestion}
      />

      {/* Legend: banded, because the thresholds are the point. */}
      {showCongestion && (
        <ul className="mt-2 space-y-1">
          {CONGESTION_BANDS.map(band => (
            <li key={band.label} className="flex items-center gap-2 text-[11px]">
              <span
                className="h-2 w-4 shrink-0 rounded-sm"
                style={{ backgroundColor: band.colour }}
              />
              <span className="text-slate-600 dark:text-slate-400">{band.label}</span>
              <span className="ml-auto tabular-nums text-slate-400 dark:text-slate-500">
                {Math.round(band.from * 100)}%+
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Switch({ icon: Icon, label, hint, on, onChange }: {
  icon: LucideIcon; label: string; hint: string; on: boolean; onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        <Icon className="h-4 w-4 text-slate-400" />
        {label}
      </span>
      <button
        type="button"
        onClick={() => onChange(!on)}
        role="switch"
        aria-checked={on}
        title={hint}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full
                    transition-colors duration-200 focus:outline-none
                    focus-visible:ring-2 focus-visible:ring-sky-400 ${
          on ? 'bg-sky-600 dark:bg-sky-400' : 'bg-slate-300 dark:bg-slate-600'
        }`}
      >
        <span className="sr-only">{hint}</span>
        <span
          className={`pointer-events-none mt-0.5 inline-block h-4 w-4 transform rounded-full
                      bg-white shadow transition duration-200 ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`}
        />
      </button>
    </div>
  );
}
