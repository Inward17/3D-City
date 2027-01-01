import { useEffect, useRef } from 'react';
import { addAfterEffect } from '@react-three/fiber';
import * as THREE from 'three';
import Map, { AttributionControl, MapRef } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCityStore } from '../store/cityStore';
import { BASEMAP } from '../lib/basemap';
import { mapViewFor } from '../lib/mapView';

/**
 * The street map under the city, moving with the scene's camera.
 *
 * A separate element behind a transparent canvas, so it only lines up if the
 * two cameras agree exactly: the same field of view, looking the same way at
 * the same point, from as far off.
 */
export function MapBackground() {
    const latitude = useCityStore(s => s.latitude);
    const longitude = useCityStore(s => s.longitude);
    const map = useRef<MapRef>(null);

    useEffect(() => {
        const follow = () => {
            const { camera, controls } = useCityStore.getState().cameraState;
            const view = map.current?.getMap();
            if (!view || !(camera instanceof THREE.PerspectiveCamera) || !controls) return;
            view.setVerticalFieldOfView(camera.fov);
            view.jumpTo(mapViewFor(
                camera.position, controls.target, camera.fov,
                view.getContainer().clientHeight, { latitude, longitude }
            ));
        };
        // Straight after each frame of the scene, so the two never part.
        return addAfterEffect(follow);
    }, [latitude, longitude]);

    return (
        <div className="pointer-events-none absolute inset-0">
            <Map
                ref={map}
                initialViewState={{ latitude, longitude, zoom: 15 }}
                mapStyle={BASEMAP.streets}
                interactive={false}
                maxPitch={85}
                attributionControl={false}
            >
                {/* Bottom right is under the mini map, and a credit has to be readable. */}
                <AttributionControl position="bottom-left" compact={false} />
            </Map>
        </div>
    );
}
