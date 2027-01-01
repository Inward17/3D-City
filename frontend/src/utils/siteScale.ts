/**
 * How much of a town a project covers.
 *
 * The ground always has the same number of corners, so a ward costs no more to
 * draw than a district: they are only set further apart. Free elevation has a
 * height about every 19 m, so a ward loses little by it.
 */
export type SiteScale = 'district' | 'neighbourhood' | 'ward';

interface Scale {
  label: string;
  /** Half the width of the square brought in from the map, metres. */
  half: number;
  /** The most streets and buildings brought in, the most important first. */
  streets: number;
  buildings: number;
  /** Metres between corners of the drawn ground. */
  sample: number;
  /** Width of the square whose ground is painted: paving, gardens, bare earth. */
  painted: number;
}

export const SITE_SCALES: Record<SiteScale, Scale> = {
  district: { label: 'District', half: 500, streets: 100, buildings: 600, sample: 10, painted: 1600 },
  neighbourhood: { label: 'Neighbourhood', half: 1000, streets: 400, buildings: 5000, sample: 10, painted: 2400 },
  ward: { label: 'Ward', half: 2500, streets: 1500, buildings: 15000, sample: 20, painted: 5600 }
};

export const isSiteScale = (value: unknown): value is SiteScale =>
  typeof value === 'string' && Object.hasOwn(SITE_SCALES, value);
