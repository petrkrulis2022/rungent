import { useEffect, useState } from "react";
import type { LatLng } from "@rundown/shared";

/**
 * Scenario 6 tier 2: no 3D engine at all — a stylised Street View Static API
 * still, "cutting between points as it moves" (the spec's own wording; a
 * hard cut, not a crossfade, reads as a surveillance feed rather than
 * software polish). An in-memory cache keyed by a coarse position/heading
 * bucket avoids refetching the same panorama repeatedly as the Rungent
 * drifts within a few meters of where it already has an image.
 */

interface Props {
  apiKey: string;
  rungent: LatLng & { headingDeg: number };
}

const IMG_SIZE = "640x640";
const FOV = 90;
const BUCKET_METERS = 15;
const HEADING_BUCKET_DEG = 15;

const cache = new Map<string, string>();

function bucketKey(lat: number, lng: number, headingDeg: number): string {
  const latB = Math.round((lat * 110540) / BUCKET_METERS);
  const lngB = Math.round((lng * 111320 * Math.cos((lat * Math.PI) / 180)) / BUCKET_METERS);
  const headB = Math.round(headingDeg / HEADING_BUCKET_DEG) * HEADING_BUCKET_DEG;
  return `${latB},${lngB},${headB}`;
}

function buildUrl(lat: number, lng: number, headingDeg: number, apiKey: string): string {
  const params = new URLSearchParams({
    size: IMG_SIZE,
    location: `${lat},${lng}`,
    heading: headingDeg.toFixed(0),
    fov: String(FOV),
    pitch: "0",
    key: apiKey,
  });
  return `https://maps.googleapis.com/maps/api/streetview?${params.toString()}`;
}

export function StreetViewPovScene({ apiKey, rungent }: Props) {
  const [displayedUrl, setDisplayedUrl] = useState<string | null>(null);

  useEffect(() => {
    const key = bucketKey(rungent.lat, rungent.lng, rungent.headingDeg);
    let url = cache.get(key);
    if (!url) {
      url = buildUrl(rungent.lat, rungent.lng, rungent.headingDeg, apiKey);
      cache.set(key, url);
    }
    setDisplayedUrl(url);
  }, [rungent.lat, rungent.lng, rungent.headingDeg, apiKey]);

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1, background: "#000", overflow: "hidden" }}>
      {displayedUrl && (
        <img
          src={displayedUrl}
          alt=""
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            filter: "grayscale(1) contrast(1.4) brightness(0.85) sepia(0.2) hue-rotate(150deg)",
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          bottom: 6,
          right: 10,
          fontSize: 10,
          color: "rgba(255,255,255,0.6)",
          fontFamily: "monospace",
        }}
      >
        © Google — Street View
      </div>
    </div>
  );
}
