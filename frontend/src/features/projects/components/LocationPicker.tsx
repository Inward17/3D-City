import { useState } from 'react';
import Map, { Marker, NavigationControl } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapPin } from 'lucide-react';
import { useIsDarkClass } from '../../../hooks/useIsDarkClass';

interface LocationPickerProps {
    lat: number;
    lng: number;
    zoom: number;
    onChange: (lat: number, lng: number, zoom: number) => void;
}

export function LocationPicker({ lat, lng, zoom, onChange }: LocationPickerProps) {
    // A white map in a dark page is the brightest thing on screen.
    const isDark = useIsDarkClass();
    const [viewState, setViewState] = useState({
        longitude: lng,
        latitude: lat,
        zoom: zoom
    });

    return (
        <div className="border border-slate-300 dark:border-slate-600 rounded-lg overflow-hidden h-64 bg-slate-100 dark:bg-slate-800">
            <Map
                {...viewState}
                onMove={evt => setViewState(evt.viewState)}
                onClick={(evt) => onChange(evt.lngLat.lat, evt.lngLat.lng, viewState.zoom)}
                onZoomEnd={(evt) => onChange(viewState.latitude, viewState.longitude, evt.viewState.zoom)}
                mapStyle={`https://basemaps.cartocdn.com/gl/${isDark ? 'dark-matter' : 'positron'}-gl-style/style.json`}
                cursor="crosshair"
            >
                <NavigationControl position="bottom-right" />
                <Marker longitude={lng} latitude={lat} anchor="bottom">
                    <MapPin className="text-sky-500 w-8 h-8 fill-current drop-shadow-md" />
                </Marker>
            </Map>
        </div>
    );
}
