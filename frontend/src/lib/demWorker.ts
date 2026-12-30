import { readDem } from './demFile';

// A big survey takes many seconds to unpack; here the page stays usable meanwhile.
self.onmessage = async ({ data: { file, name, site } }) => {
  try {
    self.postMessage({ patch: await readDem(file, name, site) });
  } catch (error) {
    self.postMessage({ problem: error instanceof Error ? error.message : String(error) });
  }
};
