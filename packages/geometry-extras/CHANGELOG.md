# Changelog - @small-world-machine/geometry-extras

All notable changes to this package will be documented in this file.
This package adheres to [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-22

- **Fixed:** Hardened `FilledPolygon` hole-bridge visibility against intermediate vertices and prior bridges, and enforced consistent outward triangle winding in `Lathe` and `PlatonicSolid`.
- **Fixed:** Added non-finite and degenerate parameter guards across `MarchingCubes`, `MobiusStrip`, `ParametricSurface`, `PoissonDiskSample`, `Supershape`, `TorusKnot`, and `VoronoiCells`.

## [0.1.0] - 2026-11-07

- **Added:** Initial modular release of procedural and exotic geometries.
- **Added:** Procedural surfaces: `Supershape`, `TorusKnot`, `MobiusStrip`, `Lathe`, `PlatonicSolid`, `ParametricSurface`, `FilledPolygon`.
- **Added:** Spatial partitioning and sampling algorithms: 2D/3D `VoronoiCells`, `VoronoiShardGeometry`, `PoissonDiskSample`, and `MarchingCubes` isosurface extraction.
