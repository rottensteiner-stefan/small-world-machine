# Changelog - @small-world-machine/physics-extras

All notable changes to this package will be documented in this file.
This package adheres to [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-22

- **Fixed:** Updated root ancestor transforms before fracturing in `VoronoiFracture` and positioned shards in parent-local space so re-parenting under transformed parents does not double-apply parent transforms while keeping world-space impact impulses accurate.

## [0.1.0] - 2026-11-07

- **Added:** Initial modular release of physics-side extensions for Small World Machine.
- **Added:** Procedural dynamic Voronoi fracture (`VoronoiFracture`) combining Voronoi shard geometry generation with the rigid-body physics engine.
