import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { DarkModeToggle } from '../../components/DarkModeToggle';
import { SitePlan } from './SitePlan';

const STEPS = [
  {
    title: 'Pick the site',
    body: 'Click the site on the map. Its latitude and longitude set the sun path, the side of the road traffic keeps to, and the ground to fetch.'
  },
  {
    title: 'Fetch the ground',
    body: 'One click loads measured elevation for the site, so slopes, embankments and the fall across every street are the site’s own rather than an invented hill.'
  },
  {
    title: 'Lay it out',
    body: 'Start from a city or campus template, import buildings and streets from OpenStreetMap, or place them yourself. Lay the streets first, then fill the blocks between them.'
  },
  {
    title: 'Make it work',
    body: 'Streets steeper than 8% are flagged with the cut and fill it takes to fix them. Each crossing can run on signals, as a roundabout, as a bridge or as an underpass.'
  },
  {
    title: 'Compare',
    body: 'Save a scenario, fork it, change one thing, and read the difference in travel time, floor area and earthworks side by side.'
  }
];

const MODELS = [
  {
    term: 'Traffic',
    figure: 'User equilibrium',
    body: 'Trips leave each building at the hour you choose. Drivers re-route until nobody can save time by switching, solved by Frank–Wolfe, and a road slows as it fills along the BPR curve. Vehicles on screen follow the car in front, so queues grow back from the stop line.'
  },
  {
    term: 'Junctions',
    figure: '4 styles',
    body: 'Signals, roundabouts, bridges and underpasses. Signals and roundabouts each charge traffic their own kind of delay; a bridge or underpass lets one road pass freely. The lamp you see and the red the drivers obey come from one controller, so they never disagree.'
  },
  {
    term: 'Earthworks',
    figure: '8% max · 1 in 3 banks',
    body: 'A street too steep to drive is regraded on fill to just inside 8%, with embankments at 1 in 3. Cut and fill are reported per street, so a route choice comes with its cost in earth moved.'
  },
  {
    term: 'Sun and shadow',
    figure: 'By date and latitude',
    body: 'The sun sits where it really is for the site, the day and the hour. Check the shortest day of the year, when shadows are longest, before a tower goes up beside a school.'
  },
  {
    term: 'Land',
    figure: 'Floor area per plot',
    body: 'Plots are worked out from the layout: land belongs to the nearest building up to the kerb. Floor area is checked against a zoning code, so moving two buildings apart changes what each can hold.'
  },
  {
    term: 'Weather',
    figure: 'HCM factors',
    body: 'Rain and snow cut road capacity by the Highway Capacity Manual’s adjustment factors, so a junction that copes on a dry evening can be tested on a wet one.'
  },
  {
    term: 'Assistant',
    figure: 'Plain words',
    body: 'Ask for a school by the park, the steepest streets, or how a crossing would do as a roundabout. It works through the same tools you do, and asks before removing anything. Needs your own Claude API key on the local server.'
  }
];

const LIMITS = [
  'The numbers are estimates for comparing options. They do not replace a survey, a traffic count or an engineer’s sign-off.',
  'Free elevation data has about 30 m between samples over India: right for the slope across a site, too coarse for a kerb or a drain.',
  'The zoning rules are a generic code, not your local regulations.',
  'Projects live in this browser’s storage. Clearing site data clears them too.'
];

