import { cityFromMap } from './osm';

// Laying out a ward takes seconds; here the page stays usable meanwhile.
self.onmessage = ({ data: { ways, site, scale } }) => self.postMessage(cityFromMap(ways, site, scale));
