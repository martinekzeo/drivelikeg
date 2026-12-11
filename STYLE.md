# DRIVE LIKE G – art direction

**Low-poly, flat-shaded, crafted.** The look is "low graphics, but done well": few polygons with
deliberate, visible facets, clean solid colours, soft lighting and fog, cosy and readable. Think a
friendly indie co-op game, not a realistic sim. Even round things are faceted: a steering wheel is an
octagon, a tyre has 10–14 sides, a tree is a few chunky cones.

## Rules
- **Flat shading everywhere**: `flatShading: true` (or non-indexed geometry with face normals).
  Prefer `MeshLambertMaterial` / `MeshStandardMaterial` (roughness ~0.6–0.9, metalness ~0) with
  **vertex colours** instead of textures. Car paint may have a light clearcoat look
  (`MeshStandardMaterial` roughness 0.35, envMapIntensity ~0.6) but must still be flat shaded.
- **No photo textures.** Allowed: tiny procedural canvas textures for road markings, building window
  grids (emissive at night), signs/text, decals. Use `NearestFilter` only where pixel crispness is
  wanted (signs), otherwise linear + mipmaps.
- **Facet budget**: cylinders 8–14 radial segments, spheres = icosahedron detail 0–1.
  Bevels are single chamfers, not smooth.
- **Palette**: saturated but not neon-garish in daylight; slightly warm sun, cool blue shadows
  (hemisphere ground colour bluish/purple). Night: deep blue/purple sky, warm sodium street lamps
  (orange), cool white headlights, a few neon accents (magenta/cyan) in the city.
- **Lighting**: `HemisphereLight` + one shadow-casting `DirectionalLight` (soft-ish PCF shadow),
  distance `Fog` matched to the sky horizon. Night lights are **emissive meshes / fake light cones /
  lit-window textures**, never many real lights (max: the player's headlight `SpotLight`).
- **Readability first**: road, lane lines, traffic and barriers must read clearly at 250 km/h.
- **Silhouettes**: exaggerate a little (wider wheels, chunkier spoilers, bold lights).

## Performance (MacBook Air M3 base, Chrome, 60 fps at 'medium')
Whole frame: < 300 draw calls, < 700k triangles, no per-frame allocations, instancing/merging for
anything repeated, one shadow map that follows the player.