export function Landing() {
  useEffect(() => { document.title = '3D City Planner'; }, []);

  return (
    <div className="landing min-h-screen bg-[var(--paper)] font-plex text-[var(--ink)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-[var(--ink)] focus:px-3 focus:py-2 focus:text-[var(--paper)]">
        Skip to content
      </a>

      <header className="border-b border-[var(--rule)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link to="/" className="flex items-center gap-2.5 font-display text-[15px] font-semibold tracking-tight" style={{ fontStretch: '112%' }}>
            <Mark />
            3D City Planner
          </Link>
          <nav className="flex items-center gap-1 text-sm sm:gap-2" aria-label="Main">
            <a href="#how" className="hidden rounded px-2.5 py-1.5 text-[var(--muted)] hover:text-[var(--ink)] md:inline">How it works</a>
            <a href="#models" className="hidden rounded px-2.5 py-1.5 text-[var(--muted)] hover:text-[var(--ink)] md:inline">What it models</a>
            <a href="#limits" className="hidden rounded px-2.5 py-1.5 text-[var(--muted)] hover:text-[var(--ink)] md:inline">Limits</a>
            <DarkModeToggle />
            <Link to="/projects" className="landing-btn-quiet">Your projects</Link>
          </nav>
        </div>
      </header>

      <main id="main">
        {/* Hero: the thesis beside a site plan. */}
        <section className="mx-auto grid max-w-6xl gap-10 px-5 pb-16 pt-12 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-center lg:gap-14 lg:pt-20">
          <div className="grid gap-6">
            <p className="font-plexmono text-xs tracking-wide text-[var(--muted)]">18.520° N · 73.857° E · Pune</p>
            <h1 className="font-display text-[clamp(2.4rem,5.6vw,4.1rem)] font-bold leading-[1.02] tracking-[-0.02em]" style={{ fontStretch: '118%', textWrap: 'balance' }}>
              Plan a district on the ground it stands on.
            </h1>
            <p className="max-w-[34rem] text-lg leading-relaxed text-[var(--muted)]">
              Lay out buildings and streets on real terrain, grade the steep ones to a drivable 8%, choose how each junction works, and watch traffic settle into the routes people would actually take.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link to="/create" className="landing-btn">
                Start a project <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link to="/projects" className="landing-btn-quiet">Open your projects</Link>
            </div>
            <p className="text-sm text-[var(--muted)]">No account. Everything runs and saves in your browser.</p>
          </div>

          <figure className="grid gap-3">
            <div className="overflow-hidden rounded-[3px] border border-[var(--ink)] shadow-[6px_6px_0_var(--rule)]">
              <SitePlan className="aspect-[4/3] w-full" />
            </div>
            <figcaption className="flex flex-wrap justify-between gap-x-6 gap-y-1 font-plexmono text-[11px] text-[var(--muted)]">
              <span>Fig. 1 · Illustrative plan. Contours every 2 m, labelled every 10 m.</span>
              <span><span className="mr-1.5 inline-block h-2 w-3 bg-[var(--plan-slow)] align-middle" />Slowing for the signal</span>
            </figcaption>
          </figure>
        </section>

        {/* A process, so the numbers are real information. */}
        <section id="how" className="border-y border-[var(--rule)] bg-[var(--paper-2)]">
          <div className="mx-auto grid max-w-6xl gap-10 px-5 py-16 sm:px-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:py-24">
            <div className="grid content-start gap-4">
              <h2 className="font-display text-3xl font-bold leading-tight tracking-tight sm:text-4xl" style={{ fontStretch: '115%', textWrap: 'balance' }}>
                From a pin on the map to a district that works
              </h2>
              <p className="max-w-sm text-[var(--muted)]">Five steps, in the order a site gets planned. Each one feeds the next: the location sets the ground, the ground sets the grades, the grades set the traffic.</p>
            </div>
            <ol className="grid gap-0">
              {STEPS.map((step, i) => (
                <li key={step.title} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-4 border-t border-[var(--rule)] py-5 first:border-t-0 first:pt-0 last:pb-0">
                  <span className="font-plexmono text-sm text-[var(--accent)]">{String(i + 1).padStart(2, '0')}</span>
                  <div className="grid gap-1.5">
                    <h3 className="font-display text-lg font-semibold" style={{ fontStretch: '110%' }}>{step.title}</h3>
                    <p className="max-w-[60ch] leading-relaxed text-[var(--muted)]">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* A specification sheet: term, figure, description. */}
        <section id="models" className="mx-auto max-w-6xl px-5 py-16 sm:px-8 lg:py-24">
          <div className="mb-10 grid gap-3">
            <h2 className="font-display text-3xl font-bold leading-tight tracking-tight sm:text-4xl" style={{ fontStretch: '115%', textWrap: 'balance' }}>
              What it models, and how
            </h2>
            <p className="max-w-2xl text-[var(--muted)]">Every number in the planner comes from the scene in front of you. Change a building or a junction and the figures that depend on it change with it.</p>
          </div>
          <dl className="border-t-2 border-[var(--ink)]">
            {MODELS.map(m => (
              <div key={m.term} className="grid gap-2 border-b border-[var(--rule)] py-6 md:grid-cols-[minmax(0,3fr)_minmax(0,6fr)] md:gap-8">
                <dt className="grid content-start gap-1">
                  <span className="font-display text-xl font-semibold" style={{ fontStretch: '112%' }}>{m.term}</span>
                  <span className="font-plexmono text-xs text-[var(--accent)]">{m.figure}</span>
                </dt>
                <dd className="max-w-[62ch] leading-relaxed text-[var(--muted)]">{m.body}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* Limits, stated as plainly as the features. */}
        <section id="limits" className="border-y border-[var(--rule)] bg-[var(--paper-2)]">
          <div className="mx-auto grid max-w-6xl gap-8 px-5 py-16 sm:px-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:py-20">
            <h2 className="font-display text-3xl font-bold leading-tight tracking-tight" style={{ fontStretch: '115%', textWrap: 'balance' }}>
              Where its figures stop
            </h2>
            <ul className="grid gap-4">
              {LIMITS.map(limit => (
                <li key={limit} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-3 leading-relaxed">
                  <span className="mt-[0.6em] h-px w-3 bg-[var(--ink)]" aria-hidden="true" />
                  <span className="max-w-[62ch]">{limit}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto grid max-w-6xl gap-6 px-5 py-20 text-center sm:px-8 lg:py-28">
          <h2 className="font-display text-[clamp(2rem,4.5vw,3.2rem)] font-bold leading-tight tracking-tight" style={{ fontStretch: '118%', textWrap: 'balance' }}>
            Start from a template, or from a pin on the map.
          </h2>
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/create" className="landing-btn">
              Start a project <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link to="/projects" className="landing-btn-quiet">Open your projects</Link>
          </div>
        </section>
      </main>

      {/* A drawing's title block, the way every sheet in the trade ends. */}
      <footer className="mx-auto max-w-6xl px-5 pb-10 sm:px-8">
        <dl className="grid grid-cols-2 border border-[var(--ink)] font-plexmono text-[11px] sm:grid-cols-4">
          {[
            ['Project', '3D City Planner'],
            ['Datum', 'WGS 84, local plane'],
            ['Elevation', 'SRTM, about 30 m'],
            ['Map data', '© OpenStreetMap contributors']
          ].map(([k, v], i) => (
            <div key={k} className={`grid gap-1 border-[var(--ink)] p-3 ${i % 2 ? 'border-l' : ''} ${i > 1 ? 'border-t sm:border-t-0' : ''} ${i === 2 ? 'sm:border-l' : ''}`}>
              <dt className="uppercase tracking-[0.1em] text-[var(--muted)]">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </footer>
    </div>
  );
}

/** The app's mark: three blocks of a skyline, as in the favicon. */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="var(--accent)" />
      <rect x="6" y="15" width="5" height="11" rx="1" fill="var(--paper)" />
      <rect x="13.5" y="7" width="5" height="19" rx="1" fill="var(--paper)" />
      <rect x="21" y="11" width="5" height="15" rx="1" fill="var(--paper)" fillOpacity=".75" />
    </svg>
  );
}
