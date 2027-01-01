import { useEffect, useState } from 'react';
import Map, { Marker, NavigationControl } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapPin } from 'lucide-react';
import { useIsDarkClass } from '../../../hooks/useIsDarkClass';
import { BASEMAP } from '../../../lib/basemap';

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

    // Coordinates typed beside the map move the map to them.
    useEffect(() => {
        setViewState(view => Math.hypot(view.latitude - lat, view.longitude - lng) < 0.02
            ? view : { ...view, latitude: lat, longitude: lng });
    }, [lat, lng]);

    return (
        <div className="h-full min-h-[320px] w-full overflow-hidden rounded-lg border border-[var(--rule)]">
            <Map
                {...viewState}
                onMove={evt => setViewState(evt.viewState)}
                onClick={(evt) => {
                    // The map goes round and round; a place is only ever in one of them.
                    const at = evt.lngLat.wrap();
                    onChange(at.lat, at.lng, viewState.zoom);
                }}
                onZoomEnd={(evt) => onChange(lat, lng, evt.viewState.zoom)}
                mapStyle={isDark ? BASEMAP.dark : BASEMAP.streets}
                cursor="crosshair"
            >
                <NavigationControl position="bottom-right" />
                <Marker longitude={lng} latitude={lat} anchor="bottom">
                    <MapPin className="h-9 w-9 fill-sky-600 text-white" />
                </Marker>
            </Map>
        </div>
    );
}
