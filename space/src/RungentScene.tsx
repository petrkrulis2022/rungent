import React from "react";
import {
  ViroARScene,
  ViroAmbientLight,
  ViroAnimations,
  ViroBox,
  ViroMaterials,
  ViroNode,
  ViroSphere,
  ViroText,
} from "@reactvision/react-viro";
import { geoToScene, headingRotationDeg, type LatLng } from "./anchoring";
import type { RungentView } from "./api";

// The web build's hologram look is a custom Three.js ShaderMaterial (fresnel
// rim + scanline). Viro has its own renderer and no raw GLSL surface, so it
// can't cross over. "Constant" lighting is the closest honest equivalent:
// unlit flat emission, which still reads as a projection rather than an object.
ViroMaterials.createMaterials({
  rungent: {
    lightingModel: "Constant",
    diffuseColor: "#19E6C8",
  },
  rungentDark: {
    lightingModel: "Constant",
    diffuseColor: "#0E8C7A",
  },
});

ViroAnimations.registerAnimations({
  bobUp: { properties: { positionY: "+=0.06" }, duration: 650, easing: "EaseInEaseOut" },
  bobDown: { properties: { positionY: "-=0.06" }, duration: 650, easing: "EaseInEaseOut" },
  // Viro supports animation chains at runtime ([["a","b"]]), but its .d.ts
  // only models single animations — hence the cast rather than a reshape.
  bob: [["bobUp", "bobDown"]] as any,
});

/** Roughly human-scaled, built from primitives — the spirit of ProceduralRunner. */
function RungentFigure() {
  return (
    <ViroNode animation={{ name: "bob", run: true, loop: true }}>
      <ViroSphere radius={0.13} position={[0, 1.62, 0]} materials={["rungent"]} />
      <ViroBox length={0.2} width={0.36} height={0.62} position={[0, 1.18, 0]} materials={["rungent"]} />
      <ViroBox length={0.13} width={0.13} height={0.52} position={[-0.26, 1.2, 0]} materials={["rungentDark"]} />
      <ViroBox length={0.13} width={0.13} height={0.52} position={[0.26, 1.2, 0]} materials={["rungentDark"]} />
      <ViroBox length={0.15} width={0.15} height={0.8} position={[-0.11, 0.42, 0]} materials={["rungentDark"]} />
      <ViroBox length={0.15} width={0.15} height={0.8} position={[0.11, 0.42, 0]} materials={["rungentDark"]} />
    </ViroNode>
  );
}

export interface SceneProps {
  hunter: (LatLng & { alt: number | null }) | null;
  rungent: RungentView | null;
  headingDeg: number;
}

export function RungentScene(props: any) {
  const { hunter, rungent, headingDeg } = (props?.sceneNavigator?.viroAppProps ?? {}) as SceneProps;

  const placeable =
    hunter && rungent && rungent.lat !== null && rungent.lng !== null
      ? geoToScene(hunter, { lat: rungent.lat, lng: rungent.lng, alt: rungent.alt })
      : null;

  return (
    <ViroARScene>
      <ViroAmbientLight color="#ffffff" intensity={200} />
      {placeable && (
        // The whole world is rotated by the compass heading so scene-north
        // lines up with true north, exactly as the web build does — rotating
        // the world rather than the camera keeps ARCore's own tracking intact.
        <ViroNode rotation={[0, headingRotationDeg(headingDeg), 0]}>
          <ViroNode position={[placeable.x, placeable.y, placeable.z]}>
            <RungentFigure />
            <ViroText
              text={`${Math.round(placeable.distanceM)}m · ${rungent?.mode ?? "?"}`}
              position={[0, 2.1, 0]}
              scale={[1.4, 1.4, 1.4]}
              style={{ fontSize: 22, color: "#19E6C8", textAlign: "center" }}
            />
          </ViroNode>
        </ViroNode>
      )}
    </ViroARScene>
  );
}
