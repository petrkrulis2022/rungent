import { useEffect } from "react";
import { MapContainer, TileLayer, CircleMarker, Polyline, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";

interface LatLng {
  lat: number;
  lng: number;
}

interface Props {
  route: LatLng[];
  rungent: LatLng;
}

const ll = (p: LatLng): [number, number] => [p.lat, p.lng];

/**
 * A small always-on live map for Scenario 6's spectator HUD — same proven
 * Leaflet/OpenStreetMap approach as the combat views' Minimap.tsx (no API
 * key, works anywhere), but a separate component rather than a reuse: that
 * one is built around a "you" (hunter) position plus an engagement range
 * ring, neither of which exists here — this scenario has only the Rungent
 * itself to show, recentered every update instead of fit-bounds between
 * two parties.
 */
function Follow({ rungent }: { rungent: LatLng }) {
  const map = useMap();
  useEffect(() => {
    map.panTo(ll(rungent), { animate: true });
  }, [map, rungent.lat, rungent.lng]);
  return null;
}

export function SpectatorMinimap({ route, rungent }: Props) {
  if (!rungent || !isFinite(rungent.lat) || !isFinite(rungent.lng)) return null;

  return (
    <div
      style={{
        position: "fixed",
        left: 12,
        bottom: 178,
        zIndex: 25,
        width: 170,
        background: "rgba(7,9,12,0.9)",
        border: "1px solid #1e2b28",
        borderRadius: 10,
        padding: 6,
      }}
    >
      <MapContainer
        center={ll(rungent)}
        zoom={17}
        style={{ height: 140, width: "100%", borderRadius: 6 }}
        attributionControl={false}
        zoomControl={false}
        dragging={false}
        scrollWheelZoom={false}
        doubleClickZoom={false}
        touchZoom={false}
        keyboard={false}
      >
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {route.length > 1 && (
          <Polyline
            positions={route.map((p) => [p.lat, p.lng]) as [number, number][]}
            pathOptions={{ color: "#00E5FF", weight: 2, opacity: 0.55 }}
          />
        )}
        <CircleMarker
          center={ll(rungent)}
          radius={6}
          pathOptions={{ color: "#07090c", fillColor: "#00FF6A", fillOpacity: 1, weight: 2 }}
        />
        <Follow rungent={rungent} />
      </MapContainer>
    </div>
  );
}
