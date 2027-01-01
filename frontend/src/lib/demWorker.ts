import { readDem } from './demFile';
import { setSiteScale } from '../utils/terrain';

// A big survey takes many seconds to unpack; here the page stays usable meanwhile.
self.onmessage = async ({ data: { file, name, site, scale } }) => {
  // A worker has its own copy of everything, the size of the ground included.
  setSiteScale(scale);
  try {
    const patch = await readDem(file, name, site);
    // Handed over, not copied.
    self.postMessage({ patch }, { transfer: [patch.heights.buffer] });
  } catch (error) {
    self.postMessage({ problem: error instanceof Error ? error.message : String(error) });
  }
};
