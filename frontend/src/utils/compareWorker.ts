import { compareScenarios, summarise } from './scenarioCompare';
import { Ground, standOn } from './terrain';

export interface Comparison {
  /** Both plans, as `summarise` takes them: the one compared against, then the one on screen. */
  baseline: Parameters<typeof summarise>;
  variant: Parameters<typeof summarise>;
  ground: Ground;
}

// A ward takes seconds to measure twice; here the page stays usable meanwhile.
self.onmessage = ({ data: { baseline, variant, ground } }: MessageEvent<Comparison>) => {
  standOn(ground);
  self.postMessage(compareScenarios(summarise(...baseline), summarise(...variant)));
};
