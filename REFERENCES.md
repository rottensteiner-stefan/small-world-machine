# Sources & References

This document serves to record external sources, algorithms, mathematical derivations, and inspirations that flowed into the development of **small-world-machine**.

## Geometry & Mathematics

### `Rodrigues Quaternion-Vector Rotation`

- **File:** `packages/engine/src/math/Vector3D.ts`
- **Authors/Gurus:** Olinde Rodrigues (1840)
- **Formulas:** $v' = v + 2w(q \times v) + 2(q \times (q \times v))$
- **Usage:** Computes 3D vector rotation by unit quaternion with 15 multiplications and 12 additions, saving 40% of floating-point operations compared to full 4D Hamilton expansion ($q \cdot p \cdot q^*$) with zero memory allocations.

### `Perlin Smootherstep Polynomial`

- **File:** `packages/engine/src/math/MathUtils.ts`
- **Authors/Gurus:** Ken Perlin (2002, *Improving Noise*)
- **Formulas:** $S_2(t) = 6t^5 - 15t^4 + 10t^3$
- **Usage:** Quintic Hermite interpolation with zero 1st and 2nd derivatives at endpoints ($C^2$ continuity), preventing acceleration discontinuities in camera movements, transitions, and shader blending.

### `Jim Arvo Branchless AABB Transformation`

- **File:** `packages/engine/src/math/BoundingBox.ts`, `packages/engine/src/core/SkinnedMesh.ts`
- **Authors/Gurus:** James Arvo (1990, *Transforming Axis-Aligned Bounding Boxes*, Graphics Gems I, Academic Press, pp. 548–550)
- **Formulas:**
  - Transformed center: $C' = M \cdot C$
  - Transformed extent: $E'_i = \sum_{j=1}^3 |M_{ij}| E_j$
- **Usage:** Computes the exact tight bounding box enclosing a transformed axis-aligned bounding box directly in center-extent form without testing 8 corners or branching on matrix signs ($8\times$ faster bounds updates on skinned meshes and hierarchical nodes).

### `Affine 4x4 Matrix Multiplication (multiplyAffine)`

- **File:** `packages/engine/src/math/Matrix4.ts`, `packages/engine/src/core/Object3D.ts`
- **Usage:** Exploits the invariant that rigid/affine scene graph transformation matrices have a canonical last row $[0, 0, 0, 1]$. Reduces matrix composition cost from 64 multiplications and 48 additions down to 36 multiplications and 27 additions (a 44% reduction in floating-point operations across all world-matrix cascades).

### `Rigid Normal Matrix Fast-Path`

- **File:** `packages/engine/src/math/Matrix3.ts`
- **Formulas:** For orthogonal rotation $R \in SO(3)$, $R^{-1} = R^T \implies (R^{-1})^T = R$.
- **Usage:** Detects unit-scaled transformations by verifying column magnitudes $|c_i - 1| < 10^{-4}$. Unscaled meshes and character skeleton bones directly assign the 9 rotation floats, completely bypassing 27 multiplications and the $3\times 3$ determinant division.

### `Gear`

- **File:** `packages/engine/src/geometry/Gear.ts`
- **Source:** [Rechneronline - Zahnrad berechnen](https://rechneronline.de/pi/zahnrad.php)
- **Usage:** The underlying formulas for generating isometric trapezoidal teeth, pitch circles, and radii for the 3D gear were taken from this tool and adapted.

### `HollowCylinder` (Hohlzylinder / Cylindrical Shell)

- **File:** `packages/engine/src/geometry/HollowCylinder.ts`
- **Source:** [Rechneronline - Hohlzylinder berechnen](https://rechneronline.de/pi/hohlzylinder.php)
- **Formulas:**
  - Wall thickness: $b = r_1 - r_2$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi(r_1^2 - r_2^2)h$
  - Lateral surface area (outer + inner): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot 2\pi(r_1 + r_2)h$
  - Total surface area: $A = 2\pi(r_1 + r_2)(r_1 - r_2 + h)$ (for closed cylinder)
- **Usage:** Provides exact procedural mesh generation for hollow cylinders / pipes with distinct normal vectors across the outer wall, inner wall, top annular cap, bottom annular cap, and sector cut planes. Includes closed-form geometric property calculations ($V$, $M$, $A$, $b$).

### `Barrel` (Fass / Keplersches Fass)

- **File:** `packages/engine/src/geometry/Barrel.ts`
- **Authors/Gurus:** Johannes Kepler (1615, *Nova Stereometria Doliorum Vinariorum*)
- **Source:** [Rechneronline - Fass berechnen](https://rechneronline.de/pi/fass.php)
- **Formulas:**
  - Kepler's barrel volume formula: $V \approx \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{\pi \cdot h}{3} \left(2R^2 + \frac{r_{\text{top}}^2 + r_{\text{bottom}}^2}{2}\right)$
  - Space diagonal: $d = \sqrt{h^2 + 4r^2}$
  - Parabolic bulging radius profile: $r(y) = R - (R - r) \cdot \left(\frac{2y}{h}\right)^2$
- **Usage:** Procedural geometry for barrels, casks, kegs, and bulging containers with analytic surface normal derivations along the parabolic profile and crisp planar circular caps. Includes exact geometric calculations ($V$, $d$, $r(y)$).

### `TruncatedCone` (Kegelstumpf / Conical Frustum)

- **File:** `packages/engine/src/geometry/TruncatedCone.ts`
- **Source:** [Rechneronline - Kegelstumpf berechnen](https://rechneronline.de/pi/kegelstumpf.php)
- **Formulas:**
  - Slant height (Mantellinie): $s = \sqrt{(r_1 - r_2)^2 + h^2}$
  - Lateral surface area (Mantelfläche): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi(r_1 + r_2)s$
  - Total surface area: $A = M + \pi r_1^2 + \pi r_2^2$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{\pi h}{3}(r_1^2 + r_1 r_2 + r_2^2)$
- **Usage:** Procedural truncated cone geometry with mathematically exact surface normal slopes along the mantle, planar circular caps, and closed-form analytical geometric calculations.

### `CutCylinder` (Zylinderabschnitt / Oblique Cut Cylinder)

- **File:** `packages/engine/src/geometry/CutCylinder.ts`
- **Source:** [Rechneronline - Zylinderabschnitt berechnen](https://rechneronline.de/pi/zylinderabschnitt.php)
- **Formulas:**
  - Semi-major axis of elliptical top: $a = \sqrt{r^2 + \left(\frac{h_2 - h_1}{2}\right)^2}$
  - Cut angle: $\alpha = \arctan\left(\frac{h_2 - h_1}{2r}\right)$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi r^2 \frac{h_1 + h_2}{2}$
  - Lateral surface area (Mantelfläche): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi r (h_1 + h_2)$
  - Total surface area: $A = \pi r (r + a + h_1 + h_2)$ (Base circle + Top ellipse + Mantle)
- **Usage:** Procedural cylinder sliced obliquely by an inclined cutting plane, creating an elliptical top face with distinct normals and exact geometric analysis methods.

### `PointedPillar` (Spitze Säule / Frustum Column with Conical Roof Tip)

- **File:** `packages/engine/src/geometry/PointedPillar.ts`
- **Source:** [Rechneronline - Spitze Säule berechnen](https://rechneronline.de/pi/spitze-saeule.php)
- **Formulas:**
  - Column slant height: $s_1 = \sqrt{(a - b)^2 + h_1^2}$
  - Tip slant height: $s_2 = \sqrt{b^2 + h_2^2}$
  - Lateral surface area (Mantelfläche): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi \left((a + b)s_1 + b s_2\right)$
  - Base area: $A_{\text{base}} = \pi a^2$
  - Total surface area: $A = \pi a^2 + M$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{\pi}{3} \left(h_1(a^2 + ab + b^2) + b^2 h_2\right)$
- **Usage:** Procedural architectural columns and obelisks consisting of a tapered shaft topped by a conical roof/tip with split normals across the transition ridge for crisp shading.

### `SphericalTriangleSector` (Kugeldreieck-Sektor / Spherical Triangle Wedge)

- **File:** `packages/engine/src/geometry/SphericalTriangleSector.ts`
- **Source:** [Rechneronline - Kugeldreieck-Sektor berechnen](https://rechneronline.de/pi/kugeldreiecksektor.php)
- **Formulas:**
  - Base equatorial arc length: $a = \alpha \cdot r$
  - Curved spherical triangle surface area: $S = \alpha \cdot r^2$
  - Planar bounding area (two meridian quarter circles + equator sector): $A_{\text{planar}} = \frac{\pi + \alpha}{2} r^2$
  - Total surface area: $A = \frac{3\alpha + \pi}{2} r^2$
  - Volume: $V = \frac{\alpha \cdot r^3}{3}$
- **Usage:** Procedural spherical triangle pyramid wedge geometry extending from the north pole to the equator, featuring separate normals for curved and planar faces.

### `SphericalCap` (Kugelsegment / Kugelkappe / Spherical Dome)

- **File:** `packages/engine/src/geometry/SphericalCap.ts`
- **Source:** [Rechneronline - Kugelsegment berechnen](https://rechneronline.de/pi/kugelsegment.php)
- **Formulas:**
  - Base radius: $a = \sqrt{h(2r - h)}$
  - Curved dome surface area (Kappenmantel): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot 2\pi r h$
  - Base circular area: $A_{\text{base}} = \pi a^2 = \pi h(2r - h)$
  - Total surface area: $A = M + A_{\text{base}} = \pi h(4r - h)$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{\pi h^2}{3}(3r - h)$
- **Usage:** Procedural spherical dome and segment geometry sliced at height $h$ from the apex of a sphere of radius $r$, with analytical surface normal calculations and closed planar circular base.

### `Arch` (Bogen / Rundbogen / Roman Bridge Arch)

- **File:** `packages/engine/src/geometry/Arch.ts`
- **Source:** [Rechneronline - Bogen berechnen](https://rechneronline.de/pi/bogen.php)
- **Formulas:**
  - Front/back face area: $A_{\text{face}} = h l - \frac{\pi r^2}{2}$
  - Intrados (vault tunnel ceiling) area: $A_{\text{intrados}} = \pi r t$
  - Outer boundary area: $A_{\text{outer}} = 2t(l + h - r)$
  - Total surface area: $A = 2\left(h l - \frac{\pi r^2}{2}\right) + \pi r t + 2t(l + h - r)$
  - Volume: $V = \left(h l - \frac{\pi r^2}{2}\right) t$
- **Usage:** Procedural Roman masonry arch block with a semicircular vault tunnel carved out, watertight triangulated front/back faces, and inward-facing normals along the curved intrados ceiling.

### `Annulus` (Kreisring / Planar Flat Circular Ring)

- **File:** `packages/engine/src/geometry/Annulus.ts`
- **Source:** [Rechneronline - Kreisring berechnen](https://rechneronline.de/pi/kreisring.php)
- **Formulas:**
  - Ring width / wall thickness: $b = R - r$
  - Median radius: $r_{\text{med}} = \frac{R + r}{2}$
  - Tangent chord length: $l = 2\sqrt{R^2 - r^2}$
  - Perimeter: $U = \frac{\theta_{\text{len}}}{2\pi} \cdot 2\pi (R + r)$
  - Area: $A = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi(R^2 - r^2) = \pi b(2r + b) = 2\pi b r_{\text{med}}$
- **Usage:** Planar 2D circular ring lying in the X-Z plane with normal $(0, 1, 0)$ and concentric UV coordinates, suitable for ground decals, disc rings, and planar halo effects.

### `OpenFrame` (Offener Rahmen / U-Profile)

- **File:** `packages/engine/src/geometry/OpenFrame.ts`
- **Source:** [Rechneronline - Offener Rahmen berechnen](https://rechneronline.de/pi/offener-rahmen.php)
- **Formulas:**
  - Outer width $a$, Inner width $b = a - 2c$
  - Outer height $h$, Inner height $i = h - c$
  - Wall/beam thickness $c$
  - Perimeter: $u = 2a + 4h - 4c = a + b + 2c + 2h + 2i$
  - Cross-sectional area: $A = c(2h + b) = c(2h + a - 2c) = 2ch + cb$
  - 3D Volume: $V = A \cdot t$
  - 3D Total surface area: $A_{\text{total}} = 2A + u \cdot t$
- **Usage:** Procedural U-shaped profile geometry that can render either as a 2D planar polygon in the X-Z plane or as a solid 3D extruded channel/beam with distinct outward-facing normals and closed-form analytical geometric calculations.

### `LShape` (L-Form / Winkelprofil / Angle Profile)

- **File:** `packages/engine/src/geometry/LShape.ts`
- **Source:** [Rechneronline - L-Form berechnen](https://rechneronline.de/pi/L-form.php)
- **Formulas:**
  - Outer sides $a, b$, Wall thickness $c$
  - Inner sides: $a' = a - c$, $b' = b - c$
  - Perimeter: $u = 2(a + b)$
  - Cross-sectional area: $A = c(a + b - c) = ac + b'c$
  - 3D Volume: $V = A \cdot t$
  - 3D Total surface area: $A_{\text{total}} = 2A + u \cdot t$
- **Usage:** Procedural L-beam angle profile geometry supporting both 2D planar rendering and 3D prism extrusion with exact normal vectors across all inner and outer facets and analytical geometric methods.

### `Rhombus` (Raute / Gleichseitiges Viereck / Diamond)

- **File:** `packages/engine/src/geometry/Rhombus.ts`
- **Source:** [Rechneronline - Raute berechnen](https://rechneronline.de/pi/raute.php)
- **Formulas:**
  - Side length $a$, Acute angle $\alpha$
  - Diagonals: $e = 2a \cos(\alpha / 2)$, $f = 2a \sin(\alpha / 2)$
  - Incircle radius: $r_i = \frac{a \sin \alpha}{2} = \frac{e f}{4a}$
  - Height: $h = a \sin \alpha = \frac{e f}{2a}$
  - Perimeter: $u = 4a = 2\sqrt{e^2 + f^2}$
  - Area: $A = a^2 \sin \alpha = \frac{e \cdot f}{2} = a \cdot h$
  - 3D Volume: $V = A \cdot t$
  - 3D Total surface area: $A_{\text{total}} = 2A + u \cdot t$
- **Usage:** Procedural equilateral rhombus / diamond geometry aligned along its diagonals $e$ and $f$, with support for 2D plane rendering and 3D extruded prism geometry.

### `TriStar` (Dreistern / 3-Pointed Star / Concave Hexagon)

- **File:** `packages/engine/src/geometry/TriStar.ts`
- **Source:** [Rechneronline - Dreistern berechnen](https://rechneronline.de/pi/dreistern.php)
- **Formulas:**
  - Arm edge length $a$, Inner apex angle $\alpha$
  - Outer angle: $\beta = 120^\circ + \alpha = \frac{2\pi}{3} + \alpha$
  - Arm base width: $b = \sqrt{2a^2(1 - \cos \alpha)} = 2a \sin(\alpha / 2)$
  - Arm height: $i = \sqrt{\frac{4a^2 - b^2}{4}} = a \cos(\alpha / 2)$
  - Tip distance / chord length: $l = \sqrt{2a^2(1 - \cos \beta)}$
  - Total height: $h = \frac{\sqrt{3}}{2} l$
  - Outer tip circumradius: $R = \frac{l}{\sqrt{3}} = a \cos(\alpha / 2) + \frac{a}{\sqrt{3}} \sin(\alpha / 2)$
  - Inner notch radius: $r_{\text{in}} = \frac{b}{\sqrt{3}} = \frac{2a}{\sqrt{3}} \sin(\alpha / 2)$
  - Perimeter: $u = 6a$
  - Area: $A = \frac{3}{2} i b + \frac{\sqrt{3}}{4} b^2$
  - 3D Volume: $V = A \cdot t$
  - 3D Total surface area: $A_{\text{total}} = 2A + u \cdot t$
- **Usage:** Procedural 3-pointed star geometry (concave equilateral hexagon for $\alpha < 60^\circ$) formed by 3 isosceles triangular arms on a central equilateral triangle, with exact analytical methods and 2D/3D meshing.

### `CylindricalArch` (Zylinderbogen / Rohrbogen / Curved Pipe Elbow)

- **File:** `packages/engine/src/geometry/CylindricalArch.ts`
- **Source:** [Rechneronline - Zylinderbogen berechnen](https://rechneronline.de/pi/zylinderbogen.php)
- **Formulas:**
  - Pipe radius $r$, Inner bend radius $a$
  - Major torus radius: $R = a + r$
  - Sweep angle: $\theta_{\text{arc}}$ (default $\pi / 2 = 90^\circ$ for perpendicular pipe connection)
  - Mantle lateral surface area: $M = 2\pi \cdot \theta_{\text{arc}} (a + r) r = \pi^2 (a + r) r$ (for $90^\circ$)
  - Total surface area: $A = M + 2\pi r^2 = \pi^2 (a + r) r + 2\pi r^2$ (with circular end caps)
  - Volume: $V = \pi \cdot \theta_{\text{arc}} (a + r) r^2 = \frac{1}{2} \pi^2 (a + r) r^2$ (for $90^\circ$)
  - Surface-to-volume ratio: $A / V$
- **Usage:** Procedural quarter-torus cylindrical elbow pipe geometry for smoothly joining perpendicular pipes, with analytical surface normal calculations and closed planar circular caps.

### `Cone` (Kegel / Circular Cone)

- **File:** `packages/engine/src/geometry/Cone.ts`
- **Source:** [Rechneronline - Kegel berechnen](https://rechneronline.de/pi/kegel.php)
- **Formulas:**
  - Base radius $r$, Height $h$
  - Slant height (Mantellinie): $m = \sqrt{h^2 + r^2}$
  - Lateral surface area (Mantelfläche): $M = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi r m$
  - Base area: $A_{\text{base}} = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi r^2$
  - Total surface area: $A = M + A_{\text{base}} = \pi r (r + m)$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{1}{3} \pi r^2 h$
  - Apex angle (Öffnungswinkel): $\alpha = 2 \arcsin(r / m)$
  - Base angle (Basiswinkel): $\beta = \frac{\pi - \alpha}{2} = \arctan(h / r)$
  - Surface-to-volume ratio: $A / V$
- **Usage:** Standard circular cone geometry with analytical geometric helper methods for all slant, surface, volume, and angular properties.

### `HollowTruncatedCone` (Hohlkegelstumpf / Truncated Hollow Cone)

- **File:** `packages/engine/src/geometry/HollowTruncatedCone.ts`
- **Source:** [Rechneronline - Hohlkegelstumpf berechnen](https://rechneronline.de/pi/hohlkegelstumpf.php)
- **Formulas:**
  - Outer base radius $R$, Outer top radius $r$
  - Inner base radius $S$, Inner top radius $s$
  - Height $h$, Wall thickness $d = R - S = r - s$
  - Outer slant height: $m_{\text{outer}} = \sqrt{(R - r)^2 + h^2}$
  - Inner slant height: $m_{\text{inner}} = \sqrt{(S - s)^2 + h^2}$
  - Outer lateral area: $M_{\text{outer}} = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi (R + r) m_{\text{outer}}$
  - Inner lateral area: $M_{\text{inner}} = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi (S + s) m_{\text{inner}}$
  - Bottom annular cap area: $A_{\text{bottom}} = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi (R^2 - S^2)$
  - Top annular cap area: $A_{\text{top}} = \frac{\theta_{\text{len}}}{2\pi} \cdot \pi (r^2 - s^2)$
  - Total surface area: $A = M_{\text{outer}} + M_{\text{inner}} + A_{\text{bottom}} + A_{\text{top}}$
  - Volume: $V = \frac{\theta_{\text{len}}}{2\pi} \cdot \frac{\pi h}{3} (R^2 + R r + r^2 - S^2 - S s - s^2)$
  - Surface-to-volume ratio: $A / V$
- **Usage:** Procedural hollow conical frustum / reducer geometry with distinct normals across outer mantle, inner mantle, top annular cap, and bottom annular cap.

### `Capsule` (Kapsel / Spherocylinder)

- **File:** `packages/engine/src/geometry/Capsule.ts`
- **Source:** [Rechneronline - Kapsel berechnen](https://rechneronline.de/pi/kapsel.php)
- **Formulas:**
  - Sphere radius $r$, Cylinder height $h$
  - Total capsule length: $l = h + 2r$
  - Lateral cylinder area: $A_{\text{cyl}} = 2\pi r h$
  - Combined hemispherical caps area: $A_{\text{caps}} = 4\pi r^2$
  - Total surface area: $A = 2\pi r (2r + h) = 4\pi r^2 + 2\pi r h$
  - Volume: $V = \pi r^2 (\frac{4}{3}r + h) = \frac{4}{3}\pi r^3 + \pi r^2 h$
  - Surface-to-volume ratio: $A / V$
- **Usage:** Procedural spherocylinder capsule geometry combining a cylindrical center with hemispherical end caps and exact analytical surface and volume methods.


### Matrix and Quaternion Derivations (General Reference)

- **File:** Mainly affects `packages/engine/src/math/Matrix4.ts`, `packages/engine/src/math/Quaternion.ts`, `packages/engine/src/math/Matrix3.ts` as well as cameras/projections.
- **Source:** [Mathematische Grundlagen der 3D-Grafik (David Nadlinger, 2008/2009)](https://klickverbot.at/science/3d-mathematics/3d-mathematics.pdf)
- **Usage:** An excellent and compact German summary of the underlying 3D mathematics. Contains derivations for rotations (avoiding gimbal lock via quaternions), view matrix, and projection matrix (incl. frustum and clipping). Serves as a general reference for the engine's math, since `small-world-machine` uses the OpenGL convention (right-handed system, column vectors) as described there.

### Introduction to 3D Graphics and Rendering Pipeline (David Scherfgen)

- **File:** Affects the general architecture of the engine (e.g., lighting, shaders, geometry buffers, cameras).
- **Source:** [Einführung in die 3D-Grafik (David Scherfgen)](https://www.david-scherfgen.de/downloads/neues-buch-kapitel-3d-grafik.pdf)
- **Usage:** This book chapter provides a phenomenal overview of the entire rendering pipeline (from vector to pixel on the screen). It details topics such as the Phong lighting model (Ambient, Diffuse, Specular), shading types (Flat, Gouraud, Phong), texturing (MIP-mapping, Anti-Aliasing), and the Z-Buffer. **Note:** In contrast to `small-world-machine` (OpenGL convention), this script primarily uses the Direct3D convention (left-handed coordinate system, row vectors).

### Fast, Minimum Storage Ray/Triangle Intersection (Möller-Trumbore)

- **File:** `packages/engine/src/physix/Raycaster.ts`
- **Authors/Gurus:** Tomas Möller and Ben Trumbore (1997)
- **Source:** [Fast, Minimum Storage Ray-Triangle Intersection](https://cadxfem.org/inf/Fast%20MinimumStorage%20RayTriangle%20Intersection.pdf)
- **Usage:** This is the mathematical gold standard for ray-triangle intersection testing without requiring precomputed plane equations. Used in the `Raycaster` to provide mathematically exact, pixel-perfect polygon picking of 3D objects, directly against their `GeometryDataInterface` vertices after accelerating the queries with `Octree` AABB bounding box checks.

### Octree Spatial Partitioning

- **File:** `packages/engine/src/core/culling/Octree.ts`
- **Authors/Gurus:** Donald Meagher (1980)
- **Source:** [Octree Encoding: A New Solid Representation for Computer Graphics](https://rpi.edu/)
- **Usage:** Used as the fundamental spatial acceleration structure for the engine. It recursively divides 3D space into eight octants, allowing collision detection, frustum culling, and raycasting (picking) to operate in $O(\log n)$ time instead of $O(n)$, drastically improving performance in scenes with many objects.

### `AxesHelper` (3D Cartesian Coordinate System Visualization)

- **File:** `packages/engine/src/core/helpers/AxesHelper.ts`
- **Source:** Standard Computer Graphics RGB Coordinate Convention ($+X$ = Red, $+Y$ = Green, $+Z$ = Blue) and OpenGL Right-Handed System.
- **Usage:** Visualizes local and world coordinate systems using neon unlit cylinder shafts, cone arrowheads, and camera-facing billboarded text labels (`Sprite` + `TextTexture`). Integrated into `GadgetInspector` to visually track scene origin and animated bone transforms in real time.

### Gielis Superformula (Supershapes)

- **File:** `packages/geometry-extras/src/Supershape.ts`
- **Authors/Gurus:** Johan Gielis (2003), generalizing Gabriel Lamé's superellipse (1818)
- **Source:** [Gielis: "A generic geometric transformation that unifies a wide range of natural and abstract shapes" (American Journal of Botany, 2003)](https://bsapubs.onlinelibrary.wiley.com/doi/10.3732/ajb.90.3.333)
- **Formulas:**
  - $r(\theta) = \left( \left|\frac{\cos(m\theta/4)}{a}\right|^{n_2} + \left|\frac{\sin(m\theta/4)}{b}\right|^{n_3} \right)^{-1/n_1}$
  - 3D supershape surface combines two independent profiles $r_1(\theta)$ (longitude) and $r_2(\phi)$ (latitude): $x = r_1 \cos\theta \cdot r_2 \cos\phi$, $y = r_2 \sin\phi$, $z = r_1 \sin\theta \cdot r_2 \cos\phi$.
- **Usage:** Drives the exotic `Supershape` geometry in the `@small-world-machine/geometry-extras` package. A single closed-form formula, parametrized by two independent superformula profiles, produces a huge family of closed surfaces (spheres, starfish, gemstones, organic blobs) without any bespoke per-shape code.

### (p,q) Torus Knot Parametrization

- **File:** `packages/geometry-extras/src/TorusKnot.ts`
- **Source:** Standard parametric torus knot curve, $x(u) = R(2+\cos(\frac{q}{p}u))\frac{\cos u}{2}$, $y(u) = R\sin(\frac{q}{p}u)\frac{1}{2}$, $z(u) = R(2+\cos(\frac{q}{p}u))\frac{\sin u}{2}$ for $u \in [0, 2\pi p]$; well known from knot theory and widely used as a graphics primitive (e.g. three.js `TorusKnotGeometry`).
- **Usage:** `TorusKnot.generateGeometryData()` sweeps a circular tube cross-section along this curve. The per-vertex normal/binormal frame is built by projecting a fixed reference "up" vector against the curve tangent (Gram-Schmidt orthogonalization), swapping to a secondary reference near the singular case where the tangent is (almost) parallel to it — a cheaper, seam-free alternative to a full parallel-transport Frenet frame for a closed periodic curve.

### Möbius Strip Parametrization

- **File:** `packages/geometry-extras/src/MobiusStrip.ts`
- **Source:** Standard Möbius strip surface parametrization, $x(u,v) = (R + v\cos(u/2))\cos(u)$, $y(u,v) = v\sin(u/2)$, $z(u,v) = (R + v\cos(u/2))\sin(u)$ for $u \in [0, 2\pi]$, $v \in [-w/2, w/2]$ — the canonical single-half-twist non-orientable surface (August Möbius & Johann Listing, 1858).
- **Usage:** `MobiusStrip` renders the surface as an open strip mesh (first and last ring are never explicitly welded together) instead of a closed loop, since the two boundary rings only coincide in space after an implicit $v \to -v$ flip. This keeps the discrete mesh orientable and consistently shadeable (`computeNormals()` works unmodified), rather than needing double-sided rendering to fake a globally consistent normal field that a true non-orientable surface cannot have. A `twists` option generalizes the exponent to $n \cdot u/2$, allowing higher odd (Möbius-like) or even (simple twisted band) variants.

### 3D Voronoi Diagram via Half-Space Intersection

- **File:** `packages/geometry-extras/src/VoronoiCells.ts`
- **Authors/Gurus:** Georgy Voronoy (1908); polygon clipping technique after Ivan Sutherland & Gary Hodgman (1974)
- **Source:** Standard computational-geometry construction: a Voronoi cell for seed $S$ is the intersection of half-spaces $\{v : \|v - S\| \le \|v - O\|\}$ over every other seed $O$, each half-space bounded by the perpendicular bisector plane of $S$ and $O$.
- **Usage:** `VoronoiCells` builds each seed's cell by starting from a bounding box and iteratively clipping it against every other seed's bisector plane, using a 3D extension of Sutherland-Hodgman polygon clipping: each clipped face contributes exactly one new edge lying on the cutting plane, and these edges are chained into a new "cap" face closing the cut. A `cellPadding` option shrinks each finished cell towards its own centroid, opening visible gaps between cells for a "shattered crystal" look instead of a seamless tessellation. Candidates are clipped nearest-seed-first with an early skip once a plane is provably further away than the cell's current furthest vertex (`maxDistanceFromPoint` in the same file), avoiding the dominant per-clip cost for neighbors that can no longer affect the cell -- a pragmatic substitute for a full spatial index (k-d-tree/grid) at the point counts this package targets (tens to a few hundred).

### Power Diagram / Additively Weighted (Laguerre-)Voronoi Diagram

- **File:** `packages/geometry-extras/src/VoronoiCells.ts` (`computeCellFaces`)
- **Authors/Gurus:** Edmond Laguerre (1880s); Voronoi/power-diagram formalization is standard in computational geometry literature (e.g. Aurenhammer 1987)
- **Source:** Standard power-distance construction: the bisector between weighted seeds $(S, r_S)$ and $(O, r_O)$ is the plane where $\|v-S\|^2 - r_S^2 = \|v-O\|^2 - r_O^2$, which reduces to the ordinary bisector plane shifted along $\widehat{O-S}$ by $\frac{r_S^2 - r_O^2}{2\|O-S\|}$.
- **Usage:** `VoronoiCellsOptions.weights` lets a seed claim more or less space than a plain Voronoi diagram would give it, by shifting each bisector plane's `planePoint` by this derived offset instead of using the exact midpoint. Reduces to plain Voronoi when all weights are equal. The classical basis for foam/bubble-like structures (unequal cell sizes) instead of the roughly-equal cells a plain Voronoi diagram produces.

### Lloyd Relaxation (Centroidal Voronoi Tessellation)

- **File:** `packages/geometry-extras/src/VoronoiCells.ts` (`relaxPoints`)
- **Authors/Gurus:** Stuart P. Lloyd (1957/1982)
- **Source:** [Lloyd: "Least Squares Quantization in PCM" (IEEE Transactions on Information Theory, 1982; written 1957)](https://ieeexplore.ieee.org/document/1056489)
- **Usage:** `relaxPoints()` (and `VoronoiCellsOptions.relaxationIterations`) repeatedly moves each seed point to its own cell's centroid for a few rounds, converging towards a centroidal Voronoi tessellation. Evens out cell sizes that would otherwise come from pure random point placement (small slivers next to oversized cells), without changing the underlying cell-construction algorithm.

### Fast Poisson Disk Sampling in Arbitrary Dimensions

- **File:** `packages/geometry-extras/src/PoissonDiskSample.ts`
- **Authors/Gurus:** Robert Bridson (2007)
- **Source:** [Bridson: "Fast Poisson Disk Sampling in Arbitrary Dimensions" (SIGGRAPH 2007 Sketches)](https://www.cs.ubc.ca/~rbridson/docs/bridson-siggraph07-poissondisk.pdf)
- **Usage:** `poissonDiskSample()` generates seed points with a guaranteed minimum pairwise distance (via a grid-accelerated dart-throwing process around each newly placed point), instead of the clustering that plain uniform-random point placement produces. Intended as an alternative `VoronoiCellsOptions.points` source for a more evenly spaced "crystal shatter" look.

### Marching Tetrahedra (Scalar Field Isosurface Extraction)

- **File:** `packages/geometry-extras/src/MarchingCubes.ts`
- **Authors/Gurus:** William E. Lorensen & Harvey E. Cline (1987), originators of the Marching Cubes family
- **Source:** [Lorensen & Cline: "Marching Cubes: A High Resolution 3D Surface Construction Algorithm" (SIGGRAPH 1987)](https://dl.acm.org/doi/10.1145/37401.37422)
- **Usage:** `MarchingCubes` polygonises an arbitrary 3D scalar field (e.g. the bundled `metaballField()` helper) by splitting each grid cube into 6 tetrahedra (standard decomposition along the main diagonal) instead of using the classic algorithm's 256-case cube edge/triangle lookup tables. Each tetrahedron only has 16 simple inside/outside corner combinations (0, 1, or 2 output triangles), which is both immune to the classic algorithm's ambiguous-face hole artifacts and small enough to implement generically (with per-triangle auto-orientation against the local inside-to-outside direction) rather than transcribing the large, error-prone reference table from memory.

### Surface of Revolution (Lathe Geometry)

- **File:** `packages/geometry-extras/src/Lathe.ts`
- **Authors/Gurus:** Standard constructive solid geometry technique; the fixture modelling operation dates back to manual lathe turning.
- **Source:** Parametrization of a rotational surface as $P(u,v) = (r(v)\cos u,\ y(v),\ r(v)\sin u)$; widely available in geometry libraries (e.g. three.js `LatheGeometry`).
- **Usage:** `Lathe` revolves a user-supplied radius×height profile around the Y axis into a vase/bottle/goblet-shaped indexed mesh. A closed ring reuses the first revolution column to avoid a UV seam and back-facing wrap edge; a partial arc keeps distinct boundary columns. The profile must be strictly monotonic in height to avoid self-intersecting rings.

### Platonic Solids via Polar Duality (Dodecahedron Construction)

- **File:** `packages/geometry-extras/src/PlatonicSolid.ts`
- **Authors/Gurus:** Classical geometry (regular convex polyhedra, Euclid's "Elements" Book XIII); polar/dual polyhedron construction.
- **Source:** A regular dodecahedron is the polar dual of a regular icosahedron: each dual vertex is the normalized centroid of an icosahedron face, dual edges join faces sharing an edge, and dual faces are the cyclically ordered stars of the original vertices.
- **Usage:** `PlatonicSolid` generates tetrahedron/octahedron/icosahedron from canonical coordinates and derives the dodecahedron by the verified polar-dual construction above (V=20, E=30, F=12, uniform edge length), avoiding a hand-wired, error-prone pentagon index table. Optional `detail` subdivision normalizes edge midpoints onto the circumscribed sphere to produce geodetic spheres.

### Generic Parametric Surface Grid

- **File:** `packages/geometry-extras/src/ParametricSurface.ts`
- **Authors/Gurus:** Standard parametric surface representation in computer graphics.
- **Source:** $S(u,v) = (x(u,v), y(u,v), z(u,v))$ over a rectangular domain; foundational to any freeform/procedural surface modelling.
- **Usage:** Exposes a single `(u, v) → Vector3D` evaluator over `[uMin,uMax]×[vMin,vMax]`, tessellated into an indexed grid with optional wrap-around in `u`/`v` for periodic (closed) surfaces such as tubes or bands. Covers waves, flags, helixes and terrain patches without a dedicated class per family.

### Ear Clipping with Hole Bridging (Concave Polygon Fill)

- **File:** `packages/geometry-extras/src/FilledPolygon.ts`
- **Authors/Gurus:** David Eberly (Geometric Tools); the robust ear-clipping variant that requires a polygon without holes and the standard bridge insertion to fold holes into a single simple loop.
- **Source:** ["Triangulation by Ear Clipping" (David Eberly, Geometric Tools)](https://www.geometrictools.com/Documentation/TriangulationByEarClipping.pdf)
- **Usage:** `FilledPolygon` ear-clips arbitrary simple concave contours and subtracts holes: each hole is wound opposite to the outer ring, bridged to it through a mutually visible vertex pair, and traced as a closed loop so the doubled connector cut preserves the signed area (`area(outer) − Σ area(holes)`, verified by tests). This generalizes the core `PolygonFan`, which only fills star-shaped profiles.

### Hammersley Low-Discrepancy Sequence & Hemispherical Importance Sampling

- **File:** `packages/tools/src/ibl-gen/IBLShaders.ts`
- **Authors/Gurus:** J. M. Hammersley (1960), Holger Dammertz (2012)
- **Source:** [Hammersley Points on the Hemisphere (Holger Dammertz)](http://holger.dammertz.org/stuff/notes_HammersleyOnHemisphere.html)
- **Formulas:**
  - Van der Corput radical inverse: $\Phi_2(i) = \sum_{j=0}^{31} b_j \cdot 2^{-(j+1)}$ computed via 32-bit bitfield reversals and shifts.
  - Quasi-Monte Carlo sequence: $\Xi_i = \left(\frac{i}{N}, \Phi_2(i)\right)$
- **Usage:** Used in the IBL baking shader pipeline to generate low-discrepancy 2D point distributions across the hemisphere without precomputing or uploading random sample textures. Provides rapid convergence when importance-sampling the GGX normal distribution function.

### `Catmull-Rom Spline Interpolation`

- **File:** `packages/engine/src/math/CatmullRomSpline.ts`
- **Authors/Gurus:** Edwin Catmull, Raphael Rom (1974)
- **Source:** [A Class of Local Interpolating Splines](https://www.sciencedirect.com/science/article/pii/B9780121410506500205)
- **Formulas:** $P(t) = 0.5 \cdot \left( 2P_1 + (-P_0 + P_2)t + (2P_0 - 5P_1 + 4P_2 - P_3)t^2 + (-P_0 + 3P_1 - 3P_2 + P_3)t^3 \right)$
- **Usage:** Evaluates $C^1$-continuous cubic spline curves passing directly through all control points with local control. Used in `PathFollowerBehavior` for smooth patrol flights, animated camera dolly rails, and particle path evaluation.

### `Frame-Rate Independent Exponential Dampening (SpringLerp)`

- **File:** `packages/engine/src/core/behaviors/SpringLerpBehavior.ts`
- **Authors/Gurus:** Freya Holmér (2020), Inigo Quilez
- **Source:** [Lerp Smoothing is Broken — Here's How to Fix It](https://www.youtube.com/watch?v=LSNQuFEDOyQ)
- **Formulas:** $t = 1.0 - (1.0 - f)^{\Delta t \cdot 60}$ (discrete frame-step formulation) or $v(t) = v_{\text{target}} + (v_0 - v_{\text{target}}) \cdot e^{-\lambda \Delta t}$
- **Usage:** Guarantees frame-rate independent position and rotation convergence towards moving targets without stuttering or velocity drift across variable refresh rates (30, 60, 120+ Hz). Used in `SpringLerpBehavior` for trailing companions, camera smoothing, and soft inertia physics.

### Helmholtz Reciprocity of the BRDF

- **File:** `packages/engine/tests/math/HelmholtzReciprocity.test.ts` (contract test on `packages/engine/tests/math/_refBrdf.ts`)
- **Authors/Gurus:** Hermann von Helmholtz (1887); formalized for BRDFs by Veach (1997, *Robust Monte Carlo Methods for Light Transport Simulation*)
- **Source:** [Helmholtz reciprocity — Wikipedia](https://en.wikipedia.org/wiki/Helmholtz_reciprocity)
- **Usage:** Contract axiom pinning the engine's Cook-Torrance terms (D uses $N \cdot H$, G is a symmetric product of per-axis Smith terms, F uses $V \cdot H$) to $f(L, V) = f(V, L)$ within $10^{-12}$ over deterministic seeded direction sweeps, including grazing angles. Prevents asymmetric reorderings of D/G/F from silently entering the shader math.

### GGX VNDF Importance Sampling (Heitz 2018)

- **File:** `packages/engine/tests/math/_refBrdf.ts` (`sampleGGXVNDF`, `specularAlbedoVNDF`)
- **Authors/Gurus:** Eric Heitz (2018); production implementations in Filament (Google) and three.js IBL prefiltering
- **Source:** [Heitz: "Sampling the GGX Distribution of Visible Normals" (JCGT 7(4):1-13, 2018)](https://jcgt.org/published/0007/04/01/)
- **Usage:** Unbiased, zero-variance-in-the-ideal-limit importance sampling of the GGX/Smith specular directional albedo $E_\text{spec}(V) = \int_\Omega f_s(L,V)(N\cdot L)\,\mathrm{d}\omega_L$ via $H \sim$ VNDF, $L = \mathrm{reflect}(V,H)$, weights $G_1(L)\cdot F(H\cdot L)$. Used in the White Furnace energy-contract test to resolve even roughness-0.1 lobes without quadrature overshoot (see `WhiteFurnaceEnergy.test.ts`).

### IEC 61966-2-1 sRGB Transfer Function

- **File:** `packages/engine/tests/math/FroxelProjectionParity.test.ts` (COMP-02 source pin), `packages/engine/src/renderers/shaders/source/web_gpu/compute/froxel_inject.wgsl` (`sRGBToLinear` helper)
- **Authors/Gurus:** IEC TC 100 (1999); byte-for-byte engine convention `sRGBToLinear(c) = pow(c, 2.2)` (ADR 0049 asset decode lane)
- **Source:** [IEC 61966-2-1:1999 — Multimedia systems and equipment — Colour measurement and management — Part 2-1: sRGB](https://webstore.iec.ch/publication/6169)
- **Usage:** Defines the canonical sRGB→linear decode every encoded asset sample must pass exactly once before lighting. The volumetric-fog ambient mean in `froxel_inject.wgsl` decodes its six irradiance probes through the canonical `sRGBToLinear` helper (byte-identical to the surface path's function) instead of a per-call `pow(..., 2.2)`; the contract test pins helper presence and forbids raw `pow` inside the ambient mean.

## Physics & Collision Detection

### Gravitational Lensing (Black Hole Shadow & Einstein Ring)
- **File:** `packages/engine/src/renderers/post/shaders/PostProcess.frag.glsl`, `apps/showcases/21/showcase.ts`
- **Inspiration:** Dr. Katie Bouman, Dr. Sara Issaoun, and the Event Horizon Telescope (EHT) Collaboration (2019, 2022)
- **Source:** First imaging of M87* and Sagittarius A* (Sgr A*).
- **Usage:** The visual representation of the Super Massive Black Hole in Showcase 21 is profoundly inspired by the groundbreaking imaging work of the EHT team. The custom post-processing shader approximates the gravitational lensing, deflecting light rays near the simulated event horizon to recreate the iconic asymmetric glowing ring and the absolute black shadow at its core.

### Sequential Impulse & Rigid Body Dynamics

- **Authors/Gurus:** Erin Catto (Creator of Box2D)
- **Usage:** Essential concepts for resolving constraints, joints, and stable resting contacts using sequential impulses, which heavily influence how we stabilize physics loops and design our collision impulse resolution.

### `Erin Catto Implicit Gyroscopic Damping of Asymmetric Rigid Bodies`

- **File:** `packages/engine/src/physix/solvers/EulerIntegrator.ts`
- **Authors/Gurus:** Erin Catto (2015, *Numerical Integration*, GDC Physics Tutorial; Box2D/Box3D)
- **Formulas:**
  - Euler equations of motion in body frame: $\mathbf{I}\dot{\boldsymbol{\omega}} + \boldsymbol{\omega} \times (\mathbf{I}\boldsymbol{\omega}) = 0$
  - Residual: $\mathbf{f}(\boldsymbol{\omega}) = \mathbf{I}(\boldsymbol{\omega} - \boldsymbol{\omega}_0) + h(\boldsymbol{\omega} \times (\mathbf{I}\boldsymbol{\omega}))$
  - 1-step Newton iteration Jacobian: $\mathbf{J} = \mathbf{I} + h \left[ (\boldsymbol{\omega}_0)_\times \mathbf{I} - (\mathbf{I}\boldsymbol{\omega}_0)_\times \right]$
  - Solution via Cramer's rule: $\Delta \boldsymbol{\omega} = -\mathbf{J}^{-1} (h (\boldsymbol{\omega}_0 \times (\mathbf{I}\boldsymbol{\omega}_0)))$
- **Usage:** Solves the non-linear gyroscopic coupling for asymmetric bodies ($I_x \ne I_y \ne I_z$) in body space using pure scalar Cramer's rule on a $3\times 3$ matrix with zero heap allocations. Eliminates numerical energy explosions during intermediate-axis spins (Dzhanibekov effect) without artificial damping.

### `Cached World-Space Inverse Inertia Tensor (invInertiaWorld)`

- **File:** `packages/engine/src/physix/RigidBody.ts`, `packages/engine/src/physix/RigidBodyMath.ts`, `packages/engine/src/physix/PhysicsSystem.ts`
- **Formulas:** $\mathbf{I}_{\text{inv}, w} = R \cdot \operatorname{diag}(I_{\text{inv}, x}, I_{\text{inv}, y}, I_{\text{inv}, z}) \cdot R^T$
- **Usage:** Due to symmetry ($I_{ij} = I_{ji}$), the transformed $3\times 3$ tensor is stored in a 6-element `Float64Array(6)` ($I_{00}, I_{11}, I_{22}, I_{01}, I_{02}, I_{12}$) updated once per physics step. The projected Gauss-Seidel (PGS) contact solver applies inverse inertia directly in world space with 9 multiplies and 6 adds, eliminating repeated trigonometric transformations during constraint iterations (~10x speedup).

### Plummer Potential Gravity Well (Softened Central Field)

- **File:** `packages/vfx-extras/src/affectors/PointAttractorAffector.ts`, `packages/vfx-extras/src/AccretionDiskEmitter.ts`
- **Authors/Gurus:** H. C. Plummer (1911)
- **Source:** [Plummer: "On the Problem of Distribution in Globular Star Clusters" (Monthly Notices of the Royal Astronomical Society, 1911)](https://doi.org/10.1093/mnras/71.5.460)
- **Usage:** Used in `PointAttractorAffector` to simulate smooth, non-diverging gravitational acceleration for star clusters, planetary gravity, and black holes without numerical singularities or $O(1/r^2)$ explosions near the origin.

### Hydrostatic Buoyancy (Fluid Volume & Buoyancy Solver)

- **File:** `packages/engine/src/physix/fluids/BuoyancySolver.ts`, `packages/engine/src/physix/FluidVolume.ts`, `packages/engine/src/physix/PhysicsSystem.ts`
- **Authors/Gurus:** Archimedes of Syracuse (3rd century BC)
- **Formulas:**
  - Buoyant force: $F_{\text{buoy}} = \rho_{\text{fluid}} \cdot V_{\text{submerged}} \cdot g$ (Archimedes' principle), with the submerged volume $V_{\text{submerged}}$ derived from the collider's intersection with the fluid volume; sphere volume $V = \frac{4}{3}\pi r^3$, box volume $V = w \cdot h \cdot d$ respectively.
- **Source:** Standard hydrostatic law of physics (Archimedes' principle); universally taught in physics curricula.
- **Usage:** `BuoyancySolver` computes the upward buoyant force on a rigid body intersecting a fluid volume's surface (per submerged-collider fraction) together with fluid flow forces, and reports the resulting linear/angular drag multipliers back to the `PhysicsSystem`. Provides stable float/sink behaviour and interaction damping for buoyant props, vehicles, and containers in fluid scenes.

### Fixed-Timestep Render Interpolation

- **File:** `packages/engine/src/physix/PhysicsSystem.ts`
- **Authors/Gurus:** Glenn Fiedler (Gaffer On Games)
- **Source:** ["Fix Your Timestep!"](https://gafferongames.com/post/fix_your_timestep/)
- **Usage:** The canonical explanation of why a fixed-timestep physics accumulator needs to hand rendering an interpolated blend (`alpha = accumulator / fixedTimeStep`) between the two most recent physics states, rather than snapping to the latest completed step. Used as the basis for decoupling `small-world-machine`'s variable render framerate from its fixed physics tick, eliminating visual stutter/judder.

### Real-Time Collision Detection

- **Authors/Gurus:** Christer Ericson
- **Usage:** The ultimate reference for implementing the Separating Axis Theorem (SAT), efficient intersection testing, and robust handling of floating-point inaccuracies in spatial math.

### Generic Convex Polyhedron SAT (`ConvexHull` Collider)

- **File:** `packages/engine/src/physix/ConvexHull.ts`, `packages/engine/src/physix/Collision.ts`
- **Authors/Gurus:** Christer Ericson (Real-Time Collision Detection); same underlying theorem as the engine's existing OBB-OBB SAT (`Collision._obbObb`/`resolveObbObb`)
- **Usage:** Generalizes the engine's existing 3+3+9-axis OBB-OBB SAT to an arbitrary convex polyhedron: every face normal of both shapes, plus every pairwise cross product of their edge directions, is a candidate separating axis (`Collision._satPolytopes`). `BoundingBox`/`OBB` are adapted to this same generic test as ad-hoc 8-vertex hulls (`_boxAsHull`/`_obbAsHull`) rather than duplicating the axis logic per shape pair, so `HULL` collides correctly against `SPHERE`/`BOX`/`OBB`/`HULL` alike. Added specifically to give Voronoi fracture shards (`@small-world-machine/physics-extras`'s `fractureObject()`) their own correctly-shaped collider instead of a crude box/sphere approximation.

### Voronoi Fracture (Physics-Based Destruction)

- **File:** `packages/physics-extras/src/VoronoiFracture.ts`
- **Concept:** Common game/VFX destruction technique: partition an object into convex Voronoi cells (see `VoronoiCells` above) and give each cell its own rigid body, so an impact "shatters" the object into physically simulated fragments instead of a scripted animation.
- **Usage:** `fractureObject()` computes each shard as its own clipped cell (reusing `@small-world-machine/geometry-extras`'s `computeCellFaces`/`cellCentroid`), builds a `ConvexHull` collider from it, and gives it a `RigidBody` with an evenly-split share of the original object's mass -- optionally with an initial outward impulse from an `impactPoint`, for a "shatter" kick rather than inert pieces.

### Advanced Collision Detection and Simulation

- **Authors/Gurus:** Ming C. Lin and Nadia Magnenat Thalmann
- **Usage:** Prof. Ming C. Lin is a pioneer in the field of collision detection (I-COLLIDE, SWIFT, V-COLLIDE). Her foundational research in bounding volume hierarchies and fast continuous collision detection provided the theoretical groundwork for modern rigid body physics. Nadia Magnenat Thalmann's pioneering work in simulating virtual humans and deformable objects is a profound inspiration for expanding interactive 3D systems beyond simple rigid bodies.

### Physics-based Character Animation

- **Authors/Gurus:** Jessica Hodgins
- **Usage:** Her foundational research in integrating physical simulations with character animation serves as an ongoing inspiration for adding complex kinematics and physics-driven behaviors to game engines.

### Dimensionless Drop Impact Regimes (Ohnesorge & Weber Numbers)

- **File:** `packages/liquid-extras/src/drops/DropRegime.ts`, `packages/liquid-extras/src/drops/DropImpactSystem.ts`
- **Authors/Gurus:** Christophe Josserand, Sigurdur T. Thoroddsen (2016), Wilhelm Ohnesorge (1936), Moritz Weber (1919)
- **Source:** [Drop Impact on a Liquid Surface (Annual Review of Fluid Mechanics 48, 365–391, 2016)](https://www.annualreviews.org/doi/10.1146/annurev-fluid-122414-034401)
- **Formulas:**
  - Weber number: $We = \frac{\rho v^2 D}{\sigma}$
  - Ohnesorge number: $Oh = \frac{\mu}{\sqrt{\rho \sigma D}}$
- **Usage:** Evaluates fluid dynamics regimes for drop impacts purely from physical dimensionless numbers instead of branching on liquid names. Drives splashing thresholds (crown formation for $We > 300$, bubble entrainment, Worthington jets) and viscous damping transitions ($Oh > 0.1$) so diverse pairings (water, blood, oil, acid) share unified physics and shaders.

## Game Feel & Player Experience

### Trauma-Based Camera Shake

- **File:** `packages/engine/src/core/cameras/effects/ShakeEffect.ts`
- **Authors/Gurus:** Squirrel Eiserloh
- **Source:** ["Math for Game Programmers: Juicing Your Cameras With Math"](https://gdcvault.com/play/1023146/Math-for-Game-Programmers-Juicing) — GDC 2016
- **Usage:** Drives our screen-shake as a decaying "trauma" value with a squared (trauma²) falloff envelope, sampled through continuous simplex noise per axis instead of per-frame white noise — reads as a smooth wobble that eases out, rather than a jittery flicker that cuts off abruptly.

### Hit-Stop / Freeze-Frame

- **File:** `packages/engine/src/core/SmallWorldMachine.ts`
- **Authors/Gurus:** common technique across fighting/action games (e.g. Street Fighter, Bayonetta)
- **Source:** ["Juice It or Lose It"](https://www.gdcvault.com/play/1016487/Juice-It-or-Lose) — Martin Jonasson & Petri Purho, GDC Europe 2012
- **Usage:** Briefly scales down gameplay-facing deltaTime (app update, physics step, scene behaviors) on impact while the camera keeps updating at full speed, so its shake/flash effects still play — sells the weight of a hit without pausing the whole engine loop.

## Rendering Architecture & Best Practices

### Physically Based Rendering (PBR) & glTF 2.0 Specification

- **Authors/Gurus:** Matt Pharr, Wenzel Jakob, Greg Humphreys, Khronos 3D Formats Working Group
- **Source:**
  - [Physically Based Rendering: From Theory to Implementation (PBRT)](https://www.pbrt.org/)
  - [glTF 2.0 Specification: Appendix B (BRDF Implementation)](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#appendix-b-brdf-implementation)
- **Usage:** The mathematical basis for PBR, raytracing, refraction, and energy conservation (`Diffuse + Specular <= 1.0`) across all rendering backends.

### `WebGPU Single-Flush Staging Ring Buffers`

- **File:** `packages/engine/src/renderers/WebGPU/managers/GPUObjectRingBuffer.ts`, `packages/engine/src/renderers/WebGPU/managers/GPUInstanceRingBuffer.ts`, `packages/engine/src/renderers/WebGPU/WebGPURenderer.ts`
- **Authors/Gurus:** Modern GPU API Command Recording Principles (DirectX 12 / Vulkan / WebGPU best practices)
- **Usage:** Replaces mid-pass synchronous `device.queue.writeBuffer` calls with continuous CPU TypedArray staging. All object uniform slots and auto-instanced world matrices are accumulated into CPU memory during draw recording and transferred in exactly two bulk `writeBuffer` calls immediately before `queue.submit([ce.finish()])`, reducing JavaScript-to-Dawn IPC crossings from $O(N)$ draws to $O(1)$.

### Cook-Torrance Microfacet BRDF (GGX / Smith / Schlick)

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/pbr_math.wgsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`
- **Authors/Gurus:** Robert L. Cook & Kenneth E. Torrance (1982), Bruce Walter et al. (GGX/Trowbridge-Reitz, 2007), Christophe Schlick (1994)
- **Source:**
  - [Cook & Torrance: "A Reflectance Model for Computer Graphics" (1982)](https://dl.acm.org/doi/10.1145/357290.357293)
  - [Walter et al.: "Microfacet Models for Refraction through Rough Surfaces" (2007)](https://www.cs.cornell.edu/~srm/publications/EGSR07-btdf.pdf)
  - [Schlick: "An Inexpensive BRDF Model for Physically-based Rendering" (1994)](https://citeseerx.ist.psu.edu/viewdoc/download?doi=10.1.1.50.2297&rep=rep1&type=pdf)
- **Usage:** The core specular reflectance model used across both WebGL2 and WebGPU standard PBR pipelines. Composes the microfacet distribution $D$ (Trowbridge-Reitz/GGX for long-tailed specular highlights), geometric shadowing/masking $G$ (Smith model with Schlick-GGX approximation), and Fresnel reflectance $F$ (Schlick approximation) with energy-conserving diffuse split ($k_D = (1 - k_S) \cdot (1 - \text{metallic})$).

### White Furnace Test & Kulla-Conty Multiple-Scattering Compensation

- **File:** `packages/engine/tests/math/WhiteFurnaceEnergy.test.ts` (strict specular-lobe bound; documented composite envelope)
- **Authors/Gurus:** Alexander Keller (2012, forumer-style white-furnace regressions); Christopher Kulla & Alejandro Conty Estevez (Sony Pictures Imageworks, 2017)
- **Source:**
  - [Kulla & Conty: "Revisiting Physically Based Shading at Imageworks" (SIGGRAPH 2017)](https://blog.selfshadow.com/publications/s2017-shading-course/imageworks/s2017_pbs_energy_compensation_slides.pdf)
  - [Kulla & Conty: "Fitting multiple scattering" (SIGGRAPH 2018)](https://blog.selfshadow.com/publications/s2018-shading-course/imageworks/s2018_pbs_multiscattering_slides.pdf)
- **Usage:** Energy-conservation contract: in a uniform environment of radiance 1 a non-absorbing lobe must satisfy $E(V) = \int_{H^+} f(L,V)(N\cdot L)\,\mathrm{d}\omega_L \le 1$. The strict axiom is asserted on the engine's Cook-Torrance specular lobe (via the VNDF estimator above); the engine's direct-light composite — $k_D = (1-F)(1-\text{metallic})$ plus specular — is a documented per-direction Fresnel partition that over-counts at grazing incidence (measured up to +12% at 75°), so it is bounded by the design envelope instead of the strict 1.0. Kulla-Conty multiple-scattering compensation is noted as the industry recovery the model deliberately omits.

### Geometric Specular Anti-Aliasing (Normal-Variance Roughness Filtering)

- **File:** `packages/engine/src/renderers/shaders/source/web_gpu/chunks/pbr_math.wgsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/pbr_math.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gl1/chunks/pbr_math.frag.glsl` (ADR 0051)
- **Authors/Gurus:** Yusuke Tokuyoshi & Anton S. Kaplanyan (2019, 2021); Romain Guy & Mathias Agopian (Filament)
- **Source:**
  - [Tokuyoshi & Kaplanyan: "Improved Geometric Specular Antialiasing" (I3D 2019)](https://dl.acm.org/doi/10.1145/3306131.3317025)
  - [Filament Materials guide: "Specular anti-aliasing" / `normalFiltering`](https://google.github.io/filament/Materials.html)
  - [Toksvig: "Mipmapping Normal Maps" (2005)](https://doi.org/10.1080/2151237X.2005.10129203)
  - [Kaplanyan, Hill, Patney, Lefohn: "Filtering Distributions of Normals for Shading Antialiasing" (HPG 2016)](https://doi.org/10.2312/hpg.20161188)
- **Usage:** Widens the GGX lobe by the screen-space variance of the shading normal, $\sigma^2 = 0.15\,(\lVert\partial N/\partial x\rVert^2 + \lVert\partial N/\partial y\rVert^2)$, $\alpha'^2 = \mathrm{sat}(\alpha^2 + \min(2\sigma^2, 0.2))$ with $\alpha = r_{\text{perceptual}}^2$. Adds the normal map's in-pixel variance from the mipmapped normal length (Toksvig, vMF form: $\sigma^2 = (1 - n_l^2)/(3n_l - n_l^3)$). Stops sub-pixel normal-map and curvature detail from producing single-pixel specular sparkles on all three tiers.

### Multi-Scattering Microfacet IBL (Fdez-Agüera Energy Compensation)

- **File:** `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl` (`@invariant PBR-ENERGY-CONSERVATION`)
- **Authors/Gurus:** Carmelo J. Fdez-Agüera (2019)
- **Source:** [Fdez-Agüera: "A Multiple-Scattering Microfacet Model for Real-Time Image-Based Lighting" (JCGT 8(1), 2019)](https://jcgt.org/published/0008/01/03/)
- **Formulas:**
  - $F_{\text{ss}}E_{\text{ss}} = k_S \cdot \text{brdf}_x + F_{90} \cdot \text{brdf}_y$, $E_{\text{ss}} = \text{brdf}_x + \text{brdf}_y$, $E_{\text{ms}} = \max(1 - E_{\text{ss}}, 0)$
  - $F_{\text{avg}} = F_0 + \frac{F_{90} - F_0}{21}$, $F_{\text{ms}} = \frac{F_{\text{ss}}E_{\text{ss}} \cdot F_{\text{avg}}}{1 - E_{\text{ms}} \cdot F_{\text{avg}}}$, $k_D = \max(1 - (F_{\text{ss}}E_{\text{ss}} + F_{\text{ms}}E_{\text{ms}}), 0)(1 - \text{metallic})$
- **Usage:** Recovers energy lost in single-scattering IBL on rough metals and dielectrics so white-furnace reflectance approaches $1.0$ across roughness without LUT extensions.

### Specular Ambient Occlusion (Lagarde & de Rousiers)

- **File:** `packages/engine/src/renderers/shaders/source/web_gpu/chunks/pbr_math.wgsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/pbr_math.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gl1/chunks/pbr_math.frag.glsl`
- **Authors/Gurus:** Sébastien Lagarde & Charles de Rousiers (Frostbite, SIGGRAPH 2014)
- **Source:** [Lagarde & de Rousiers: "Moving Frostbite to Physically Based Rendering" (SIGGRAPH 2014 Course, §4.10.2)](https://seblagarde.wordpress.com/2015/07/14/siggraph-2014-moving-frostbite-to-physically-based-rendering/)
- **Formulas:**
  - $\text{SO}(N\cdot V, \text{ao}, r) = \mathrm{clamp}\big((N\cdot V + \text{ao})^{2^{-16 r - 1}} - 1 + \text{ao},\, 0,\, 1\big)$
- **Usage:** Attenuates cavity and grazing-angle specular/clearcoat IBL occlusion consistently across all three tiers while preserving exact identity ($\text{SO} = 1$) when $\text{ao} = 1$.

### Khronos PBR Material Extensions & Formulas

#### 1. `KHR_materials_ior` — Index of Refraction & Fresnel Baseline ($F_0$)

- **File:** `packages/liquid-extras/src/materials/OilSlick/OilSlickMaterial.ts`, `packages/engine/src/core/materials/surface/StandardMaterial.ts`, `packages/engine/src/core/materials/glass/GlassMaterial.ts`
- **Authors/Gurus:** Khronos 3D Formats Working Group
- **Source:** [Khronos glTF Extension: `KHR_materials_ior`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_ior)
- **Formulas:**
  - $F_0 = \left(\frac{\text{IOR} - 1}{\text{IOR} + 1}\right)^2$
  - Dielectric baseline: Water/Oil ($\text{IOR} \approx 1.333 \implies F_0 \approx 0.0204$), Glass ($\text{IOR} \approx 1.5 \implies F_0 = 0.040$).
- **Usage:** Calibrates analytic Schlick Fresnel reflections and specular base reflectance without requiring dynamic cubemap reflection probes.

#### 2. `KHR_materials_volume` — Beer-Lambert Volumetric Absorption

- **File:** `packages/engine/src/core/materials/glass/GlassMaterial.ts`, `packages/engine/src/core/materials/liquid/OpenWaterMaterial.ts`, `packages/liquid-extras/src/materials/OilSlick/OilSlickMaterial.ts`
- **Authors/Gurus:** Khronos 3D Formats Working Group
- **Source:** [Khronos glTF Extension: `KHR_materials_volume`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_volume)
- **Formulas:**
  - $T(x) = c^{\frac{x}{d}} = \exp(-\sigma_t \cdot x)$ with extinction coefficient $\sigma_t = -\frac{\ln(c)}{d}$
- **Usage:** Calculates realistic light attenuation and color absorption as light rays travel through translucent materials (colored glass, murky water, oil layers).

#### 3. `KHR_materials_iridescence` — Two-Beam Thin-Film Interference

- **File:** `packages/liquid-extras/src/shading/thinFilm/thinFilm.ts`, `packages/liquid-extras/src/materials/OilSlick/OilSlickMaterial.ts`, `packages/liquid-extras/src/materials/OilPuddle/OilPuddle.frag.glsl`, `packages/liquid-extras/src/materials/OilPuddle/OilPuddle.frag.glsl100`, `packages/liquid-extras/src/materials/OilPuddle/OilPuddle.frag.wgsl`
- **Authors/Gurus:** Laurent Belcour & Pascal Barla (2017), Khronos 3D Formats Working Group
- **Source:**
  - [Khronos glTF Extension: `KHR_materials_iridescence`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_iridescence)
  - [Belcour & Barla: "A Practical Extension to Microfacet Theory for the Modeling of Varying Iridescence" (2017)](https://belcour.github.io/blog/research/publication/2017/05/01/brdf-thin-film.html)
- **Formulas:**
  - $I(\lambda) = R_1 + R_2 + 2\sqrt{R_1 R_2}\cos(\Delta\phi(\lambda))$
  - Phase difference: $\Delta\phi(\lambda) = \frac{4\pi \cdot \eta_{\text{film}} \cdot d \cdot \cos\theta_2}{\lambda}$ evaluated at reference wavelengths $\lambda \in \{650, 550, 450\}\,\text{nm}$ (RGB).
- **Usage:** Renders physical rainbow-like color interference across the oil slick surface based on view angle and wandering film thickness, replacing ad-hoc hue rotations with wave-optics interference.

#### 4. `KHR_materials_clearcoat` — Second-Layer Dielectric Specular Lobe

- **File:** `packages/engine/src/core/materials/surface/StandardMaterial.ts`, `packages/engine/src/core/materials/surface/shaders/Standard.frag.glsl`, `packages/engine/src/loaders/gltf/GltfMaterialParser.ts`
- **Authors/Gurus:** Brent Burley (Disney Principled BRDF 2012), Sébastien Lagarde (Frostbite), Khronos 3D Formats Working Group
- **Source:**
  - [Khronos glTF Extension: `KHR_materials_clearcoat`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_clearcoat)
  - [Burley: "Physically-Based Shading at Disney" (SIGGRAPH 2012)](https://disneyanimation.com/publications/physically-based-shading-at-disney/)
- **Formulas:**
  - Clearcoat Fresnel: $F_{cc} = F_{\text{Schlick}}(N_{cc} \cdot V, F_0 = 0.04) \cdot \text{clearcoatFactor}$
  - Kelemen / Schlick-GGX visibility and GGX distribution: $D_{cc} = D_{\text{GGX}}(N_{cc} \cdot H, \alpha_{cc})$
  - Base layer attenuation: $(1 - F_{cc})$ energy conservation.
- **Pipeline Implementation:** WebGL2 supports an independent clearcoat normal map ($N_{cc}$ via `light_calc_pbr.frag.glsl`), while WebGPU evaluates clearcoat using the base surface normal ($N_{cc} = N$).
- **Usage:** Simulates a transparent, smooth dielectric coating over a rough or colored substrate (e.g. car paint, carbon fiber, lacquered furniture, wet stones).

#### 5. `KHR_materials_sheen` — Charlie Microfiber Grazing-Angle Specular BRDF

- **File:** `packages/engine/src/core/materials/surface/StandardMaterial.ts`, `packages/engine/src/core/materials/surface/shaders/Standard.frag.glsl`, `packages/engine/src/loaders/gltf/GltfMaterialParser.ts`
- **Authors/Gurus:** Stephen Estevez & Toshiya Hachisuka (Sony Pictures Imageworks 2017), Aleksandr Neubelt & Matt Pettineo (Ready at Dawn 2013), Khronos 3D Formats Working Group
- **Source:**
  - [Khronos glTF Extension: `KHR_materials_sheen`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_sheen)
  - [Estevez & Kulla: "Production Friendly Microfacet Sheen BRDF" (2017)](https://blog.selfshadow.com/publications/s2017-shading-course/imageworks/s2017_pbs_imageworks_sheen.pdf)
- **Formulas:**
  - Charlie distribution: $D_{\text{Charlie}}(\theta_h) = \frac{2 + \frac{1}{\alpha}}{2\pi} (1 - \cos^2 \theta_h)^{\frac{1}{2\alpha}}$
  - Neubelt shadowing/masking: $V_{\text{Neubelt}} = \frac{1}{4(N \cdot L + N \cdot V - N \cdot L \cdot N \cdot V)}$
- **Usage:** Renders soft, fuzzy grazing-angle highlights on cloth, velvet, silk, and woven textiles without unnatural metallic specular flares.

#### 6. `KHR_materials_transmission` — Specular Light Transmission & Screen-Space Refraction

- **File:** `packages/engine/src/core/materials/glass/GlassMaterial.ts`, `packages/engine/src/core/materials/surface/StandardMaterial.ts`, `packages/engine/src/loaders/gltf/GltfMaterialParser.ts`
- **Authors/Gurus:** Bruce Walter, Stephen R. Marschner, Hongsong Li, Kenneth E. Torrance (2007), Khronos 3D Formats Working Group
- **Source:**
  - [Khronos glTF Extension: `KHR_materials_transmission`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_transmission)
  - [Walter et al.: "Microfacet Models for Refraction through Rough Surfaces" (EGSR 2007)](https://www.cs.cornell.edu/~srm/publications/EGSR07-btdf.pdf)
- **Formulas:**
  - Transmission ratio: $T = 1.0 - F$
  - Refraction direction: $\vec{R} = \text{refract}(-\vec{V}, \vec{N}, \frac{1}{\eta})$
- **Usage:** Allows thin and thick glass-like dielectric surfaces to transmit background light while preserving PBR specular highlights and roughness.

#### 7. `KHR_materials_variants` — Configurable Material Variants

- **File:** `packages/engine/src/loaders/GltfLoader.ts`, `packages/engine/src/loaders/gltf/GltfVariants.ts`, `packages/engine/src/loaders/gltf/types.ts`
- **Authors/Gurus:** Gary Hsu (Microsoft), Don McCurdy (Google), Khronos 3D Formats Working Group
- **Source:** [Khronos glTF Extension: `KHR_materials_variants`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_variants)
- **Usage:** Defines multiple alternate material choices per mesh primitive (e.g. product color/material configurators in 3D e-commerce and gaming) and switches them dynamically at runtime via `GltfVariants.selectVariant()` or loader options.

#### 8. `KHR_materials_sheen` — Albedo Scaling (Energy Compensation) & IBL Sheen Term

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`, `packages/engine/src/renderers/shaders/source/web_gl1/chunks/light_calc_pbr.frag.glsl`, `pbr_math` chunks (all three tiers, `IBLSheenBRDF`)
- **Authors/Gurus:** Alejandro Conty Estevez & Christopher Kulla (Sony Pictures Imageworks 2017), three.js contributors (`MeshPhysicalMaterial`), Khronos 3D Formats Working Group
- **Source:**
  - [Khronos glTF Extension: `KHR_materials_sheen` — Albedo-scaling technique](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_sheen#albedo-scaling-technique)
  - [Estevez & Kulla: "Production Friendly Microfacet Sheen BRDF" (2017)](https://blog.selfshadow.com/publications/s2017-shading-course/imageworks/s2017_pbs_imageworks_sheen.pdf)
  - [three.js `lights_physical_pars_fragment` (`IBLSheenBRDF`, `sheenEnergyComp`)](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/lights_physical_pars_fragment.glsl.js)
- **Formulas:**
  - Layering: $f = f_{\text{sheen}} + f_{\text{base}} \cdot (1 - \max(C_{\text{sheen}}) \cdot E)$, constant directional-albedo fit $E \approx 0.157$
  - IBL: $L_{\text{sheen}} = E_{\text{irr}} \cdot C_{\text{sheen}} \cdot \mathrm{sat}\!\left(\frac{e^{a(r)\,(N\cdot V) + b(r)} + c(r)}{\pi}\right)$ with the piecewise polynomial fit $a, b, c$ of Estevez & Kulla
  - Order: coat ▸ sheen ▸ base (clearcoat attenuation is applied after the sheen is added)
- **Usage:** Removes the energy gain of the previous additive sheen (base was never scaled) and gives sheen materials an image-based term; WebGL1 uses `u_ambientColor` as irradiance. Audit 2026-11-02 (S1/S2).

#### 9. `KHR_materials_transmission` + `KHR_materials_volume` — Projected Volume Ray (Khronos Sample Renderer)

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`, `packages/engine/src/core/materials/glass/shaders/Glass.frag.{glsl,glsl100,wgsl}`
- **Authors/Gurus:** Khronos 3D Formats Working Group (glTF-Sample-Renderer maintainers)
- **Source:** [KhronosGroup/glTF-Sample-Renderer — `getVolumeTransmissionRay` / `getIBLVolumeRefraction`](https://github.com/KhronosGroup/glTF-Sample-Renderer/blob/main/source/Renderer/shaders/ibl.glsl)
- **Formulas:**
  - $\vec{t} = \mathrm{normalize}(\mathrm{refract}(-\vec{V}, \vec{N}, 1/\eta)) \cdot d \cdot s_{\text{model}}$, exit point $\vec{p}_{\text{exit}} = \vec{p} + \vec{t}$, sample $\mathrm{uv} = \mathrm{proj}_{VP}(\vec{p}_{\text{exit}})$
  - Diffuse replaced, not summed: $f = \mathrm{mix}(f_{\text{diffuse}}, f_{\text{btdf}}, T)$; Beer-Lambert over $\lVert\vec{t}\rVert$
- **Usage:** Replaces the former world-space `refrDir.xy` screen offset (rotated with the camera) and the additive diffuse+refraction sum (milky glass). Thick spheres now show the scene inverted, matching the Khronos viewer. GlassMaterial reuses the exit-point projection with its own world-space `thickness`. Audit 2026-11-02 (S4).

### glTF 2.0 Loader & Data Compression Extensions

#### 1. `KHR_draco_mesh_compression` — Google Draco Geometry Compression

- **File:** `packages/gltf-extensions/src/draco/KhrDracoMeshCompression.ts`, `packages/gltf-extensions/src/draco/DracoDecoder.ts`
- **Authors/Gurus:** Frank Galligan, Ondrej Stava, Jamieson Brettle et al. (Google Chrome / VR Draco Team), Khronos 3D Formats Working Group
- **Source:**
  - [Google Draco 3D Data Compression Library](https://github.com/google/draco)
  - [Khronos glTF Extension: `KHR_draco_mesh_compression`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_draco_mesh_compression)
- **Usage:** Decompresses lossy/lossless Draco bitstreams containing quantized vertex positions, normals, UV coordinates, and triangle connectivity. Reduces raw 3D asset transfer sizes over the network by up to 80-90%.

#### 2. `KHR_texture_basisu` — Basis Universal / KTX2 GPU Texture Compression

- **File:** `packages/gltf-extensions/src/basisu/KhrTextureBasisu.ts`, `packages/gltf-extensions/src/basisu/BasisTranscoder.ts`, `packages/gltf-extensions/src/basisu/compressedMirror.ts` (BC1/BC3/ETC2 re-orientation), `compressedBc7Mirror.ts` (BC7), `compressedAstcMirror.ts` (ASTC 4x4), `compressedTables.ts`
- **Authors/Gurus:** Rich Geldreich & Stephanie Hurlburt (Binomial LLC), Khronos 3D Formats Working Group
- **Source:**
  - [Basis Universal Supercompressed GPU Texture Codec](https://github.com/BinomialLLC/basis_universal) (wire layouts `bc7_mode_6`, `decoder_etc_block`, `dxt5a_block`; used as the mirror/`miniBlockCodecs` oracle reference)
  - [Khronos glTF Extension: `KHR_texture_basisu`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_texture_basisu)
  - [Khronos Vulkan/BC7-BPTC spec Table 111](https://registry.khronos.org/DataFormat/specs/1.3/dataformat.1.3.html) (BC7 anchor MSB-drop rule, mode field layouts)
  - [ARM astcenc (algorithm-2 reference)](https://github.com/ARM-software/astc-encoder) (ASTC partition hash `compute_texel_partition`, BISE weight quantization; basis `computeTexelPartition` cross-validated against ARM-generated golden tuples)
- **Usage:** Transcodes KTX2 / Basis Universal compressed textures directly into GPU-native block compression formats (BC7, ASTC, ETC2, DXT) or RGBA8 fallback, dramatically cutting runtime VRAM memory consumption and GPU texture bandwidth. K02 (2026-11-04): the compressed output planes are vertically re-oriented on their exact block wire formats via `flippedCompressedMipChain` so block-compressed KTX2 shares the `Texture.fromUrl` decode-flip orientation — no RGBA fallback, no decoder round-trip on the client.

### Metallic-Roughness Sphere Grid (PBR Reference Test)

- **File:** `apps/showcases/35/showcase.ts`
- **Authors/Gurus:** Khronos Group (glTF Sample Viewer / glTF-Sample-Assets contributors)
- **Source:** [Khronos glTF-Sample-Assets: "MetalRoughSpheres"](https://github.com/KhronosGroup/glTF-Sample-Assets)
- **Usage:** The de-facto industry reference scene for validating a metallic-roughness PBR implementation: a grid of identical spheres with metallic varying along one axis and roughness along the other, under a fixed base color. Showcase 35 reproduces this layout with `StandardMaterial` to visually cross-check PBR shading consistency across the WebGL1/WebGL2/WebGPU renderers via `?rendererType=`.

### Khronos PBR Neutral Tone Mapper (Color-Preserving Tone Reproduction)

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmPbrNeutral`, mode `PBR_NEUTRAL` = engine default since 2026-11-07; the entry predated the implementation)
- **Authors/Gurus:** Emmett Lalish (Google), Khronos 3D Commerce & 3D Formats Working Group
- **Source:** [Khronos 3D Commerce — PBR Neutral Tone Mapper](https://github.com/KhronosGroup/ToneMapping)
- **Formulas:**
  - Desaturation threshold & compression start: $\text{startCompression} = 0.76$, $\text{desaturation} = 0.15$
  - Shadow toe offset: $x = \min(R, G, B)$, $\text{offset} = (x < 0.08) ? (x - 6.25 x^2) : 0.04$
  - $\vec{c}_{\text{lin}} \leftarrow \vec{c}_{\text{lin}} - \text{offset}$
  - Peak channel: $p = \max(R, G, B)$
  - If $p < \text{startCompression}$: return $\vec{c}_{\text{lin}}$
  - Shoulder compression: $d = 1.0 - \text{startCompression} = 0.24$, $p_{\text{new}} = 1.0 - \frac{d^2}{p + d - \text{startCompression}}$
  - Highlight desaturation: $g = 1.0 - \frac{1}{\text{desaturation} \cdot (p - p_{\text{new}}) + 1.0}$
  - Output: $\vec{c}_{\text{out}} = \mathrm{mix}\!\left(\vec{c}_{\text{lin}} \cdot \frac{p_{\text{new}}}{p},\; p_{\text{new}} \cdot \mathbf{1},\; g\right)$
- **Usage:** Eliminates the chromatic hue shifts inherent to filmic tone mappers (such as ACES shifting saturated red/yellow flame tones toward white or blue skies toward purple/magenta) and avoids crushing saturated albedos, providing the true color-accurate baseline for PBR assets in e-commerce and real-time 3D visualization. Selected as the official default tone mapper in the Khronos glTF Sample Viewer.

### Real-Time Rendering Pipeline & State Minimization

- **Authors/Gurus:** Tomas Akenine-Möller, Eric Haines, Naty Hoffman
- **Source:** [Real-Time Rendering (RTR)](https://www.realtimerendering.com/)
- **Usage:** The bible for real-time rendering. Fundamental concepts such as Opaque vs. Transparent rendering order, back-to-front sorting, and state minimization (minimizing draw calls by efficiently grouping by pass -> shader -> material) are derived from here.

### Instanced Batching & Draw-Call-Konsolidierung

- **Files:** `packages/engine/src/core/InstancedMesh.ts`, `packages/engine/src/renderers/AutoInstancing.ts` (ADR 0046), `packages/engine/src/renderers/WebGPU/managers/GPUInstanceRingBuffer.ts`; Entscheidung in [ADR 0046](../docs/adr/0046-automatic-instancing.md).
- **Inspiration/Quellen:** Verifizierte Recherche in **`docs/research/instanced-batching-2026-10-24.md`** + Quellenliste **`docs/research/instanced-batching-sources-2026-10-24.md`** (three.js `InstancedMesh`/`BatchedMesh`, Unity Static/Dynamic Batching & SRP Batcher, Godot `MultiMesh`, Bevy batching, PlayCanvas BatchManager, AMD RDNA Guide/AZDO GDC 2014, Arm Mali Best Practices, QtQuick3D, W3C/Khronos-WebGL-WebGPU-Spezifikationen).
- **Usage:** Unser Automatisches Instancing (ADR 0046) folgt dem branchenweiten Konsens (Instancing gleicher Geometrie+Material in einen Draw, per-Objekt-Culling erhalten). Der Bericht begründet mit verifizierter Evidenz, warum die drei verbleibenden Stufen (Geometry-Merge/Static-Batching, Multi-Draw „gleiches Material, viele Geometrien", Voll-GPU-driven/indirect) bisher bewusst **nicht** gebaut werden — u. a. zwei harte Web-Fakten: WebGL 1/2 kann kein indirect Zeichnen (erst GLES 3.1; GPU-driven ist WebGPU-only), und `WEBGL_multi_draw` fehlt in Firefox. Die Defer-Bedingungen für künftige ADRs stehen im Bericht.

### Percentage-Closer Filtering (PCF) for Soft Shadows

- **File:** `packages/engine/src/renderers/WebGL2/WebGL2Renderer.ts`, `packages/engine/src/core/materials/surface/shaders/Phong.frag.glsl`, `packages/engine/src/core/materials/surface/shaders/Standard.frag.glsl`
- **Authors/Gurus:** William T. Reeves, David H. Salesin, and Robert L. Cook (1987)
- **Source:** [Rendering antialiased shadows with depth maps (SIGGRAPH 1987)](https://dl.acm.org/doi/10.1145/37402.37425)
- **Usage:** The foundational technique for generating soft edges on shadow maps. By sampling the depth map multiple times around the target fragment and averaging the binary visibility results, jagged aliased shadows become smoothly blurred (especially when combined with hardware `sampler2DShadow`).

### Percentage-Closer Soft Shadows (PCSS)

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/pbr_math.wgsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting.wgsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`, `packages/engine/src/renderers/WebGL2/WebGL2Renderer.ts`
- **Authors/Gurus:** Randima Fernando (NVIDIA)
- **Source:** ["Percentage-Closer Soft Shadows"](https://download.nvidia.com/developer/presentations/2005/I3D/I3D_05_Percentage_Closer_Soft_Shadows.pdf) — SIGGRAPH 2005
- **Usage:** Upgrades the directional-light PCF pass to a variable-radius filter: a blocker search over a small ring of raw (non-comparison) depth reads estimates how far the average occluder sits below the receiver, which then scales the PCF sample radius so contact shadows stay sharp while shadows further from their caster soften — contact-hardening soft shadows from a single shadow map, no extra light samples or pre-pass needed.

### Clustered / Tiled Forward+ Lighting (Light Culling)

- **File:** `packages/engine/src/renderers/passes/WebGLClusterCullPass.ts`, `packages/engine/src/renderers/passes/ClusterCullPassGPU.ts`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/lights.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting.wgsl`; architecture decisions in `docs/adr/0007-clustered-lighting-webgl2-webgpu-only.md`
- **Authors/Gurus:** Emil Persson (humus.name); comparative research against three.js `ClusteredLighting`, Godot renderer docs and Babylon.js clustered lighting (see `docs/research/aaa-engine-techniques.md`)
- **Source:**
  - [Practical Clustered Shading (Emil Persson)](https://www.humus.name/Articles/PracticalClusteredShading.pdf)
  - [A Primer on Efficient Rendering & Clustered Shading (aortiz.me)](http://www.aortiz.me/2018/12/21/CG.html)
- **Usage:** Divides the view frustum into a fixed 3D cluster grid and pre-computes per-cluster light lists before the forward pass, so a fragment only ever evaluates the few lights whose coverage range touches its cluster instead of iterating all scene lights. WebGPU runs compute-based light culling on the shared `ClusterGrid` (`ClusterCullPassGPU`); WebGL2 falls back to CPU-side culling (`WebGLClusterCullPass`, fixed per-cluster capacity, no atomics, packing into two textures within the 16-texture-unit limit) using `lightClusterCoverage()` to limit the lights evaluated in `lights.frag.glsl`/`lighting.wgsl`.

### Image-Space Horizon-Based Ambient Occlusion (HBAO)

- **File:** `packages/engine/src/renderers/post/shaders/AO.frag.glsl`, `packages/engine/src/renderers/post/shaders/AO.frag.wgsl`, `packages/engine/src/renderers/post/passes/AOPassGL.ts`, `packages/engine/src/renderers/post/passes/AOPassGPU.ts`, `packages/engine/src/renderers/post/elements/HbaoElement.ts`
- **Authors/Gurus:** Louis Bavoil, Miguel Sainz, Rouslan Dimitrov (NVIDIA)
- **Source:** ["Image-Space Horizon-Based Ambient Occlusion"](https://developer.download.nvidia.com/presentations/2008/SIGGRAPH/HBAO_SIG08b.pdf) — SIGGRAPH 2008
- **Usage:** The reference for our screen-space ambient occlusion pass (`HbaoElement` in code) — marching a handful of screen-space directions per pixel and taking `dot(directionToSample, normal)` as the sine of that direction's horizon elevation angle, then darkening by how much of the hemisphere those horizons block. Simplified relative to the paper: a single max-sample per direction instead of true horizon-angle accumulation via the sine-integration formula, and no per-pixel direction rotation or bilateral blur pass to turn banding into noise. The march distance follows a world-space radius: `radius * projScaleY * (height / 2) / linearZ` is the radius projected to pixels (clamped to 4..128 px, four steps), so `radius` keeps its meaning across resolutions and distances (`AO.frag.glsl`, `AO.frag.wgsl`). The normal is always the flat geometric one reconstructed from depth with neighbour selection (Turánszki 2019, see the normal-reconstruction entry); the normal buffer is deliberately not used because it carries the receiver's normal map while the horizon test marches against flat depth, which over-darkens.

### Octahedral Normal Encoding

- **File:** `packages/engine/src/renderers/WebGPU/managers/NormalOutputWrapper.ts`, `packages/engine/src/renderers/WebGL2/managers/NormalOutputWrapperGL.ts`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/structs.wgsl`, `packages/engine/src/core/materials/surface/shaders/Decal.frag.wgsl`, `packages/engine/src/core/materials/surface/shaders/Decal.frag.glsl`, `packages/engine/src/renderers/post/shaders/AO.frag.wgsl`, `packages/engine/src/renderers/post/shaders/AO.frag.glsl`; decision in `docs/adr/0028-thin-normal-buffer-mrt.md`
- **Authors/Gurus:** Zina H. Cigolle, Sam Donow, Daniel Evangelakos, Michael Mara, Morgan McGuire, Quirin Meyer
- **Source:** [A Survey of Efficient Representations for Independent Unit Vectors (JCGT 2014)](https://jcgt.org/published/0003/02/01/)
- **Usage:** The thin normal buffer stores the world-space shading normal as two `rg16float` channels (`octEncode`) instead of three, so the second render target of the main pass costs 4 bytes per pixel. Decals and the AO pass decode it with `octDecode`. Variant: the paper's "oct" in its fast (non-precise) form with `signNotZero` folding and a final `normalize` on decode (Listings 1 and 2); the paper evaluates it for snorm storage (oct16 = snorm8x2, oct32 = snorm16x2), so the `rg16float` storage and its precision are our own adaptation, not covered by the paper's error tables; the clear value (-2, -2) lies outside the octahedron's [-1, 1] range and marks "no normal".

### Reoriented Normal Mapping (Detail Normal Blending)

- **File:** `packages/engine/src/core/materials/surface/shaders/Decal.frag.wgsl`, `packages/engine/src/core/materials/surface/shaders/Decal.frag.glsl`; decision in `docs/adr/0028-thin-normal-buffer-mrt.md`
- **Authors/Gurus:** Colin Barré-Brisebois, Stephen Hill
- **Source:** [Blending in Detail (2012)](https://blog.selfshadow.com/publications/blending-in-detail/)
- **Usage:** The inspiration for letting a decal's tangent-space normal map ride on the receiver's own (already normal-mapped) normal from the normal buffer instead of on the bare geometry normal. Note: the decal shaders do not implement RNM and are not RNM-equivalent. RNM (the article) rotates the detail normal by the shortest-arc rotation from the geometric normal [0,0,1] onto the base normal, `r = normalize(t*dot(t,u) - u*t.z)`; the article does not mention decals. The decal shaders instead build a tangent frame around the receiver normal (`tangent` orthogonalised against `baseNormal`, seeded from the decal's local X axis) and apply the decal normal map in that frame.

### Screen-Space / Forward Decals via Depth Unprojection

- **File:** `packages/engine/src/core/materials/surface/shaders/Decal.frag.wgsl`, `packages/engine/src/core/materials/surface/shaders/Decal.frag.glsl`, `packages/engine/src/core/decals/DecalMath.ts`, `packages/engine/src/core/objects/Decal.ts`, `packages/engine/src/core/materials/surface/DecalMaterial.ts`
- **Authors/Gurus:** Turánszki János (Wicked Engine); Unity URP and Unreal Engine decal documentation as the industry benchmark
- **Source:**
  - [Forward decal rendering (Wicked Engine, 2017)](https://web.archive.org/web/2020/https://wickedengine.net/2017/10/forward-decal-rendering/)
  - [Decal Renderer Feature reference (Unity URP manual)](https://docs.unity3d.com/Manual/urp/renderer-feature-decal-reference.html)
  - [Decal Actors (Unreal Engine documentation)](https://dev.epicgames.com/documentation/en-us/unreal-engine/decal-actors-in-unreal-engine) and [Decal Materials](https://dev.epicgames.com/documentation/en-us/unreal-engine/decal-materials-in-unreal-engine) (the cited overview page `decals-in-unreal-engine` is only a link hub)
- **Usage:** Our technique is the deferred-style box decal (Unity URP "Screen Space", Unreal deferred decals): a unit box drawn after the opaque pass (back faces only, no depth test or write) whose fragment shader unprojects the already-rendered opaque depth into box space through `clipToBox = inverse(world) * invViewProj` (`computeClipToBox`) and discards everything outside [-0.5, 0.5]; the box x/z become the UV, local +Y is the surface normal. Because the engine has no G-buffer, the decal is lit forward on top of the opaque image (clustered lights, shadows) and blends its own normal onto the buffer normal. No decals on transparents, as in Unity (its decal manual lists "The decal projection does not work on transparent surfaces" as a limitation; Godot and Unreal not checked, UNVERIFIED).
  - **What the Wicked Engine article is and is not:** it describes this box-reads-the-G-buffer approach only as the simple *deferred* method and proposes a different one: decals inserted into the Forward+ light tiles and evaluated inside every object's own shader before the lights (so they can change normal/roughness and also hit transparents), sorted per tile. We do not implement that. We take two points from it: (1) overlapping decals need a strict, deterministic order or they flicker (ours: the static `compareDecals`, priority, then volume, then creation order); (2) the mip-mapping update credited to MJP: feed `SampleGrad` with decal-space derivatives of the surface position instead of implicit derivatives, which are wrong in branching code and across depth discontinuities (ours: the three-tap box-space differences in `g_uvGradX/Y`). The author notes this is slightly blurrier than hardware mips and suggests a constant LOD bias; we have not applied one yet.

### Normal Reconstruction from Depth with Neighbour Selection

- **File:** `packages/engine/src/core/materials/surface/shaders/Decal.frag.wgsl`, `packages/engine/src/core/materials/surface/shaders/Decal.frag.glsl`, `packages/engine/src/renderers/post/shaders/AO.frag.wgsl`, `packages/engine/src/renderers/post/shaders/AO.frag.glsl`
- **Authors/Gurus:** Turánszki János (Wicked Engine)
- **Source:** [Improved normal reconstruction from depth (Wicked Engine, 2019)](https://web.archive.org/web/2020/https://wickedengine.net/2019/09/improved-normal-reconstruction-from-depth/)
- **Usage:** In the decal shaders (fallback when `quality.normalBuffer` is off): for each axis the neighbour (forward or backward) whose depth is closer to the centre pixel is used for the finite difference (`decalNeighbourDelta`), so the tangent vectors never reach across a silhouette; sky neighbours count as infinitely far. The article compares view-space Z (linear distance); we compare the raw depth values, which is monotonic but not identical. The same three taps give the UV gradients for `textureSampleGrad`. The degenerate-cross-product test is relative to the edge lengths, not absolute (see the HBAO finding in ADR 0028).
- **Also used by HBAO:** `AO.frag.wgsl/glsl` use the same per-axis neighbour selection (`neighbourViewPos`). The article's own motivation is the flat geometric normal for SSAO: a normal-mapped normal (such as the one in the normal buffer) lets horizon rays dip below the flat depth surface and over-darkens, which is why HBAO does not read the normal buffer.

### Thin Normal Buffer instead of G-Buffer

- **File:** `packages/engine/src/renderers/WebGPU/managers/NormalOutputWrapper.ts`, `packages/engine/src/renderers/WebGL2/managers/NormalOutputWrapperGL.ts`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/structs.wgsl`; decision in `docs/adr/0028-thin-normal-buffer-mrt.md`
- **Authors/Gurus:** Unity Technologies (URP DepthNormals prepass); Unity manual for the "no decals on transparents" limitation (Godot and Unreal UNVERIFIED)
- **Source:** [Decal Renderer Feature reference, DBuffer vs. Screen Space (Unity URP manual)](https://docs.unity3d.com/Manual/urp/renderer-feature-decal-reference.html)
- **Usage:** The engine stays forward (clustered lighting) and adds only a thin second render target for the world-space shading normal, written by the main pass through a shader wrapper (`fs` renamed to `fs_color` plus an `fs` that also writes `@location(1)`), so material shaders stay untouched. Transparents and skybox run with a masked write (`writeMask: 0`). Unity documents that its DBuffer technique (and the Rendering Layers option) needs a DepthNormal prepass, which is less efficient on tile-based GPUs, and recommends its Screen Space technique for such mobile GPUs; that is about a separate prepass, not our MRT normal target, so it is only an analogy for why mobile needs measuring.

### Normal-Offset Shadow Bias

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/light_calc_pbr.frag.glsl`, `packages/engine/src/renderers/shaders/source/web_gl2/chunks/base_vertex_main.vert.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting.wgsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/lighting_pbr.wgsl`
- **Authors/Gurus:** Jasper Flick (Catlike Coding)
- **Source:** [Directional Shadows (Custom SRP) — Catlike Coding](https://catlikecoding.com/unity/tutorials/custom-srp/directional-shadows/)
- **Usage:** The reference for offsetting the shadow-map sample position along the surface normal (scaled by NdotL) before the light-space transform, instead of only biasing the compared depth value. Separates the fix for shadow acne from depth manipulation, reducing both acne and peter-panning simultaneously across our directional and spot light shadows.

### Temporal Supersampling / TAA (Jitter + History Blend)

- **File:** `packages/engine/src/renderers/post/shaders/HistoryBlend.frag.glsl`, `packages/engine/src/renderers/post/shaders/HistoryBlend.frag.wgsl`, `packages/engine/src/renderers/post/passes/HistoryBlendPassGL.ts`, `packages/engine/src/renderers/post/passes/HistoryBlendPassGPU.ts`, `packages/engine/src/renderers/post/elements/TaaElement.ts`, `packages/engine/src/core/cameras/Camera.ts`, `packages/engine/src/core/SmallWorldMachine.ts`
- **Authors/Gurus:** Brian Karis (Epic Games)
- **Source:** ["High-Quality Temporal Supersampling"](http://advances.realtimerendering.com/s2014/#_HIGH-QUALITY_TEMPORAL_SUPERSAMPLING) — SIGGRAPH 2014, Advances in Real-Time Rendering
- **Usage:** The canonical reference for sub-pixel camera jitter (we use a Halton(2,3) sequence, cycling 16 samples) combined with a history buffer accumulated across frames to reconstruct anti-aliased detail beyond a single frame's sample rate. We implement only the simplified half of the technique — jitter plus an exponential history blend, no motion-vector reprojection or neighborhood clamping — which smooths edges in static/slow scenes but visibly ghosts on fast movement, an accepted trade-off documented in `docs/research/aaa-engine-techniques.md`.

### Accumulation Buffer (Motion Trail / Afterimage Effect)

- **File:** `packages/engine/src/renderers/post/passes/HistoryBlendPassGL.ts`, `packages/engine/src/renderers/post/passes/HistoryBlendPassGPU.ts`, `packages/engine/src/renderers/post/elements/MotionTrailElement.ts`
- **Authors/Gurus:** Paul Haeberli, Kurt Akeley (SGI)
- **Source:** ["The Accumulation Buffer: Hardware Support for High-Quality Rendering"](https://graphics.stanford.edu/courses/cs248-02/haeberli-akeley-accumulation-buffer-sig90.pdf) — SIGGRAPH 1990
- **Usage:** The original paper generalizing "blend this frame with an accumulated buffer of prior frames" beyond anti-aliasing to motion blur, depth-of-field, and soft shadows — the same family of technique as our TAA history blend above, just aimed at a deliberately visible result instead of an invisible one. `MotionTrailElement` reuses the identical `HistoryBlendPassGL`/`HistoryBlendPassGPU` infrastructure as TAA (its own separate instance/history buffer, no camera jitter), tuned with a much higher feedback value so fast-moving objects intentionally leave a ghost/afterimage trail — an honest stylistic effect, not a mislabeled anti-aliasing technique.

### Dual Kawase Bloom (Post-Processing)

- **File:** `packages/engine/src/renderers/post/shaders/BloomDownsample.frag.wgsl`, `packages/engine/src/renderers/post/shaders/BloomUpsample.frag.wgsl`, `packages/engine/src/renderers/passes/PostProcessPass.ts`
- **Authors/Gurus:** Masaki Kawase (2003) and Marius Bjørge (2014)
- **Source:** [Bandwidth-Efficient Rendering (ARM)](https://community.arm.com/cfs-file/__key/communityserver-blogs-components-weblogfiles/00-00-00-20-66/siggraph2015_2D00_mmg_2D00_marius_2D00_notes.pdf)
- **Usage:** Used as the high-performance WebGPU bloom filter. By downsampling using a 13-tap filter and upsampling using a 9-tap tent filter across a mip-chain, this technique produces extremely soft, high-quality glows spanning large screen areas at a fraction of the cost of a traditional Gaussian blur.

### Linear Color Space & Gamma Correctness

- **Authors/Gurus:** Naty Hoffman, Sebastien Lagarde (Frostbite Engine)
- **Source:** SIGGRAPH Presentations & "Moving Frostbite to Physically Based Rendering"
- **Usage:** The law of linear color space: All color textures (albedo) must be converted to linear space (sRGB -> Linear) in the shader before lighting calculations. After all lighting calculations, the result must be converted back to sRGB space (Gamma Correction) before being output to the screen.

### ACES Filmic Tone Mapping (Narkowicz Analytic Fit)

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmAcesNarkowicz`, mode `ACES_FILMIC`)
- **Authors/Gurus:** Krzysztof Narkowicz (2015), Academy of Motion Picture Arts and Sciences (AMPAS)
- **Source:** [ACES Filmic Tone Mapping Curve (Krzysztof Narkowicz)](https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/)
- **Formulas:**
  - $f(x) = \text{saturate}\left(\frac{x(a x + b)}{x(c x + d) + e}\right)$ with $a = 2.51$, $b = 0.03$, $c = 2.43$, $d = 0.59$, $e = 0.14$.
- **Usage:** High-performance, closed-form analytic approximation of the ACES S-curve tone mapping operator. Used across all post-processing passes to map high-dynamic-range HDR radiance to standard display ranges with filmic contrast, preserving hue consistency and smoothly compressing highlights without hard white clamping.

### ACES RRT+ODT (Stephen Hill Fit)

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmAcesHill`, modes `ACES_HILL`, `ACES_HILL_EXPOSURE_BOOST`)
- **Authors/Gurus:** Stephen Hill (MJP BakingLab), AMPAS; exposure-boost variant as in the Khronos glTF Sample Viewer
- **Source:** [BakingLab ACES.hlsl (TheRealMJP)](https://github.com/TheRealMJP/BakingLab/blob/master/BakingLab/ACES.hlsl), [Khronos glTF Sample Renderer](https://github.com/KhronosGroup/glTF-Sample-Renderer)
- **Formulas:**
  - $v = M_{in} c$ (sRGB -> AP1 incl. RRT saturation), $f(v) = \frac{v(v + 0.0245786) - 0.000090537}{v(0.983729 v + 0.4329510) + 0.238081}$, $c' = \text{saturate}(M_{out} f(v))$ (ODT -> sRGB)
  - Exposure boost: input $c / 0.6$ (matches the Narkowicz curve's brightness).
- **Usage:** Closer to the reference ACES 1.x RRT+ODT than the Narkowicz luminance fit: per-channel curve inside AP1 with gamut matrices, so saturated highlights roll off like the reference. ~2x the ALU of Narkowicz.

### AgX (Minimal Polynomial Fit)

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmAgx`, mode `AGX`)
- **Authors/Gurus:** Troy Sobotka (AgX), Benjamin Wrensch (minimal real-time fit); default view transform of Blender 4.x
- **Source:** [Wrensch: "Minimal AgX Implementation" (2023)](https://iolite-engine.com/blog_posts/minimal_agx_implementation), [sobotka/AgX](https://github.com/sobotka/AgX)
- **Formulas:**
  - Inset matrix $M_{in}$, $v = \text{clamp}(\log_2(M_{in} c), -12.47393, 4.026069)$ normalized to [0,1]
  - Contrast: $15.5x^6 - 40.14x^5 + 31.96x^4 - 6.868x^3 + 0.4298x^2 + 0.1191x - 0.00232$
  - Outset $M_{out}$, then $c' = v^{2.2}$ (the fit outputs display-encoded values; decoded to linear before the engine's shared sRGB encode).
- **Usage:** Filmic look with a stable hue and a natural path to white for very bright saturated light (no ACES-style yellow/magenta skew).

### Extended Reinhard (Luminance, White Point)

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmReinhardExtended`, mode `REINHARD_EXTENDED`, `quality.toneMappingWhitePoint` / `ToneMappingElement.whitePoint`)
- **Authors/Gurus:** Erik Reinhard, Michael Stark, Peter Shirley, James Ferwerda
- **Source:** [Reinhard et al.: "Photographic Tone Reproduction for Digital Images" (SIGGRAPH 2002), eq. 4](https://www.cs.utah.edu/docs/techreports/2002/pdf/UUCS-02-001.pdf)
- **Formulas:** $L = 0.2126R + 0.7152G + 0.0722B$, $L' = \frac{L(1 + L / L_w^2)}{1 + L}$, $c' = \text{saturate}(c \cdot L' / L)$.
- **Usage:** Unlike per-channel Reinhard it reaches white ($L = L_w \to 1$) and scales all channels by one factor, so the hue is preserved.

### Filmic Tone Mapping (Hejl / Burgess-Dawson, "Cineon")

- **File:** `packages/engine/src/renderers/shaders/source/shared/tone_operators.glsl`, `packages/engine/src/renderers/shaders/source/shared/tone_operators.wgsl` (forward `forwardToneMap` + post pass), `packages/engine/src/enums/ToneMappingMode.ts` (`tmCineon`, mode `CINEON`)
- **Authors/Gurus:** Jim Hejl, Richard Burgess-Dawson (popularized by John Hable, GDC 2010 "Uncharted 2: HDR Lighting")
- **Source:** [John Hable: Filmic Tonemapping Operators (2010)](http://filmicworlds.com/blog/filmic-tonemapping-operators/)
- **Formulas:** $x = \max(0, c - 0.004)$, $c' = \left(\frac{x(6.2x + 0.5)}{x(6.2x + 1.7) + 0.06}\right)^{2.2}$ -- the fit already contains the 1/2.2 display encode, hence the decode before the engine's sRGB encode (post-pass double encode fixed 2026-11-07).
- **Usage:** Strong filmic contrast with slightly lifted blacks; stylized looks (showcase 14 noir/CRT presets).

### Data-Oriented Design (DOD)

- **Authors/Gurus:** Mike Acton (Insomniac Games, Unity)
- **Usage:** The architectural guideline that data structures (like TypedArrays and flat arrays) should be preferred over OOP and deeply nested objects to avoid CPU cache misses during the rendering loop.

### Component & Behavior Architecture

- **Concepts:** Component-based programming, Unity Behaviors.
- **Usage:** Small World Machine uses a strict behavior-driven architecture where logical components (`Behavior`) are attached directly to nodes like `Object3D` or `Camera` via `.addBehavior()`. This eliminates rigid inheritance structures for controllers (like `OrbitController` or `FPSController`), allowing them to be dynamically composed at runtime.

### Asynchronous Asset Loading

- **Usage:** Provides unified static factories like `Texture.fromUrl()` with promise-based loading. This ensures asynchronous image decoding integrates smoothly into the synchronous render loop, often falling back to a placeholder pixel until the GPU upload is fully complete.

### AAA Rendering Techniques (Research Sources, 2026-09-27)

- **Source:** [AAA-Rendering-Techniken — Wunschliste & Bestand (`docs/research/aaa-engine-techniques.md`)](https://github.com/rottensteiner-stefan/small-world-machine/blob/main/docs/research/aaa-engine-techniques.md)
- **Authors/Gurus (named in research):** Emil Persson (humus.name, clustered shading), Sébastien Hillaire & Frostbite (volumetric rendering, SIGGRAPH 2015), "therealmjp" (shadow-map sampling), Alex Tardif (cascaded shadow maps with soft shadows), XeGTAO/Intel GameDev (ground-truth AO), Valdemir D. (game feel on the web), plus Unreal/Unity/Godot/Babylon.js/three.js documentation.
- **Usage:** Consolidated research on forward lighting, shadows, occlusion culling, volumetric fog and post-processing compared against industry engines. Verified against the live engine on 2026-09-27: implemented items are fixed bestand (clustered lighting, PCSS, CSM polishing, HBAO, simplified TAA, HZB occlusion culling, game feel), remaining items are a maintained wishlist (froxel volumetric fog, full GTAO, LOD, full TAA). The full source list lives in the document's "Quellen" appendix.

### Schlick Phase Function (Henyey-Greenstein Approximation)

- **File:** `packages/engine/src/renderers/post/shaders/LightShafts.frag.glsl`, `packages/engine/src/renderers/post/shaders/LightShafts.frag.wgsl`
- **Authors/Gurus:** Christophe Schlick (1993, *A customizable reflectance model for everyday rendering*)
- **Formulas:**
  - Parameter remapping: $k \approx 1.55 g - 0.55 g^3$
  - Phase function: $p(\theta, k) = \frac{1 - k^2}{4\pi (1 - k \cos\theta)^2}$
- **Usage:** Replaces the computationally heavy Henyey-Greenstein phase function (which requires expensive `pow(..., 1.5)` evaluations per raymarching step). Matches Henyey-Greenstein forward scattering behavior within 10% on atmospheric aerosols ($g \in [0.6, 0.8]$) using solely basic arithmetic.

### Interleaved Gradient Noise (IGN)

- **File:** `packages/engine/src/renderers/post/shaders/LightShafts.frag.glsl`, `packages/engine/src/renderers/post/shaders/LightShafts.frag.wgsl`
- **Authors/Gurus:** Jorge Jimenez (2014, Activision Blizzard, *Next Generation Post Processing in Call of Duty: Advanced Warfare*, SIGGRAPH 2014)
- **Formulas:**
  - $\text{IGN}(x, y) = \text{fract}\left(52.9829189 \cdot \text{fract}(0.06711056 x + 0.00583715 y)\right)$
- **Usage:** High-frequency, deterministic spatio-temporal dither noise used to jitter raymarching starting offsets per pixel. Converts regular step banding artifacts into high-frequency noise that easily blends out with cross-bilateral upsampling and TAA without temporal crawling.

### Depth-Aware Cross-Bilateral Upsampling for Volumetrics

- **File:** `packages/engine/src/renderers/post/shaders/LightShaftsBilateral.frag.glsl`, `packages/engine/src/renderers/post/shaders/LightShaftsBilateral.frag.wgsl`
- **Authors/Gurus:** Johannes Kopf et al. (2007, *Joint Bilateral Upsampling*), Bart Wronski (2014, *Volumetric Fog: Unified, compute shader based solution to atmospheric scattering*, Crytek)
- **Formulas:**
  - Depth weight: $w_i = \exp\left(-\frac{|\Delta z_i|}{\tau}\right)$
  - Edge fallback: If $\sum w_i < \epsilon$, select nearest depth sample: $i_{\text{nearest}} = \arg\min_i |\Delta z_i|$
- **Usage:** Upsamples half-resolution volumetric scattering to full resolution without causing light-bleeding or bright halos across foreground object silhouettes. When sampling across depth discontinuities, foreground pixels reject background fog taps and fall back to the closest depth sample.

### Thin-Lens Depth of Field with Scatter-as-Gather Bokeh

- **File:** `packages/engine/src/renderers/post/elements/DepthOfFieldElement.ts`, `packages/engine/src/renderers/post/shaders/DepthOfField*.frag.{wgsl,glsl}`
- **Authors/Gurus:** Michael Potmesil & Indranil Chakravarty (1981, *A Lens and Aperture Camera Model for Synthetic Image Generation*), Dennis Gustafsson (2018, *Bokeh depth of field in a single pass*), Jorge Jimenez (2014, *Next Generation Post Processing in Call of Duty: Advanced Warfare*), Helmut Vogel (1979, golden-angle disc sampling)
- **Source:** [Bokeh depth of field in a single pass](https://blog.voxagon.se/2018/05/04/bokeh-depth-of-field-in-single-pass.html)
- **Usage:** CoC from the thin-lens equation $c(d) = \frac{A f |d - d_f|}{d (d_f - f)}$, $A = f/N$, converted to pixels via sensor height. A half-res gather over a Vogel (golden-angle) disc accepts each tap whose CoC disc reaches the centre pixel; taps behind the centre are clamped to the centre's own CoC so the blurred background never bleeds over a sharp foreground, while a defocused foreground does bleed over in-focus pixels.

### Split-Sum Specular IBL Approximation & 2D BRDF LUT

- **File:** `packages/tools/src/ibl-gen/IBLShaders.ts`, `packages/tools/src/ibl-gen/ibl-gen.ts`, `.agents/scripts/ibl-bake.ts`, `packages/engine/src/core/showcase/AbstractShowcase.ts`
- **Authors/Gurus:** Brian Karis (Epic Games, 2013)
- **Source:** ["Real Shading in Unreal Engine 4"](https://cdn2.unrealengine.com/Resources/files/2013SiggraphPresentationsNotes-26915738.pdf) — SIGGRAPH 2013 Course: Physically Based Shading in Theory and Practice
- **Usage:** Splits the specular reflection integral of image-based lighting into two precomputable factors: a pre-filtered radiance environment map (GGX importance-sampled across roughness mip levels) and an analytic 2D look-up table (BRDF LUT) indexing the Fresnel scale and bias by $N \cdot V$ and roughness. Enables real-time physically based ambient reflections at 60 FPS in WebGL2 and WebGPU.

### Volumetric Froxel Fog (Frustum-Aligned 3D Voxel Grid & In-Scattering)

- **File:** `packages/engine/src/renderers/shaders/source/web_gpu/compute/froxel_fog.wgsl`, `packages/engine/src/renderers/passes/VolumetricFogPassGPU.ts`, `apps/showcases/39/showcase.ts`
- **Authors/Gurus:** Sébastien Hillaire (Frostbite, 2015), Bart Wronski (2014)
- **Source:** [Physically-based & Unified Volumetric Rendering in Frostbite (SIGGRAPH 2015)](https://www.ea.com/frostbite/news/physically-based-unified-volumetric-rendering-in-frostbite)
- **Usage:** Generates unified 3D volumetric fog by dividing the view frustum into exponential depth slices coupled to the clustered light lists (ADR 0007). In-scattering and extinction from point, spot, and directional lights are computed in a WebGPU compute pass using Henyey-Greenstein/Schlick phase functions, integrated along depth, and composited into the scene buffer before tone mapping.

### Two-Phase Hierarchical-Z (HZB) Occlusion Culling

- **File:** `packages/engine/src/renderers/shaders/source/web_gpu/compute/instance_cull.wgsl`, `packages/engine/src/renderers/shaders/source/web_gpu/compute/hzb_visibility_test.wgsl`, `packages/engine/src/renderers/WebGPU/managers/InstanceFieldSystem.ts`, `packages/engine/src/renderers/WebGPU/managers/HzbOcclusionSystem.ts`
- **Authors/Gurus:** Graham Wihlidal (Frostbite / EA, GDC 2016), Ulrich Haar & Sebastian Aaltonen (Ubisoft, SIGGRAPH 2015), Michael Mara & Morgan McGuire (JCGT 2013)
- **Source:**
  - [Optimizing the Graphics Pipeline with Compute (Wihlidal, GDC 2016)](https://www.gdcvault.com/play/1023109/Optimizing-the-Graphics-Pipeline-with)
  - [GPU-Driven Rendering Pipelines (Haar & Aaltonen, SIGGRAPH 2015)](https://advances.realtimerendering.com/s2015/aaltonenhaar_siggraph2015_combined_final_footer_220dpi.pdf)
  - [2D Polyhedral Bounds of a Clipped, Perspective-Projected 3D Sphere (Mara & McGuire, JCGT 2013)](https://jcgt.org/published/0002/02/05/)
- **Formulas / Architecture:**
  - Single-phase (`cullMode == 1`): frustum + projected-size survivors are tested against the previous frame's max-depth HZB pyramid (`prevVp`) using conservative projected sphere bounds (Mara & McGuire) or wind-expanded yaw-invariant vertical cylinder / 8-corner world AABB bounds, testing at `mip = min(ceil(log2(max(rectPx.x, rectPx.y))), mipCount - 1)` so four texel loads cover any screen-space footprint (`nearDepth <= farthestInFootprint`).
  - Two-phase (`cullMode == 2`): Phase 1 appends prev-frame HZB rejects to `fieldPhase2.indices`; after `DepthPrePassGPU` + current-frame HZB pyramid rebuild (`FieldHzbBuildPassGPU`), `finalizePhase2Args` + `cullInstancesPhase2` re-test rejects against the current-frame HZB (`global.vp`), depth-patch rescued survivors (`depthLoadOp: "load"`, `depthCompare: "less-equal"`), and draw rescued color in `MainRenderPass` (`depthCompare: "equal"`).
- **Usage:** Eliminates single-phase HZB disocclusion popping on camera movement without CPU readback (`InstanceField` ADR 0059 Step 3 S3) and tightens bounding-footprint coverage for elongated vegetation canopies and `BoundingType.BOX` objects (`HzbOcclusionSystem`).

### Continuous Distance-Dependent LOD (CDLOD) Quadtree Mesh

- **File:** `packages/engine/src/geometry/WaterQuadtree.ts`
- **Authors/Gurus:** Filip Strugar (2009 / *Journal of Graphics, GPU, and Game Tools* 2010)
- **Source:** [Continuous Distance-Dependent Level of Detail for Rendering Heightmaps (CDLOD)](https://aggrobird.com/files/cdlod_latest.pdf)
- **Formulas / Architecture:** Subdivides a root XZ tile hierarchy recursively when the Euclidean distance from `(cameraX, cameraZ)` to a node's nearest 2D XZ point drops below `lodRanges[level]` (`level > 0`), enforcing a strict 2:1 neighbor-level delta across shared tile boundaries and collapsing T-junctions deterministically at coarse-to-fine seams (`WaterQuadtree.buildForCamera()`).
- **Usage:** Generates watermarked, zero-T-junction, camera-adaptive horizontal surface meshes within `Uint16Array` index limits for `WEB_GL1`/`WEB_GL2`/`WEB_GPU` water planes.

### Octahedral Impostors & Multi-View Atlas Baking

- **File:** `packages/vegetation-extras/src/impostors/OctahedralImpostor.ts`
- **Authors/Gurus:** Ryan Brucks (Epic Games, *ImpostorBaker*, 2018); Zina H. Cigolle et al. (*JCGT* 2014)
- **Source:** [ShaderBits — Octahedral Impostors (Ryan Brucks, 2018)](https://shaderbits.com/blog/octahedral-impostors); [A Survey of Efficient Representations for Independent Unit Vectors (JCGT 2014)](https://jcgt.org/published/0003/02/01/)
- **Formulas / Architecture:**
  - Hemi-octahedral projection maps the upper hemisphere $y \ge 0$ cleanly onto $[0,1]^2$ via $(u', v') = (x + z, x - z)$, while full-octahedral folds negative-$Y$ directions identically to Cigolle et al. (2014).
  - Runtime fragment reconstruction finds the enclosing simplex cell corners, computes 3-tap barycentric weights (`sampleOctahedralTriangle`), applies depth-channel parallax correction along the local view ray, and evaluates stored object-space normals against directional/ambient lighting (`OctahedralImpostorMaterial`, ADR 0059 Step 3).
- **Usage:** Renders mid-distance vegetation trees as single quads across WebGPU, WebGL2, and WebGL1 before handing off to `CanopyShell` (ADR 0059 Step 4).

## Graphics APIs (WebGPU / WebGL)

### W3C WebGPU Specification

- **Source:** [WebGPU W3C Working Draft](https://www.w3.org/TR/webgpu/)
- **Usage:** The absolute single source of truth for WebGPU mechanisms. It establishes the strict validation rules and explicit resource requirements (e.g., why `GPUTextureUsage` must be exactly defined before an operation like `copyTextureToTexture` can be executed).

### WebGPU Fundamentals

- **Authors/Gurus:** Gregg Tavares
- **Source:** [WebGPU Fundamentals](https://webgpufundamentals.org/)
- **Usage:** An excellent source for understanding the conceptual difference between implicit state (WebGL) and explicit pipelines/layouts (WebGPU). Serves as a template for best practices around texture bindings, memory alignments (Uniforms/UBOs), and the safe handling of render passes.

### Tour of WebGPU

- **Authors/Gurus:** Alain Galvan
- **Source:** [Raw WebGPU (Tour of WebGPU)](https://alain.xyz/blog/raw-webgpu)
- **Usage:** Serves as an important architectural reference for understanding bind group layouts, command buffer encoding, and mapping concepts like Vulkan/Metal/D3D12 to the web standard.

## Image Processing & Texture Generation

### Perlin Noise (2D Noise)

- **File:** `public/tools/splatter-gen.html` (as well as engine noise in `packages/engine/src/utils/Noise.ts`)
- **Authors/Gurus:** Ken Perlin (1985 / Improved Noise 2002)
- **Source:** [Making Noise (Ken Perlin)](https://mrl.cs.nyu.edu/~perlin/doc/oscar.html)
- **Usage:** 2D Perlin noise is used to calculate soft, organic disturbances and ripples on circles (Noise Warp). This creates natural-looking splash edges for liquids and mud splatters from simple geometric shapes.

### Liquid Metaballs (Liquid Blobs)

- **File:** `public/tools/splatter-gen.html`
- **Authors/Gurus:** James Blinn (1982)
- **Usage:** The physical concept of metaballs describes organically merging spherical surfaces. In the splatter generator, we draw multiple circles on an offscreen canvas, blur them (density field), and cut them off sharply using a threshold (alpha thresholding). This allows adjacent drops to merge into each other like liquids.

### Box-Blur

- **File:** `public/tools/splatter-gen.html`, `public/tools/pbr-gen.html`
- **Usage:** To simulate Gaussian blur on pixel arrays, a two-stage, linear box-blur (horizontal and vertical pass) is implemented in pure JavaScript. This enables extremely fast real-time image smoothing with O(N) complexity (independent of the radius).

### Normal Map Generation (Sobel Filter)

- **File:** `public/tools/pbr-gen.html`
- **Authors/Gurus:** Irwin Sobel (1968)
- **Source:** Sobel operators for image segmentation / edge detection.
- **Usage:** The normal map is generated by calculating the derivatives of the height map in the X and Y directions using a discrete 3x3 Sobel convolution kernel. The normal vector is calculated from n = normalize(-dx _ s, -dy _ s, 1.0) and encoded into RGB color values in the range [0, 255].

### Sigmoidal Contrast (Specular S-Curves)

- **File:** `public/tools/pbr-gen.html`
- **Source:** ImageMagick `-sigmoidal-contrast` function.
- **Usage:** To raise highlights softly but with high contrast, a sigmoidal curve function f(x) = 1 / (1 + exp(-c \* (x - t))) is applied to the brightness values. This prevents hard clipping and simulates more realistic specular behavior.

### Laplacian Crevice Cavity Mapping (Ambient Occlusion)

- **File:** `public/tools/pbr-gen.html`
- **Source:** Discrete Laplace filters / edge operators.
- **Usage:** To approximate local self-shadowing (ambient occlusion / crevices), the curvature (second derivative) of the height values is calculated using a Laplace kernel (4 \* center - sum(neighbors)). This highlights depressions and crevices, which are multiplied with a blurred macro height map.

### Planckian Locus & Thermal Blackbody Radiation

- **File:** `packages/engine/src/core/colors/Color.ts`, `packages/vfx-extras/src/affectors/ThermalCoolingAffector.ts`
- **Authors/Gurus:** Max Planck (1900), Tanner Helland (2012)
- **Source:** [Tanner Helland: "How to Convert Temperature (K) to RGB: Algorithm and Code"](https://tannerhelland.com/2012/09/18/subtractive-color-temperature-algorithm.html)
- **Usage:** Used in `Color.fromTemperature()` and `Color.blackbody()` to compute physically accurate thermal radiation spectra, star temperatures, and glowing accretion disk colors across temperature gradients from $1000\,\text{K}$ to $40000\,\text{K}$.

### FLIP (Flicker, Image Quality, and Perceptual)

- **File:** `.agents/scripts/lib/veg-flip.mjs` (showcase 51 ground-truth comparison + golden pipeline)
- **Authors/Gurus:** Pontus Andersson, Jim Nilsson, Tomas Akenine-Möller (NVIDIA Research + Chalmers, SIGGRAPH 2020)
- **Source:** [FLIP: A Difference Estimator for Image Comparisons](https://research.nvidia.com/publication/2020-07_flip-difference-estimator-image-comparisons) (MIT-licensed reference implementation)
- **Usage:** Perceptual image-difference metric (flicker, color, and spatial artifacts; HDR-aware) used by `veg-bench.mjs --truth` to compare ground-truth captures against per-path renders on showcase 51. Tolerances are perceptual rather than raw pixel deltas.

## Assets & Fonts


### Damaged Helmet (glTF PBR Sample Model)

- **File:** `apps/showcases/13/assets/DamagedHelmet.glb`, `apps/showcases/13/assets/LICENSE.md`, `apps/showcases/13/assets/README.md`, `apps/showcases/13/assets/metadata.json`
- **Authors/Gurus:** theblueturtle_ (original model), ctxwing (rebuild & conversion to glTF)
- **Source:** [Khronos glTF-Sample-Assets: "DamagedHelmet"](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/DamagedHelmet) (glTF-Binary variant)
- **License:** © 2016 theblueturtle_, [CC-BY-NC-4.0](https://creativecommons.org/licenses/by-nc/4.0/legalcode) (earlier version of the model); © 2018 ctxwing, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode) (rebuild/conversion). Both licenses apply combined — non-commercial use with attribution.
- **Usage:** The de-facto industry-standard glTF 2.0 PBR reference model (full metallic-roughness workflow with albedo, normal, ORM, and emissive maps) used in Showcase 13 to validate `GltfLoader` and PBR shading against a known-good asset across all three renderers.

### Glass Broken Window (glTF Transmission Sample Model)

- **File:** `apps/showcases/36/assets/GlassBrokenWindow.glb`, `apps/showcases/36/assets/LICENSE.md`, `apps/showcases/36/assets/README.md`, `apps/showcases/36/assets/metadata.json`
- **Authors/Gurus:** Wayfair / Eric Chadwick
- **Source:** [Khronos glTF-Sample-Assets: "GlassBrokenWindow"](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/GlassBrokenWindow) (glTF-Binary variant)
- **License:** © 2023 Wayfair, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode).
- **Usage:** The official Khronos reference asset for combining `KHR_materials_transmission` (real glass refraction) with `alphaMode:"MASK"` (jagged cutout holes for the missing shards). Used in Showcase 36 to validate `GltfLoader`'s alpha-tested transparent material path against a known-good glTF sample across all three renderers.

### ABeautifulGame (glTF Complex PBR & Transmission Benchmark Model)

- **File:** `apps/showcases/50/showcase.ts`, `apps/showcases/50/ChessSet.ts`, `public/assets/ABeautifulGame.glb`
- **Authors/Gurus:** Wayfair LLC (original 3D asset design & modeling), Khronos 3D Formats Working Group
- **Source:** [Khronos glTF-Sample-Assets: "ABeautifulGame"](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/ABeautifulGame) (glTF-Binary with Draco + KTX2)
- **License:** © 2022 Wayfair LLC, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode).
- **Usage:** High-complexity glTF 2.0 multi-material stress-test scene (1.5 million triangles, 41 MB compressed) combining textured marble (white & black), metallic gold inlays, clear glass refraction (`KHR_materials_transmission`), solid emerald volumetric glass absorption (`KHR_materials_volume`), and baked contact ambient occlusion maps. Used in Showcase 50 for interactive piece interaction and as the ground-truth benchmark for radiometric and shader parity against the Khronos glTF Sample Viewer.

### Race Future (Hover Car Model, Showcase 30)

- **File:** `apps/showcases/30/assets/car/race-future.glb`, `apps/showcases/30/assets/car/Textures/colormap.png`, `apps/showcases/30/assets/car/License.txt`
- **Authors/Gurus:** Kenney (www.kenney.nl)
- **Source:** [Kenney: "Car Kit"](https://kenney.nl/assets/car-kit) (GLB format)
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — public domain, no attribution required (credited here anyway).
- **Usage:** Replaces Showcase 30's original hand-built box-primitive "hover car" placeholder with a real low-poly vehicle mesh, re-skinned with the showcase's own neon-emissive materials.

### Cyberpunk Facade, Asphalt & Night Sky IBL (Showcase 30 Textures)

- **File:** `apps/showcases/30/assets/asphalt_*.webp`, `apps/showcases/30/assets/facade_*.webp`, `apps/showcases/30/assets/ibl/*`
- **Source:** Generated via Gemini (`gemini-3.1-flash-image`) and baked into full PBR maps (diffuse, normal, roughness, emissive) and IBL cubemaps/LUT via Small World Machine's `.agents/scripts/ibl-bake.ts`:
  - `facade_*`: Modular cyberpunk high-rise elevation with glowing warm yellow and cyan window apertures (emissive map isolating windows).
  - `asphalt_*`: Gritty wet tarmac with subtle aggregate texture and wet sheen specular response.
  - `ibl/*`: 360-degree equirectangular rainy cyberpunk city night sky with deep indigo zenith, distant magenta/cyan horizon haze and skyscraper silhouette baked to specular prefilter mips, diffuse irradiance and BRDF LUT.
- **Usage:** Provides atmospheric, dark, specular-rich PBR textures for Showcase 30 ("The Rain-Drenched Cyberpunk Albedo: Screen-Space Reflections & Neon Wetness").

### 360-Degree Milky Way Panorama (`eso0932a`)

- **File:** `apps/showcases/22/assets/milkyway.webp`, `apps/showcases/22/showcase.ts`
- **Authors/Gurus:** Serge Brunier, Frédéric Tapissier / European Southern Observatory (ESO)
- **Source:** [ESO - 360-degree Panorama of the Southern Sky (eso0932a)](https://www.eso.org/public/images/eso0932a/)
- **License:** [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)

### ambientCG Marble006 & Metal008 (Showcase 27 PBR Textures)

- **File:** `apps/showcases/27/assets/marble_black_*.webp`, `apps/showcases/27/assets/bronze_*.webp`
- **Authors/Gurus:** Lennart Demes / ambientCG
- **Source:** [ambientCG - Marble006](https://ambientcg.com/view?id=Marble006) and [ambientCG - Metal008](https://ambientcg.com/view?id=Metal008)
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — Public Domain Dedication.
- **Usage:** Provides CC0 photorealistic PBR texture sets (diffuse, normal, roughness, and metalness maps) for Showcase 27 ("Shadow Sanctuary"): `Marble006` creates the dark polished temple floor and central pedestal with gold veins; `Metal008` gives the armillary sphere authentic warm bronze metallic reflections under clustered spotlights and IBL.

### Procedural Rodent Grooming FSM & Spline Wave Kinematics (`RatGroomingBehavior`)

- **File:** `packages/engine/src/behaviors/creatures/RatGroomingBehavior.ts`, `packages/engine/src/behaviors/creatures/GroomingRat.ts`
- **Concept:** Procedural rodent grooming state machine (Finite State Machine) combining Lissajous paw scrubbing trajectories with phase-delayed spline wave propagation for multi-segment tails.
- **Formulas:**
  - _Face/Whisker Scrubbing Trajectory:_ $x(t) = \pm 0.015 + \sin(18t) \cdot 0.008$, $y(t) = 0.125 + \cos(18t) \cdot 0.014$ synchronized with resonant head nodding ($\Delta \theta_X = 0.12 + 0.06 \sin(18t)$).
  - _Phase-Shifted Tail Wave Kinematics:_ $\theta_Y(s, t) = \sin(2.8t + s \cdot 0.75) \cdot (0.16 + s \cdot 0.09)$ across $s \in [0, 5]$ cylinder vertebra nodes to achieve organic whip/serpentine momentum without skeletal skinning.
- **Usage:** Provides lightweight, zero-rigging procedural living creature ambient animations running at 60 FPS with zero bundle overhead.

### Poly Haven "Jacaranda Tree" (Showcase 51 textured species, ADR 0059)

- **File:** `apps/showcases/51/assets/jacaranda_LOD0..3.glb`, `jacaranda_albedo_0.jpg` (branches), `_1.jpg` (trunk), `_2.png` (leaves, diffuse + separate leaf alpha merged to RGBA), `jacaranda.species.json`; per-file checksums in `apps/showcases/51/assets/MANIFEST.json`. Loaded via showcase 51 `?tree=jacaranda`.
- **Authors/Gurus:** Rico Cilliers (scan/model), Rob Tuytel (guidance) — [polyhaven.com/a/jacaranda_tree](https://polyhaven.com/a/jacaranda_tree).
- **License:** [CC0](https://creativecommons.org/publicdomain/zero/1.0/) (Poly Haven, all assets CC0); attribution optional, credited here.
- **Conversion notes:** source = 1k glTF (3.86 M tris: branches 1.23 M, trunk 230 k, leaf cards 2.40 M in 116 k islands) baked by `swm species` (`packages/tools/src/core/species.ts`; reproduces the committed LOD GLBs byte-identically from the original, the leaf albedo now from the lossless PNG diffuse; first baked by the local prototype `.agents/scripts/local/veg-tree-bake.ts`, backed up with the originals): leaf-card islands only thinned by a stable hash (kept cards scaled by `sqrt(0.2/keep)`, cap 8; never simplified), small twig islands (< 150 tris) thinned unscaled, limbs + trunk simplified with meshoptimizer `Permissive`; COLOR_0 rewritten to white + foliage mask. Chain LOD0..3 = 140 789 / 41 632 / 13 294 / 3 989 tris.
- **Originals duty (ADR 0058):** originals + bake tool on Google Drive `Small-World-Machine/small-world-machine/apps/showcases/51/raw/polyhaven/jacaranda_tree/` (+ `.agents/scripts/local/veg-tree-bake.ts`), sha256 in that folder's `MANIFEST.txt`; local staging `apps/showcases/51/raw/` is git-ignored.

### Kenney CC0 Vegetation Kit (Showcase 51, ADR 0059 P0 Baseline)

- **File:** `apps/showcases/51/assets/*.glb` (21 files, 218 KB total; full per-file manifest + checksums: `apps/showcases/51/assets/MANIFEST.json`), usage contract for the scene: `apps/showcases/51/assets/README.md`. License texts shipped: `LICENSE-kenney-nature-kit.txt`, `LICENSE-kenney-foliage-sprites.txt`.
- **Authors/Gurus:** Kenney ([www.kenney.nl](https://www.kenney.nl))
- **Sources (both verified CC0):**
  - [Kenney: Nature Kit](https://kenney.nl/assets/nature-kit) v2.1 (2020-04-29) — 17 low-poly models (`Models/GLTF format/*.glb`): 3 tree species LOD0 `tree_pineTallA.glb` (78 tris, conifer) / `tree_oak.glb` (196 tris) / `tree_detailed.glb` (402 tris); ground cover `grass.glb` 132, `grass_large.glb` 224, `grass_leafs.glb` 36, `flower_yellowA/redA/purpleA.glb` 76 each; debris `log.glb` 200, `log_large.glb` 96, `log_stack.glb` 184, `rock_smallA.glb` 16, `rock_smallFlatA.glb` 20, `mushroom_red.glb` 48, `mushroom_tan.glb` 48, `tree_pineGroundA.glb` 82 (wrecked stump). Source download `kenney_nature-kit.zip` sha256 `fa7974a0d342bfe63c38664ba9f8ec1a4aab8ea25f099bdc56870e33588c4d9d`.
  - [Kenney: Foliage Sprites](https://kenney.nl/assets/foliage-sprites) (2020-02-08) — source sprites `PNG/Flat/sprite_0001/0020/0040/0050.png` for the 4 alpha-cutout cards. Source download `kenney_foliage-sprites.zip` sha256 `8e3e944acaa731a90e0b004846d2ce99ee8a65d5479b4c2f421cab7cdde128e5`.
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — verified from the verbatim `License.txt` inside each zip; public domain, attribution optional (credited here anyway).
- **Conversion notes (veg-p0 T2, Frank):**
  - Kenney GLBs shipped as **uncompressed core glTF 2.0 GLB, no Draco/KTX2** (deterministic measurement baseline, ADR 0059 step 0). Source ships `extensionsUsed: KHR_materials_unlit` **file-level only** (no per-material extension) → the engine parses them as PBR-lit; `metallicFactor` normalized `1 → 0` (roughness `1`) via `.agents/scratches/glb-normalize.mjs` so they render as matte lit props, not bare metal. Geometry byte-identical.
  - `card_grass.glb` / `card_flower_a.glb` / `card_bush.glb` / `leaf_pile.glb` self-built (`.agents/scratches/glb-cards.mjs`): crossed upright or ground quads, `alphaMode MASK` + `doubleSided`, **WebP textures embedded via `EXT_texture_webp`** (engine-internal extension). Sprites trimmed + downscaled to ≤512² and encoded lossy WebP q90 / alpha_q100 (`cwebp`), per repo WebP convention C9.
  - No LOD chain exists in the Kenney source (LOD0 only) — P2 `swm lod` (meshoptimizer) will generate LODs.
  - **Originals duty (ADR 0058):** both zips kept out of git; back up to Google Drive (`small-world-machine-assets/…`). Raw sprites/PNG intermediates in `.agents/scratches/`.
- **Usage:** Showcase 51 forest P0 measurement baseline (ADR 0059 step 0 / P0-2). Dominant instance population: opaque low-poly tufts + flowers + debris (tier-1 polycounts, 16–224 tris) plus 4 alpha-cutout cards (2–4 tris) as the only alpha-masked population. Verified: all 21 GLBs engine-side-parse through `GltfLoader` (geometry + materials; card WebP resolves to `diffuseMap`). Browser/GPU rendering not verified by T2 (Erin/Charly runtime gate).

### Poly Haven `dark_rock` & `blue_metal_plate` + ambientCG `Metal046B` (Showcase 53 4K PBR Textures)

- **File:** `public/assets/showcases/53/textures/armor_{albedo,normal,roughness,metallic,ao}.webp`, `public/assets/showcases/53/textures/trim_{albedo,normal,roughness,metallic}.webp`, `public/assets/showcases/53/textures/rock_{albedo,normal,roughness,ao}.webp`
- **Authors/Gurus:** Poly Haven (`dark_rock`, `blue_metal_plate`), Lennart Demes / ambientCG (`Metal046B`)
- **Sources (verified CC0, downloaded 2026-11-18):**
  - [Poly Haven: dark_rock](https://polyhaven.com/a/dark_rock) — 4K PNG PBR maps (`diff.png`, `nor_gl.png`, `rough.png`, `ao.png`, `disp.png`).
  - [Poly Haven: blue_metal_plate](https://polyhaven.com/a/blue_metal_plate) — 4K PNG PBR maps (`diff.png`, `nor_gl.png`, `rough.png`, `ao.png`).
  - [ambientCG: Metal046B](https://ambientcg.com/view?id=Metal046B) — `Metal046B_4K-PNG.zip` (`metal046b.zip` sha256 `e36ecae415fda618f7a7142f903f824c5c9e7b5dde3d16b8896156afccfe773a`).
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — Public Domain Dedication.
- **Derivation & Runtime Packaging:** Baked in headless Blender 5.3.0 Cycles (`bake_4k_textures.py`) from periodic `3×3` high-poly hard-surface plates/grates/louvers (`armor_*` `14 m` tile, `trim_*` `8 m` tile) and 4D-torus seamless strata overlays (`rock_*`), then encoded to `4096×4096` WebP (`-q 92` for albedo, `-lossless` for tangent normal/roughness/metallic/AO) in `public/assets/showcases/53/textures/` (Git LFS tracked via `.gitattributes`, served at runtime via `/assets/showcases/53/textures/*.webp`).
- **Originals duty (ADR 0058):** 4K source PNGs, `metal046b.zip`, and Blender bake/build scripts are kept out of git and backed up in Google Drive `Small-World-Machine/small-world-machine/apps/showcases/53/raw/` with `sha256` entries in `MANIFEST.txt`.

### Daniel Andersson: "Star Wars: TIE/ln Fighter" (Showcase 53 Hex-Wing Fighter)

- **File:** `public/assets/showcases/53/models/hex_wing_fighter.glb`
- **Authors/Gurus:** Daniel Andersson ([sketchfab.com/DanielAndersson](https://sketchfab.com/DanielAndersson))
- **Source:** [Sketchfab: Star Wars: TIE/ln Fighter](https://sketchfab.com/3d-models/star-wars-tieln-fighter-79d9403f15334c129ea5454daffe6b5c) (via `EdoEdoEdo/Death-Star-Promo` mirror; `tie_andersson.glb` sha256 `6f6dd787356a78fc36d3ad0c19a86c1a2b928d03d81275a87278eb7e531acc37`).
- **License:** [CC BY 4.0 (Creative Commons Attribution 4.0)](https://creativecommons.org/licenses/by/4.0/) — attribution required (credited here and in `apps/showcases/53/docs/log.md`); adapted for Showcase 53 as _Hex-Wing Fighter_.
- **Derivation & Runtime Packaging:** Processed in headless Blender 5.3.0 (`build_tie_blender.py`): removed hidden interior screen mesh, normalized to `8.82 m` wing height facing `-Z` with cockpit origin `(0, 0, 0)`, partitioned palette UVs cleanly into 5 sub-meshes (`HexWingHull` `7,598`, `HexWingDarkTrim` `2,400`, `HexWingCockpit` `171`, `HexWingEngines` `156`, `HexWingSolar` `40`; `10,365` tris total, `574 KB` GLB), and instanced 16× from Showcase 53 hangar ceiling clamp pylons (`fortress.glb`).
- **Originals duty (ADR 0058):** `tie_andersson.glb` and `build_tie_blender.py` are kept out of git and backed up in Google Drive `Small-World-Machine/small-world-machine/apps/showcases/53/raw/ships/` with `sha256` entries in `MANIFEST.txt`.

### tegnemaskin: "Star Wars Lambda Imperial Shuttle" (Showcase 53 Tri-Wing Shuttles)

- **File:** `public/assets/showcases/53/models/tri_wing_shuttle.glb`, `public/assets/showcases/53/models/tri_wing_shuttle_flight.glb`, `public/assets/showcases/53/textures/shuttle_{albedo,normal,roughness}.webp`
- **Authors/Gurus:** tegnemaskin ([sketchfab.com/tegnemaskin](https://sketchfab.com/tegnemaskin))
- **Source:** [Sketchfab: Star Wars Lambda Imperial Shuttle](https://sketchfab.com/3d-models/star-wars-lambda-imperial-shuttle-4db774b7ea41489ca7bb683ed0f0b60a) (via `EdoEdoEdo/Death-Star-Promo` mirror; `lambda_tegnemaskin.glb` sha256 `134e6c592b8e1df92cdbd228fd8c07c2d60d60cf11d34a57929d6ed782147c42`).
- **License:** [CC BY 4.0 (Creative Commons Attribution 4.0)](https://creativecommons.org/licenses/by/4.0/) — attribution required (credited here and in `apps/showcases/53/docs/log.md`); adapted into landed and flight _Tri-Wing Shuttle_ configurations for Showcase 53.
- **Derivation & Runtime Packaging:** Processed in headless Blender 5.3.0 (`build_shuttle_blender.py`): scaled (`SCALE = 2.82`, `-Z` forward, `minY = 0.000`, landed `21.50 × 18.44 × 22.09 m` for `1.11 m` ceiling clearance in the `23.20 m` hangar), trimmed inner hinge-cam geometry (`|x| < 1.655 * SCALE`) for clean `120°` wing folding, added retractable landing skids, twin blaster cannons, recessed rear ion manifolds (`ShuttleEngines`), and smoked viewport canopies (`ShuttleVisor`), stripped duplicate UV layers down to single `UVMap`, decimated per part (`13,140` tris landed / `14,207` tris flight), and Cycles-baked a shared `1024×1024` tangent-space PBR WebP atlas (`shuttle_albedo.webp`, `shuttle_normal.webp`, `shuttle_roughness.webp`).
- **Originals duty (ADR 0058):** `lambda_tegnemaskin.glb` and `build_shuttle_blender.py` are kept out of git and backed up in Google Drive `Small-World-Machine/small-world-machine/apps/showcases/53/raw/ships/` with `sha256` entries in `MANIFEST.txt`.

### Iar & Quaternius: "Stormtroopers" & "Ultimate Modular Characters" (Showcase 53 Space Trooper)

- **File:** `public/assets/showcases/53/models/deck_props.glb` (`SpaceTrooperArmor`, `SpaceTrooperUnder`, `SpaceTrooperVisor`, `SpaceTrooperGear`, `CommanderCape`, `CommanderCapeTrim`)
- **Authors/Gurus:** Iar ([blendswap.com/profile/1322660](https://blendswap.com/profile/1322660), archived by `Books` on Printables) and Quaternius ([quaternius.com](https://quaternius.com))
- **Source:** [Printables #290968: Stormtroopers](https://www.printables.com/model/290968-stormtroopers) (mirror of [BlendSwap #28680](https://blendswap.com/blend/28680); `iar_stormtroopers.blend` sha256 `5f5c02d1aa849fe47660a660a37499dea98fbad385683273d5c971fdbba98049`) and [Quaternius: Ultimate Modular Characters](https://quaternius.com) (`Gun_SMG.glb` sha256 `69df22d1aa8603d66366d20c46755cca2a19e1cabe8c1db1b72edb491ae48699`)
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — Public Domain Dedication (3D creator copyright waived under CC0; underlying franchise character design belongs to its respective IP holder).
- **Derivation & Runtime Packaging:** Posed `metarig` humanoid armature from T-pose into a disciplined low-ready rifle stance in headless Blender 5.3.0 (`build_fortress_blender.py -- --only-deck-props`), cleared deform vertex groups, gently decimated while preserving material/UV seams, fitted a magazine-trimmed Quaternius CC0 blaster carbine (`Gun_SMG.glb`), normalized to `1.82 m` height (`minY = 0.000`, `+Z` forward, `12,820` tris), and separated cleanly by material into 4 auto-instanced nodes (`SpaceTrooperArmor`, `SpaceTrooperUnder`, `SpaceTrooperVisor`, `SpaceTrooperGear`) in `deck_props.glb`.
- **Originals duty (ADR 0058):** `iar_stormtroopers.blend`, `Gun_SMG.glb`, and `build_fortress_blender.py` are kept out of git and backed up in Google Drive `Small-World-Machine/small-world-machine/apps/showcases/53/raw/props/` with `sha256` entries in `MANIFEST.txt`.

## Shaders & Procedural Art

### Star Nest (Volumetric Cosmic Raymarching)

- **File:** `apps/showcases/23/showcase.ts` (SHADERTOY_STAR_NEST)
- **Authors/Gurus:** Kali
- **Source:** [Star Nest on Shadertoy](https://www.shadertoy.com/view/XlfGRj)
- **Usage:** This iconic Shadertoy creates a stunning, volumetric deep-space effect using iterative distance folding. It beautifully demonstrates how WebGL2 handles heavy loops and spatial transformations on our dynamic billboards.

### Neon Fractal (Kishimisu)

- **File:** `apps/showcases/23/showcase.ts` (COMPUTETOYS_KISHIMISU and SHADERTOY_FRACTAL)
- **Authors/Gurus:** Kishimisu
- **Source:** [An introduction to Shader Art Coding](https://www.youtube.com/watch?v=f4s1h2YETNY)
- **Usage:** This hypnotic, colorful fractal shader is a direct adaptation of Kishimisu's legendary shader art tutorial. It uses space folding, sine-wave color palettes, and iterative distance field manipulation to create an infinitely zooming neon landscape. A masterpiece of procedural math, featured in both the WebGL2 and WebGPU galleries!

### Plasma (GLSLSandbox)

- **File:** `apps/showcases/23/showcase.ts` (GLSLSANDBOX_PLASMA)
- **Source:** Generic / Public Domain (GLSLSandbox)
- **Usage:** A classic, foundational plasma effect built using overlaid sine/cosine waves and time offsets. It serves as a minimalist, high-performance reference implementation for WebGL2 custom materials.

### Raymarching & SDFs

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/sdf_math.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/sdf_math.wgsl`, `packages/vfx-extras/src/affectors/SdfColliderAffector.ts`, `apps/showcases/24/showcase.ts`
- **Authors/Gurus:** Inigo Quilez
- **Source:** [Inigo Quilez - Distance Functions (`distfunctions`)](https://iquilezles.org/articles/distfunctions/) and [Smooth Minimum (`smin`)](https://iquilezles.org/articles/smin/)
- **Formulas:**
  - Quadratic Polynomial Smooth Minimum: $\text{smin}(a, b, k) = \min(a, b) - \frac{\max(k - |a - b|, 0)^2}{4k}$
  - Tetrahedral Finite-Difference Gradient: $\nabla \phi(\mathbf{p}) \approx \sum_{i=1}^{4} \mathbf{k}_i \phi(\mathbf{p} + \varepsilon \mathbf{k}_i)$ over the 4 vertices $\mathbf{k}_i \in \{(1,-1,-1), (-1,-1,1), (-1,1,-1), (1,1,1)\}$ (4 evaluations instead of 6 central differences).
  - Coulomb Impulse-Momentum Collision Response: $\mathbf{v}' = \mathbf{v}_t \cdot \max\left(0, 1 - \mu \frac{(1 + \epsilon)|v_n|}{\|\mathbf{v}_t\|}\right) - \epsilon v_n \mathbf{n}$
- **Usage:** Provides core Signed Distance Field (SDF) mathematical primitives (sphere, box, torus, cylinder, capsule, plane), polynomial smooth CSG operators (smooth union, subtraction, intersection), and domain modifiers across WebGL2/WebGPU shaders as well as zero-GC CPU particle collision (`SdfColliderAffector` in `@small-world-machine/vfx-extras`, `@invariant SDF-NON-PENETRATION`).

### Curl-Noise for Procedural Fluid Flow (Divergence-Free Particle Advection)

- **File:** `packages/vfx-extras/src/affectors/CurlNoiseAffector.ts`
- **Authors/Gurus:** Robert Bridson, Jim Hourihan, Marcus Nordenstam (University of British Columbia / Tweak Films)
- **Source:** ["Curl-Noise for Procedural Fluid Flow" (ACM SIGGRAPH 2007)](https://www.cs.ubc.ca/~rbridson/docs/bridson-siggraph2007-curlnoise.pdf)
- **Formulas:**
  - Vector Potential Curl: $\mathbf{v}(\mathbf{x}) = \nabla \times \boldsymbol{\Psi}(\mathbf{x}) = \left(\frac{\partial \Psi_z}{\partial y} - \frac{\partial \Psi_y}{\partial z}, \ \frac{\partial \Psi_x}{\partial z} - \frac{\partial \Psi_z}{\partial x}, \ \frac{\partial \Psi_y}{\partial x} - \frac{\partial \Psi_x}{\partial y}\right)$
  - Incompressibility Identity: $\nabla \cdot (\nabla \times \boldsymbol{\Psi}) \equiv 0$ everywhere for any $C^2$-continuous potential $\boldsymbol{\Psi}$ (guaranteed via Perlin quintic fade $u(t) = 6t^5 - 15t^4 + 10t^3$, $u'(t) = 30t^2(t-1)^2$).
  - Obstacle Boundary Ramp (Bridson §3.2): $\boldsymbol{\Psi}_{\text{eff}}(\mathbf{x}) = r(\phi(\mathbf{x}) / d_0) \cdot \boldsymbol{\Psi}(\mathbf{x})$ with smoothstep ramp $r(s) = \text{clamp}(s, 0, 1)^2 (3 - 2\,\text{clamp}(s, 0, 1))$, ensuring slip-free, non-penetrating tangential flow around SDF obstacles while preserving $\nabla \cdot \mathbf{v} \equiv 0$.
- **Usage:** Drives organic, swirling, non-bunching turbulence for smoke plumes, embers, dust motes, and magical particle streams in `@small-world-machine/vfx-extras` (`@invariant CURL-DIVERGENCE-FREE`).

### Retro Synthwave Grid

- **File:** `apps/showcases/23/showcase.ts` (COMPUTETOYS_SYNTHWAVE)
- **Usage:** A classic 80s outrun-style shader featuring an endless glowing grid and a sunset. It demonstrates the use of simple coordinate manipulations and smoothstep functions to recreate nostalgic procedural aesthetics.

### Stylized 3D Water Shader (Vertex Waves, Depth Fade, Foam)

- **File:** `packages/engine/src/core/materials/liquid/OpenWaterMaterial.ts`, `packages/engine/src/core/materials/liquid/shaders/OpenWater.vert.glsl`, `packages/engine/src/core/materials/liquid/shaders/OpenWater.frag.glsl`, `packages/engine/src/core/materials/liquid/shaders/OpenWater.frag.wgsl`
- **Authors/Gurus:** gameidea (gameidea.org, also active as `gameidea-studio` on itch.io and Patreon)
- **Source:** ["Creating a Stylized 3D Water Shader"](https://gameidea.org/2026/02/01/creating-a-stylized-3d-water-shader/) — gameidea, published 2026-02-01
- **Usage:** Reference for the stylized (Sea of Thieves-inspired) open-water look: simple sine/noise-based Gerstner-like vertex wave displacement combined with fragment-side depth fade (mixing toward an underwater fog color with scene depth) and screen-space foam near intersections with other geometry, instead of a physically simulated ocean (no FFT).

### Fire VFX Layer Stack (Smoke Plume, Ember Bed, Soot Decal)

- **File:** `packages/vfx-extras/src/fire/{FireSmokeEmitter,SmokeSpriteMaterial,EmberBed,soot}.ts`, `Smoke.frag.{glsl,glsl100,wgsl}`, `packages/vfx-extras/src/affectors/SizeGrowthAffector.ts`, `packages/vfx-extras/src/ParticleMeshRenderer.ts` (`foldAlphaIntoScale` opt-in), `apps/showcases/45/showcase.ts`
- **Authors/Gurus:** Industry-standard layering after Unreal Engine Niagara, Unity VFX Graph and Godot 4 GPUParticles3D conventions; deterministic PRNG after the mulberry32 public-domain construction (bryc's widely ported 32-bit PRNG, `Math.imul`-only for cross-engine reproducibility).
- **Source:** [mulberry32 – PRNG, public domain](https://gist.github.com/bryc/code/2c226a1f5b54f7c1f01e1f2c4a9e9c4a) — the canonical 32-bit integer PRNG used (two-line core duplicated with a sync comment) wherever a deterministic, golden-friendly random sequence is required.
- **Formulas / Architecture:**
  - Smoke opacity is straight-alpha per-instance: the renderer writes `alpha` as instance opacity (`foldAlphaIntoScale=false`) and the fragment fades the quad through `blob · rough · inst.a` — never a size fold, so the quad keeps its authored size.
  - Soft dissolving edge: radial blob `1 − smoothstep(0.28, 0.5, d)` eroded by scrolling value-noise `n` with a dissolve strength that grows as `inst.a → 0` (`mix(0.1, 0.9, 1 − smoothstep(0, 0.22, a))`) — industry-style dissipation without a depth texture.
  - Multiplicative smoke growth: `size(t+dt) = size(t) · (1 + rate·dt)` clamped to `maxScale` preserves the birth-size ratio between puffs (test-gated) — the correct "proportionally growing plume" alternative to additive size growth.
  - Ember-bed breathing: a slow seeded noise channel (`FireFlickerProfile`, ≈0.35 Hz) maps into the clamped emissive band `[1 − breathStrength, 1] × intensity`.
  - Soot coverage in alpha, brightness in RGB (decals alpha-blend against opaque depth, ADR 0029), generated from a deterministic 2-D hash (`imul`-based, no `Math.random`).
- **Usage:** `FireSmokeEmitter` builds a world-anchored plume (buoyancy + drag + growth + color-over-life affectors, wind-fed via `update(dt, anchor, camera, wind)`), rendered through `SmokeSpriteMaterial` with `foldAlphaIntoScale=false`; `EmberBed` provides the opaque emissive fuel bed; `createSootDecalTexture` + a box-projected `Decal` (native WEB_GPU/WEB_GL2, `bakeSceneDecals` only on WEB_GL1) grounds the fire. All layers are seeded-deterministic (`dt=0` freeze, golden-compatible), world-anchored, zero-GC and one draw call per layer. The soft-particle depth fade is a separate opt-in (`SmokeSpriteMaterial.softFadeDistance`, S34) — see **Soft Particles (Screen-Space Depth Fade)**; the procedural soft edge + dissolution remain the shape layer.

### Soft Particles (Screen-Space Depth Fade)

- **File:** `packages/vfx-extras/src/fire/SmokeSpriteMaterial.ts` (WebGL2/WebGPU fragment chunk + `WEB_GL1` fallback), tests `packages/vfx-extras/tests/SmokeSpriteSoftParticle.test.ts`
- **Authors/Gurus:** Industry-standard billboard fade against camera depth capture, as documented for Unity's Soft Particles and the Unreal Niagara/Ribbon particle stack.
- **Source:** [Unity Documentation — Soft Particles](https://docs.unity3d.com/Manual/class-SoftParticles.html)
- **Formulas:**
  - Depth Fade: $\alpha_{\text{soft}} = \alpha \cdot \text{clamp}\left(\frac{z_{\text{scene}} - z_{\text{particle}}}{d_{\text{fade}}}, 0, 1\right) \in [0, 1]$, monotonically non-increasing in the scene-depth difference; a fully occluded fragment `discard`s.
  - Hardness: $d_{\text{fade}}$ is a per-emitter domain parameter (`softFadeDistance`, meters) — see `@invariant SMOKE-SOFT-DEPTH-MONOTONICITY`.
- **Usage:** Implements the previously documented SOFT-tier follow-up of the smoke stack as an opt-in depth-aware fade (`softFadeDistance > 0`), byte-identical to the pre-soft material when disabled. WEB_GL1 has no shared opaque-depth capture and degrades cleanly (no depth sample, `alpha = alpha`), keeping every tier render-correct instead of watermarked.

### Six-Way Volumetric Cloud Lighting (Directional Density-Gradient Shading)

- **File:** `packages/vfx-extras/src/fire/SmokeSpriteMaterial.ts` (density-gradient lobe + Henyey–Greenstein rim, single custom fragment, 0 MB textures), tests `packages/vfx-extras/tests/SmokeSpriteSixway.test.ts`
- **Authors/Gurus:** Sebastien Hillaire (Guerrilla Games) — the 6-direction sample set for precomputed cloud lighting popularized for real-time volumetric clouds; Henyey–Greenstein phase function (Chandrasekhar radiative transfer).
- **Source:** [Guerrilla Games — The Real-time Volumetric Cloudscapes of Horizon: Zero Dawn (GDC 2015)](https://www.guerrilla-games.com/read/the-real-time-volumetric-cloudscapes-of-horizon-zero-dawn)
- **Formulas:**
  - Directional self-shadow lobe from the 3-octave FBM density gradient derivative (axis-aligned sample set, closed-form — see `@invariant SMOKE-SIXWAY-CLOSED-FORM`).
  - Henyey–Greenstein forward-scatter rim: $p(\theta) = \frac{1-g^2}{4\pi(1+g^2-2g\cos\theta)^{3/2}}$, asymmetry $g \in (-1,1)$ (defaults to $0.6$, forward scatter).
- **Usage:** Gives billboard smoke an image-space depth cue and a lit rim (directional light hardening) purely procedurally, with zero light-mesh/BVH cost and no baked volume texture — the direction is expressed in camera-aligned space because the billboards face the camera. Aims at the Hillaire 6-way principle (light from the six major directions approximates hemispherical in-scattering) adapted to a closed-form sprite variant.

### GPU Compute Particle Simulation (Pooled, Ping-Pong Indirect)

- **File:** `packages/vfx-extras/src/gpu/GPUParticleSystem.ts`, `packages/engine/src/renderers/WebGPU/managers/GpuParticleSystemHost.ts`, `packages/engine/src/renderers/passes/GpuParticlesPassGPU.ts`, WGSL `packages/engine/src/renderers/shaders/source/web_gpu/particles/gpu_particles*.wgsl`, tests `packages/vfx-extras/tests/gpu/GPUParticleSystemParity.test.ts`
- **Authors/Gurus:** Lutz Latta — classic exposition of GPU particle architectures; Unreal Niagara / Godot GPUParticles3D compute conventions.
- **Source:** [NVIDIA GPU Gems 3, Chapter 25 — Building a Million-Particle System (Lutz Latta)](https://developer.nvidia.com/gpugems/gpugems3/part-iv-general-purpose-computation-gpus-chapter-25-building-million-particle-system)
- **Architecture:**
  - Fixed-capacity slot pool, always partitioned with `alive + dead == capacity` and a bounded CAS free-list pop (`@invariant S34-POOL-PARTITION`); no storage-buffer overrun independent of `emitCount`.
  - Ping-pong `alive` buffers + `aliveIndices` indirect-draw mapping with 256 B padded `GpuParticleParams`; 3 compute passes (emit → simulate → prepare) with explicit spec barriers between them.
  - CPU/GPU parity pinned by a seed-stable golden against the CPU SoA reference (`@invariant S34-GPU-CPU-PARITY`); screen-space collision performs exactly two texel loads per colliding particle (`@invariant S34-SCREEN-COLLISION-TAPS`).
- **Usage:** The WebGPU-only high-tier particle lane (`registerGpuParticleSystem` on `WebGPURenderer`), deliberately not a parity-capped clone of the CPU affector pipeline: same engine particle vocabulary, compute-native simulation. The parity test suite is the browser-gated substitute for a live device in CI.

### Ribbon Trail Rendering (CPU History Ring + Instanced Quads)

- **File:** `packages/vfx-extras/src/ParticleTrailRenderer.ts`, tests `packages/vfx-extras/tests/ParticleTrailRenderer.test.ts`
- **Authors/Gurus:** Classic video-game "ribbon trail" effect (e.g. Unreal Engine Ribbon particle render mode); engine twist: the zero-GC ring history.
- **Source:** [Unreal Engine 5 Documentation — Ribbon Data Type (Niagara)](https://dev.epicgames.com/documentation/en-us/unreal-engine/ribbon-data-type-in-niagara-effects-for-unreal-engine)
- **Architecture:**
  - Fixed-capacity `Float32Array` ring history; each `update` compacts the live segment range into the instance-matrix/color prefix and sets `instanceCount` (zero-count draw skip when empty, partial high-water upload) — `@invariant TRAIL-ZERO-ALLOC` / `TRAIL-GEOMETRY-VALID`.
  - Per-segment matrix maps the unit `Plane` onto the segment between two history samples (camera-aligned width basis, trig-free like `ParticleMeshRenderer`); alpha carries the tail fade and folds the width taper, so the ribbon tapers instead of ending in a hard transparent edge.
- **Usage:** Camera-facing ribbon trails behind a tracked node (tracer sparks, spell casts) as an `InstancedMesh` of one quad per segment — deterministic, zero-allocation, and fully symmetric with the existing stream contract.

### Smoothed Particle Hydrodynamics (SPH 3D Fluid Dynamics & Spatial Hash)

- **File:** `packages/vfx-extras/src/affectors/SphFluidAffector.ts`, tests `packages/vfx-extras/tests/SphFluidAffector.test.ts`
- **Authors/Gurus:** Matthias Müller, David Charypar, Markus Gross (ETH Zürich, 2003, *Particle-Based Fluid Simulation for Interactive Applications*); Matthias Teschner et al. (2003, *Optimized Spatial Hashing for Collision Detection of Deformable Objects*); Markus Ihmsen et al. (2011)
- **Formulas:**
  - 3D Poly6 Density Kernel: $W_{\text{poly6}}(r, h) = \frac{315}{64\pi h^9}(h^2 - r^2)^3$ ($0 \le r \le h$, $\int_0^h 4\pi r^2 W_{\text{poly6}} dr = 1$, `@invariant SPH-KERNEL-NORMALIZATION`)
  - 3D Spiky Pressure Gradient: $\nabla W_{\text{spiky}}(\mathbf{r}, h) = -\frac{45}{\pi h^6}(h - r)^2 \frac{\mathbf{r}}{r}$, symmetric force $\mathbf{f}^{\text{press}}_i = -\sum_{j\neq i} m_j \frac{p_i + p_j}{2\rho_j} \nabla W_{\text{spiky}}$ with ideal-gas EoS $p_i = k\max(\rho_i - \rho_0, 0)$
  - 3D Viscosity Kernel Laplacian: $\nabla^2 W_{\text{visc}}(r, h) = \frac{45}{\pi h^6}(h - r)$, symmetric acceleration $\mathbf{a}_i = \mathbf{f}_i / \rho_i \implies \mathbf{F}_{ij} + \mathbf{F}_{ji} = \mathbf{0}$ (`@invariant SPH-MOMENTUM-CONSERVATION`)
- **Usage:** Provides O(N) zero-GC 3D liquid interaction (pressure, viscosity, optional cohesion, optional world-space bounds) in `@small-world-machine/vfx-extras` via pre-allocated SoA linked-cell spatial hashing (`dirtyBuckets` O(N) reset + exact cell-coordinate deduplication).


### Physical Gerstner Waves & Deep-Water Dispersion Relation

- **File:** `packages/engine/src/core/materials/shaders/chunks/liquid_gerstner_wave.glsl`, `packages/engine/src/core/materials/shaders/chunks/liquid_gerstner_wave.wgsl`
- **Authors/Gurus:** the elder Josef Gerstner (1804), Jerry Tessendorf (2001, *Simulating Ocean Water*)
- **Formulas:**
  - Deep-Water Dispersion Relation: $\omega(k) = \sqrt{g \cdot k} = \sqrt{\frac{2\pi g}{\lambda}}$ (Phase speed $c = \sqrt{\frac{g}{k}}$)
  - Surface Position: $\mathbf{P}(x_0, z_0, t) = \left(x_0 - \sum \frac{Q_i}{k_i} d_{x,i} \sin\phi_i, \ \sum A_i \cos\phi_i, \ z_0 - \sum \frac{Q_i}{k_i} d_{z,i} \sin\phi_i\right)^T$ where $\phi_i = k_i (\mathbf{d}_i \cdot \mathbf{x}_0) - \omega_i t$
  - Analytical Tangents & Bitangents: $\mathbf{T} = \frac{\partial \mathbf{P}}{\partial x_0}, \ \mathbf{B} = \frac{\partial \mathbf{P}}{\partial z_0}, \ \mathbf{N} = \text{normalize}(\mathbf{B} \times \mathbf{T})$
  - Horizontal Jacobian Metric: $J = T_x B_z - T_z B_x$ ($J < 1$ represents crest pinching / compression; $J \le 0$ indicates breaking wave cusps)
- **Usage:** Provides realistic, non-linear ocean wave propagation where long swell waves outrun short chop, sharp trochoidal wave crests form naturally without self-intersection, and exact analytical normal vectors eliminate finite-difference artifacts across WebGL and WebGPU.

### Smooth-Min Voronoi Caustics Network ($F_1 - \text{Smooth}F_1$)

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/liquid_caustics.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/liquid_caustics.wgsl`
- **Authors/Gurus:** Inigo Quilez (Smooth Voronoi / Cellular Noise)
- **Source:** [Inigo Quilez - Smooth Voronoi](https://iquilezles.org/articles/smoothvoronoi/)
- **Formulas:**
  - 2D Domain Warp: $p' = p + 0.35 \sin(p \cdot 2.1 + t \cdot 0.8)$
  - Smooth Minimum: $smin(a, b, k) = -k \cdot \ln(e^{-a/k} + e^{-b/k})$ or polynomial $smin(a, b, k) = \frac{a+b-\sqrt{(a-b)^2+k^2}}{2}$
  - Cell Edge Network: $C(p) = \text{smoothstep}(w_0, w_1, F_1(p') - \text{smooth}F_1(p'))$
- **Usage:** Provides organic, soft anime/Ghibli-style caustic cell networks underneath transparent fluid surfaces in WebGL and WebGPU without sharp cellular boundaries or lookup texture overhead.

### Stepped-Time Star Billboard Glint & Sparkle Lattice

- **File:** `packages/engine/src/renderers/shaders/source/web_gl2/chunks/liquid_glint.glsl`, `packages/engine/src/renderers/shaders/source/web_gpu/chunks/liquid_glint.wgsl`
- **Authors/Gurus:** Traditional Japanese Limited Animation (Studio Ghibli aesthetic cadence)
- **Formulas:**
  - Stepped Time Quantization: $t_{\text{step}} = \frac{\lfloor t \cdot \text{fps} \rfloor}{\text{fps}}$ (e.g. 8 or 12 FPS)
  - 4-Point Astroid Star Shape: $S(u, v) = \max(0, 1 - (|u|^{0.5} + |v|^{0.5})^2)$
  - Sparkle Modulation: $I = S(u, v) \cdot \text{step}(\tau, N(c, t_{\text{step}}))$
- **Usage:** Generates crisp anime/Ghibli specular sparkle cross glints on wave crests animated at deliberate low framerates (on-twos / on-threes) to emulate hand-drawn traditional cel animation.

### Stylized Lava Surface & Subtractive Fissure Shading

- **File:** `packages/engine/src/core/materials/liquid/StylizedLavaMaterial.ts`, `packages/engine/src/core/materials/liquid/shaders/StylizedLava.{vert,frag}.{glsl,glsl100,wgsl}`, `scripts/gen-lava-textures.mjs` (stand-ins for the shader's two input textures; generator entfernt im Scripts-Umzug, Assets sind committet)
- **Authors/Gurus:** Joyce / MinionsArt (Joyce[MinionsArt] on Patreon / Twitter / Bluesky)
- **Source:**
  - ["Stylized Lava Shader" (Patreon Post 32245619)](https://www.patreon.com/posts/stylized-lava-32245619)
  - ["Shader Graph Stylized Lava" (Patreon Post 33388865)](https://www.patreon.com/posts/shader-graph-33388865)
- **Formulas & Architecture:**
  - Line-by-line port of the original "Simple Lava" shader (`_Time.x = t/20`, `_Time.z = 2t`). World-XZ projected `_DistortTex` sampled at two scales: $d = \text{saturate}\big(\frac{T_d(\mathbf{u}_d) + T_d(0.5\,\mathbf{u}_d)}{2}\big)$ with $\mathbf{u}_d = \mathbf{x}_{xz} s_{\text{dist}} + \tfrac{t}{20}\mathbf{v}_{\text{dist}}$
  - Main UV: $\mathbf{u}_{\text{main}} = \mathbf{x}_{xz} s_{\text{main}} + d\,w_{\text{dist}} + \tfrac{t}{20}\mathbf{v}_{\text{main}} + r\,w_{\text{vtx}}$, then $c = T_m(\mathbf{u}_{\text{main}})\,r + d$ with $r$ the red vertex color
  - Diagonal vertex wave (object space): $\Delta y = \sin(2t \cdot \omega + x \cdot z \cdot k) \cdot A \cdot r$
  - Depth edge: $e_{\text{line}} = 1 - \text{sat}\big(E\,(z_{\text{scene}} - z_{\text{frag}})\big)$, $M_{\text{edge}} = \text{smoothstep}(1-c,\,1-c+b_e,\,e_{\text{line}})$, $M_{\text{top}} = \text{smoothstep}(c_{\text{cut}},\,c_{\text{cut}}+b_t,\,c)\,r$
  - Non-Overlapping Subtractive Isolation: $\big(\text{lerp}(C_1, C_2, c\,o)\,S\,(1 - M_{\text{edge}})(1 - M_{\text{top}})\,r\big) + M_{\text{edge}} C_{\text{edge}} S_{\text{top}} + M_{\text{top}} C_{\text{top}} S_{\text{top}}$
- **Usage:** A massive heartfelt thank-you to Joyce (MinionsArt) for pioneering this stylized NPR lava paradigm! Her step-by-step breakdown (dual-frequency noise UV perturbation, a cellular crust texture, vertex-color painting, Scene Depth edge subtraction for organic shoreline burns, and mathematically clean subtractive cutout algebra that eliminates HDR bloom blowout) serves as the primary artistic and mathematical foundation for Small World Machine's `StylizedLavaMaterial`.

### Infinite-Distance Camera-Bound Skybox (Camera-Centred Background)

- **File:** `packages/engine/src/core/materials/shaders/Skybox.{vert.glsl,vert.glsl100,frag.wgsl}`, `packages/engine/src/renderers/shaders/source/web_gpu/skybox.vert.wgsl`
- **Authors/Gurus:** Engine convention after the 2026-10-17 skybox audit (far-plane clipping on WebGL)
- **Formulas / Architecture:**
  - Camera binding: $\mathbf{p}_{\text{clip}} = P \cdot V \cdot (M \cdot \mathbf{p} + \mathbf{c}_{\text{view}})$ where $\mathbf{c}_{\text{view}}$ is the camera world position. Because $V \cdot \mathbf{c}_{\text{view}} = \mathbf{0}$, the model translation cancels and the cube always surrounds the viewer — the sky is at infinite distance, never a fixed scene mesh.
  - Far-plane pinning: WGSL emits `(global.vp * p).xyww` ($z \leftarrow w$, forced maximum depth); GLSL writes `vec4(clip.xy, clip.w * 0.99999, clip.w)` (just below the cleared depth of 1.0 so LESS depth testing still passes) — a scene `far` plane smaller than the cube can never clip the sky.
  - Sampling keeps the unrotated local direction (`o.wp = pos`), so cheap frames stay pixel-identical to prior releases and the cube-map horizon does not rotate when the camera turns.
- **Usage:** Renders an infinitely-far environment on WebGPU, WebGL2 and WebGL1 with `depthWrite: false` and back-face culling disabled, so a moving camera (or a `far` plane closer than the cube) can never cut, walk out of, or z-fight the sky; regression-pinned in `SkyboxDepthPin.test.ts` and `SkyboxCameraBinding.test.ts`.

### Vegetation Wind Field (Travelling Gust Waves)

- **File:** `packages/vegetation-extras/src/wind/WindField.ts`, `packages/vegetation-extras/src/wind/shaders/chunks/wind_field.{wgsl,glsl}`
- **Authors/Gurus:** Tiago Sousa (Crytek), *GPU Gems 3* ch. 16 "Vegetation Procedural Animation and Shading in Crysis" (2007, main bending + detail flutter split); Dave Hoskins, "Hash without Sine" (Shadertoy 4djSRW, `hash12`); Inigo Quilez, value noise with cubic Hermite fade. Design input: ADR 0059 step 1b + community critique of the reference forest demo (uniform sine wiggle breaks realism).
- **Formulas / Architecture:**
  - Gust envelope: $n = \tfrac{1}{3}\big(2\,N(\tfrac{a}{L} - s,\ \tfrac{c}{L\,k}) + N(2(\tfrac{a}{L} - s),\ 2\tfrac{c}{L\,k} + 17)\big)$ with $a = \mathbf{x}\cdot\hat{\mathbf{d}}$, $c = \mathbf{x}\cdot\hat{\mathbf{d}}_\perp$, gust length $L$, across-stretch $k$, scroll $s$ (cells, $\dot{s} = v/L$); $g = \text{smoothstep}\big(\text{sat}((n - \text{calm})/(1 - \text{calm}))\big)$ → fronts travel downwind at speed $v$, calm gaps in between.
  - Seamless wrap: $N$ is periodic in x with $P = 256$ cells (lattice index $\bmod P$, octave 2 with $2P$), so $s$ wraps at $P$ without a pop and stays f32-precise forever.
  - Lean (tangent): $\boldsymbol\ell = \big(\hat{\mathbf{d}}(\text{strength} + \text{gust}\,g + f\sin\varphi) + \hat{\mathbf{d}}_\perp\,0.35 f\cos\varphi\big)\cdot\text{profile}(h)\cdot(1 - \text{shelter})$, $f = \text{flutter}(0.25 + g)$, $\varphi = \varphi_t + 2\pi\,\text{hash}(\text{root})$, profile $= \text{mix}(\text{ground}, 1, \text{sat}(h/h_b))$, $|\boldsymbol\ell| \le \text{maxLean}$.
  - Bend: $\mathbf{d} = \boldsymbol\ell\,h\,k^2$ with $k = \text{sat}(y/h)$; $y' = y - \tfrac{1}{2}|\mathbf{d}|^2/h$ (approximate stem-length preservation).
- **Usage:** One `WindField` drives ground cover, tree LODs and impostors coherently; the consumer binds the 4×vec4 `SwmWind` block and calls `swmWindLean` / `swmWindBend` in its vertex stage. CPU mirror (`gust`, `sampleLean`) for CPU consumers and tests (`WindField.test.ts`, dialect parity + glslang/wgsl_reflect validation in `WindShaders.test.ts`).

### Open Ocean Multi-Octave Spectrum, Schlick Fresnel, Crest SSS & Tokuyoshi Specular AA

- **File:** `packages/engine/src/geometry/OceanGridGeometry.ts`, `packages/engine/src/core/materials/liquid/OceanWaveNormalGenerator.ts`, `packages/engine/src/core/materials/liquid/OceanMaterial.ts`, `packages/engine/src/core/materials/liquid/shaders/Ocean.{vert,frag}.{wgsl,glsl,glsl100}`
- **Authors/Gurus:**
  - Jerry Tessendorf (1999–2004, *Simulating Ocean Water*) — radial resolution falloff, multi-scale swell + capillary detail separation, wave crest dispersion
  - Christophe Schlick (1994) — water dielectric Fresnel reflectance $F(\theta) = F_0 + (1 - F_0)(1 - \cos\theta)^5$ with $F_0 = 0.02$
  - Yusuke Tokuyoshi & Anton Kaplanyan (2019, *Improved Geometric Specular Antialiasing*) — screen-space normal variance roughness filtering preventing horizon glitter buzz
  - Christian Schüler / *Uncharted* / *Assassin's Creed IV* ocean shading — forward-scatter wave crest subsurface transmittance $\text{pow}(\text{sat}(\mathbf{V} \cdot (-\mathbf{L} + 0.45\mathbf{N})), 3)$
- **Formulas & Architecture:**
  - Radial concentric ring distribution: $r(t) = R\big(w t + (1 - w)t^{\alpha}\big)$ with $w = \text{clamp}(d_{\text{detail}}/R, 0.02, 0.6)$, strictly monotonic and capped at $\le 65{,}535$ vertices (`Uint16Array` WebGL1 parity).
  - Seamless periodic heightfield normal map: exact integer lattice harmonics $(k_x, k_z) \in \mathbb{Z}^2$ summed across $[0, 2\pi)^2$ with analytic partial derivatives $\partial h/\partial u, \partial h/\partial v$, sampled at 3 incommensurate rotations and golden-ratio spatial scales.
  - 5-octave Gerstner vertex swells scaled by distance horizon envelope $(1 - \text{smoothstep}(r_{\text{start}}, r_{\text{end}}, \|\mathbf{p}_{xz}\|))$ so outer rings converge cleanly to $Y = 0, \mathbf{N} = (0, 1, 0)$ for seam-free skybox/IBL horizon continuity.
- **Usage:** Provides a horizon-scale, 3-tier ocean subsystem with opaque depth writing (`"main:ocean"` pass after solid geometry and before decals/transparents/post-FX) and seamless integration with HBAO, Volumetric Fog, IBL, and Planar Reflections (ADR 0062).

### WebGPU Compute JONSWAP 2D IFFT Ocean Spectrum (Cooley-Tukey Radix-2 DIT)

- **File:** `packages/engine/src/renderers/WebGPU/managers/OceanFftSystem.ts`, `packages/engine/src/renderers/shaders/source/web_gpu/compute/ocean_spectrum_init.wgsl`, `ocean_spectrum_step.wgsl`, `ocean_ifft_pass.wgsl`, `ocean_assemble.wgsl`
- **Authors/Gurus:** Klaus Hasselmann et al. (1973, JONSWAP fetch-limited sea spectrum), Jerry Tessendorf (2001, *Simulating Ocean Water* Hermitian time synthesis & horizontal chop / Jacobian foam folding), James W. Cooley & John W. Tukey (1965, Radix-2 decimation-in-time FFT)
- **Source:** [Tessendorf: "Simulating Ocean Water" (SIGGRAPH 2001 Course Notes)](https://people.computing.clemson.edu/~jtessen/reports/papers_files/coursenotes2004.pdf); [Hasselmann et al. (1973), *Measurements of wind-wave growth and swell decay during the Joint North Sea Wave Project (JONSWAP)*](https://epic.awi.de/id/eprint/38850/)
- **Formulas:**
  - JONSWAP Spectrum: $S(\omega) = \frac{\alpha g^2}{\omega^5} \exp\!\left(-\frac{5}{4}\left(\frac{\omega_p}{\omega}\right)^4\right) \gamma^{\exp\!\left(-\frac{(\omega-\omega_p)^2}{2\sigma^2\omega_p^2}\right)}$ with peak enhancement $\gamma = 3.3$, converted to 2D wave-vector bin variance via dispersion Jacobian $\frac{d\omega}{dk}\frac{\Delta k^2}{k} = \frac{g}{2\omega k}\Delta k^2$ (Parseval energy conservation).
  - Hermitian Dispersion Packing: $\tilde{h}(\mathbf{k}, t) = \tilde{h}_0(\mathbf{k})e^{i\omega t} + \tilde{h}_0^*(-\mathbf{k})e^{-i\omega t}$; DC and Nyquist bins are zeroed so every paired complex spectrum produces strictly real spatial displacement $(D_x, h, D_z)$, slopes $(S_x, S_z)$, and spatial Jacobian $J = (1 + Q D_{xx})(1 + Q D_{zz}) - (Q D_{xz})^2$ in a single batched $256\times 256$ horizontal + vertical pass (`rgba16float` output).
- **Usage:** Synthesizes non-repeating, storm-scale open ocean waves on WebGPU (sampled across two incommensurate rotated octaves with persistent foam decay) while WebGL2 and WebGL1 continue to evaluate the Phase 1 analytical Gerstner + periodic normal cascade cleanly (ADR 0062 Phase 2).

### Worley Cellular Texture Basis Functions (Ocean Foam Bubble Lace, F1)

- **File:** `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.wgsl`, `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.glsl`, `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.glsl100`, `packages/engine/tests/core/materials/OceanFoamMath.test.ts`
- **Authors/Gurus:** Steven Worley (1996)
- **Source:** [Worley: "A Cellular Texture Basis Function" (SIGGRAPH '96)](https://dl.acm.org/doi/10.1145/237170.237267)
- **Usage:** `oceanFoamCells` evaluates the F1 (nearest feature point) distance over a 3×3 jittered-grid neighbourhood (feature points from `oceanHash2`). `foamLace = mix(1, smoothstep(0.06, 0.46, F1), 0.6 * detailFade)` carves bubble-cell holes into the lacy FBM foam so whitecaps read as lace; the effect fades with distance to avoid aliasing. Bounded in `[0, sqrt(2)]`, ~0 at feature points (verified by the CPU mirror test).

### Wind-Streak Foam Modulation & Sawtooth Bore Front (Original Construction)

- **File:** `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.wgsl`, `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.glsl`, `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.glsl100`, `packages/engine/tests/core/materials/OceanFoamMath.test.ts`
- **Authors/Gurus:** Original construction (small-world-machine); the instantaneous Jacobian fold channel it consumes on WebGPU follows Jerry Tessendorf (2001)
- **Source:** [Tessendorf: "Simulating Ocean Water" (SIGGRAPH 2001 Course Notes)](https://people.computing.clemson.edu/~jtessen/reports/papers_files/coursenotes2004.pdf) (Jacobian foam folding only; the shaping below is original)
- **Usage:** (1) `streakMod = 0.62 + 0.75 * smoothstep(0.3, 0.7, FBM(dot(p, windDir) * 0.22 - 0.35 t, dot(p, windPerp) * 1.35))` stretches foam noise along the wind axis so crests look wind-combed. (2) `borePhase = fract(0.21 t + 0.35 d + 0.9 a)` is a sawtooth in shore depth difference `d` (with low-frequency cell offset `a`); its constant-phase contours move at `0.21 / 0.35 = 0.6` m/s toward the rock, and `boreFront = smoothstep(0, 0.07, p) * (1 - smoothstep(0.07, 0.55, p))` gives a sharp breaking leading edge and a long receding-foam tail. `contactSplash` multiplies it by a rock-contact falloff to drive an HDR (>1) flash for Bloom.

### Shallow-Water Dual-Worley Caustic Cusp Network, Guarded Rotor Downwash & Synchronized Bore-Front Waterline Wetness

- **File:** `packages/engine/src/core/materials/liquid/OceanMaterial.ts`, `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.{wgsl,glsl,glsl100}`, `apps/showcases/53/FortressMaterials.ts`
- **Authors/Gurus:** Steven Worley (1996, cellular F1 distance basis), Jerry Tessendorf (2001, Gerstner dispersion & Jacobian pinch), original SWM construction for the dual-Worley caustic ridge product, radial downwash envelope, and synchronized `0.21 Hz` bore-surge drainage film
- **Source:** [Worley: "A Cellular Texture Basis Function" (SIGGRAPH '96)](https://dl.acm.org/doi/10.1145/237170.237267); [Tessendorf: "Simulating Ocean Water" (SIGGRAPH 2001 Course Notes)](https://people.computing.clemson.edu/~jtessen/reports/papers_files/coursenotes2004.pdf)
- **Usage:** (1) `OceanMaterial.sampleWaveAt(worldX, worldZ, out, cameraX, cameraZ)` evaluates the 5-wave Gerstner dispersion, cross-wave group envelope, analytical tangent/bitangent normal, Jacobian pinch `crest`, and camera-centered horizon `swellFade` on the CPU with zero heap allocations for buoyancy, wave-riding emitters, and camera-above-water clamping. (2) In `Ocean.frag.{wgsl,glsl}`, two counter-scrolled, incommensurate-scale F1 Worley fields (`cA`, `cB` refracted by wave normal `N.xz * 0.65 * clamp(depthDiff, 0, 4)`) combine via `causticNet = smoothstep(0.14, 0.48, min(cA, cB)) * smoothstep(0.22, 0.58, max(cA, cB)) * 2.3` with Beer-Lambert `transmittance` and `exp(-depthDiff * 0.36)` decay to project focusing caustic cusp ridges onto shallow submerged rock (`depthDiff < 12 m`). (3) Across all 3 dialects (`wgsl`, `glsl`, `glsl100`), a guarded radial shockwave (`u_matParam6`, active only when `downwashRadius > 0.1 && downwashStrength > 0.001 && dwNorm < 1.0`) perturbs `detailTangent` with outward-travelling concentric ripples (`dwPhase = 2.6 * dwDist - 9.5 * t`) and blends an annular spindrift ring (`downwashFoam * crestTexture`). (4) `FortressMaterials.ts` synchronizes its world-Y waterline wetness shader to the ocean's `0.21 Hz` bore frequency (`borePhase = fract(t * 0.21 - spatialWave)`), driving an asymmetric `boreSurge` run-up (`smoothstep(0, 0.10, p) * (1 - smoothstep(0.10, 0.78, p))`) and a low-roughness `drainFilm` (`roughness -> 0.04`) plus an upper `saltBand` as each wave recedes.

### `AsciiPostProcessor` (BOX-Downsampled Glyph Atlas, Sobel Edge Glyphs & Dual-Sigma Cell-Grid Halo)

- **File:** `packages/artistic-extras/src/math/AsciiGrid.ts`, `packages/artistic-extras/src/post/AsciiGlyphAtlas.ts`, `packages/artistic-extras/src/post/AsciiPostProcessor.ts`, `packages/artistic-extras/src/post/shaders/Ascii{CellLight,Blur,Composite}.frag.{glsl,glsl100,wgsl}`
- **Authors/Gurus:** Ported from `.agents/scratches/waves_fxd.py` (`atlas()` and `print_art()`); Sobel edge-glyph classification inspired by Acerola's GPU ASCII renderer; screen blend follows Porter & Duff (1984)
- **Formulas:**
  - Glyph coverage packing: $96 \times 144$ aspect-preserved master tile BOX-downsampled to $16 \times 24$ with $\gamma = 0.7$ coverage boost; scalar mean coverage $\bar{c}_g = \frac{1}{WH}\sum c_{x,y}$ stored in the green channel of each tile so emitted cell light is $\text{ink} \cdot \bar{c}_g$. Density ramp slots (`0..rampLength-1`) are followed by 4 directional edge glyphs (`| - / \`).
  - Anti-flicker filtering & directional edges: 3×3 Gaussian-weighted cell color (`[1,2,1;2,4,2;1,2,1] / 16`) with normalized Sobel gradient $(g_x, g_y)$ folded to $[0, \pi)$ and quantized into 4 contour-normal sectors when $\|(g_x, g_y)\| \ge \tau$.
  - Isotropic cell-grid halo: separable Gaussian blurs on the `(cols × rows)` cell grid with $\sigma_{\text{near}} = 0.76 \cdot (\text{aspect}, 1)$ on `light` and $\sigma_{\text{far}} = 2.7 \cdot (\text{aspect}, 1)$ on `light^2`, combined as $h = \mathrm{clamp}\!\left(I \cdot (0.42\,G_{\text{near}} + 1.07\,G_{\text{far}}),\,0,\,1\right)$.
  - Screen composite: $o = p + h - p \cdot h$ on bilinearly upsampled halo over the glyph-masked cell color $p$.
- **Usage:** Powers the standalone 3-tier (WebGL1, WebGL2, WebGPU) `AsciiPostProcessor` in `@small-world-machine/artistic-extras` and the opt-in ASCII toggles in Showcase 41 (`A`) and Showcase 53 (`T`).

### Two-Wave Shoreline Surge, Advected Ridged Lace & Analytical Wet-Rock Hysteresis

- **File:** `packages/engine/src/core/materials/liquid/shaders/Ocean.frag.{wgsl,glsl}`, `apps/showcases/53/FortressMaterials.ts`, `packages/engine/tests/core/materials/OceanFoamMath.test.ts`
- **Authors/Gurus:** Adapted from `.agents/scratches/waves_fxd.py` (`pulse()`, `sea()` advection/lace, `beach()` wetness hysteresis)
- **Formulas:**
  - Dual-wave surge: layers an asymmetric `14 s` storm breaker (`majorRiseU = clamp(p/0.22, 0, 1)`, `majorUp = 1 - (1 - majorRiseU)^1.72`, `majorFall = smoothstep(0.22, 0.72, p)`) over the `0.21 Hz` sawtooth precursor bore.
  - Advected ridged foam lace: `ridgedLace = smoothstep(0.26, 0.02, abs(1.35 * eddy + 0.55 * fine))` warped shoreward by `surfPulse`.
  - Analytical wetness hysteresis: `wetMemory = smoothstep(0.05, 0.16, p) * (1 - smoothstep(0.16, 0.82, p))` extends the rock wet band and sustains glossy receding drainage films (`roughness -> 0.04`) with zero render-target history.
- **Usage:** Shoreline surf on `OceanMaterial` (`WEB_GPU`, `WEB_GL2`) and synchronized basalt waterline wetness in Showcase 53 (all 3 tiers).

### `StatelessParticleMaterial` (Closed-Form Periodic Ballistic GPU Particles)

- **File:** `packages/vfx-extras/src/analytical/StatelessParticleGeometry.ts`, `packages/vfx-extras/src/analytical/StatelessParticleMaterial.ts`, `packages/vfx-extras/src/analytical/StatelessParticle.{vert,frag}.{wgsl,glsl,glsl100}`
- **Authors/Gurus:** Adapted from `.agents/scratches/waves_fxd.py` (`sea()` spray particles, lines 262–299)
- **Formulas:** `age = mod(t - emissionOffset, period)`, `stretch = age / lifetime`, `dampedT = age * (1 - drag * stretch)`, `p(t) = origin + velocity * dampedT + wind * age + 0.5 * g * age^2`, `fade = smoothstep(0, 0.14, stretch) * (1 - smoothstep(0.46, 1, stretch))`.
- **Usage:** Zero-state, zero-CPU-loop billboarded ambient/surf-spray droplets across WebGPU, WebGL2, and WebGL1 (2,400 wave-locked cliff droplets in Showcase 53).

### `DualSigmaHaloPostProcessor` (Sub-Resolution Dual-Sigma Halo & Screen-Blend Halation)

- **File:** `packages/artistic-extras/src/math/DualSigmaHalo.ts`, `packages/artistic-extras/src/post/DualSigmaHaloPostProcessor.ts`, `packages/artistic-extras/src/post/shaders/DualSigma{Downsample,Blur,Composite}.frag.{glsl,glsl100,wgsl}`
- **Authors/Gurus:** Generalized from `.agents/scratches/waves_fxd.py` (`print_art()`); screen blend follows Porter & Duff (1984)
- **Formulas:**
  - Sub-resolution light extraction: 4-tap bilinear box downsample to `round(w/d) × round(h/d)`.
  - Dual-sigma separable Gaussian lobes: tight linear near blur $\sigma_{\text{near}} = (\sigma_n \cdot \text{aspect} \cdot a, \sigma_n)$ on $L$, wide highlight-selective far blur $\sigma_{\text{far}} = (\sigma_f \cdot \text{aspect} \cdot a, \sigma_f)$ on $L^p$ (default $p = 2.0$, fast-pathed to $L \cdot L$, zero-guarded for arbitrary $p$).
  - Combine & composite: $h = \mathrm{clamp}(I \cdot T \cdot (w_n G_{\text{near}} + w_f G_{\text{far}}), 0, 1)$, $o = b + h - b \cdot h$.
- **Usage:** Standalone 3-tier post-processor in `@small-world-machine/artistic-extras` with `WAVES`, `FILM_HALATION`, and `ANAMORPHIC_CRT` presets, live-switchable via `G` in Showcase 41.

## AI Coding & Architecture Assistants


### Google Gemini (2.5 Pro)

- **Authors/Gurus:** Google DeepMind
- **Source:** [Gemini 2.5 Pro | Gemini API (Google AI for Developers)](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-pro)
- **Usage:** The flagship reasoning/thinking model used as a reference for solving complex engineering problems in `small-world-machine` — analyzing large codebases, long-context reasoning over the engine architecture, and drafting architectural decisions. Serves as a counterpart to human review for high-level design and code-quality judgement.

### Claude Sonnet (Anthropic Claude Sonnet 5)

- **Authors/Gurus:** Anthropic
- **Source:** [Claude Models (Anthropic)](https://docs.anthropic.com/en/docs/about-claude/models/overview)
- **Usage:** The reference agentic coding assistant used as a second pair of eyes on cross-cutting architectural decisions and large multi-file refactors in `small-world-machine`. Consulted for architecture reviews (e.g., renderer abstraction seams between WebGL2 and WebGPU, behavior-driven component design) and for writing/refactoring TypeScript code along the project's coding standards.

### DeepSeek V4 Flash

- **Authors/Gurus:** DeepSeek AI
- **Source:** [DeepSeek-V4-Flash (Hugging Face)](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)
- **Usage:** A fast Mixture-of-Experts (MoE) model (284B total / 13B activated parameters) used as a lightweight, high-throughput reference assistant for iterative coding and localized architecture checks during active development, trading deep reasoning for speed on routine code generation and short refactors within the engine.

### "Pixel Platformer" & "Pixel Platformer Blocks" by Kenney (Showcase 9 Pixel Textures)

- **File:** `apps/showcases/9/assets/ground-top.webp`, `apps/showcases/9/assets/ground.webp`, `apps/showcases/9/assets/block-exclaim.webp`, `apps/showcases/9/assets/block-brick.webp`
- **Authors/Gurus:** Kenney ([www.kenney.nl](https://www.kenney.nl))
- **Source:** [Kenney: Pixel Platformer](https://kenney.nl/assets/pixel-platformer) (v1.2), [Kenney: Pixel Platformer Blocks](https://kenney.nl/assets/pixel-platformer-blocks). Original downloads (2026-11-07) kept outside git per ADR 0058: `kenney_pixel-platformer.zip` sha256 `d01a196dbe3cc964e00d83ba3b987df62f332dc9260c9f941b4fbcc9047130f4`, `kenney_pixel-platformer-blocks.zip` sha256 `e54f21518555c4603a16b8346dcd082d21bea110fca7496da1350c7ef86d0e66`.
- **License:** [CC0 (Creative Commons Zero)](https://creativecommons.org/publicdomain/zero/1.0/) — public domain, attribution optional (credited here anyway, as the author asks).
- **Usage:** Block faces of the 2.5D platformer in Showcase 9: grass-edge ground (`tile_0022`, rows 3–17, matching the 0.85 body height under a flat grass slab), dirt fill for covered ground (`tile_0122`), exclamation block (`tile_0010`) and grey brick block (`Rock/tile_0017`). 18 px tiles upscaled ×4 with nearest-neighbour filtering, transparent corners flattened onto the outline colour, lossless WebP, sampled with NEAREST filters and rendered via unlit `BasicMaterial` on every renderer tier.

### Little Dino (Showcase 9 Player Character)

- **File:** `apps/showcases/9/assets/character.glb`
- **Authors/Gurus:** Original character for this project: concept generated with Google Gemini (`gemini-3.1-flash-image`), mesh + texture with Tripo3D (`game-mobile` preset, 15k faces), auto-rigged with Adobe Mixamo (standard skeleton, no fingers/thumbs).
- **Source:** Mixamo FBX `dino_mixamo.fbx` sha256 `90b10b778ef43d461bf13cdd78123d330a0eda709465ae5ad3d03dd4f2ec5f0d`, kept outside git per ADR 0058 (Drive backup, `small-world-machine-assets/characters/dino/`). Converted with FBX2glTF; uniform scale (×111, 1.0 unit tall) baked into positions, joint translations and inverse bind matrices; constant 90° yaw between bind space and joint rest pose folded into the mesh so bind pose = rest pose (required for the Mixamo clips); grounded at y = 0; one-frame stub animation dropped.
- **License:** Own work (generated assets owned by the author per the tools' terms; Mixamo rigging free for commercial use).
- **Usage:** Default player character of the 2.5D platformer; animated by the existing Mixamo clips (`idle`, `running`, `jump`, `crouch`, `crawl`). A git-ignored `assets/local/character.glb` overrides it for local development.
- **Motions (2026-11-07):** `crouch.glb` (Mixamo "Crouch Idle"), `crouch-walk.glb` ("Crouch Walk Forward", in place), `crawl.glb` ("Crawling", in place), `slide.glb` ("Running Slide"), retargeted on the dino in Mixamo, downloaded without skin (FBX Binary, 30 fps), converted with FBX2glTF. Source FBX files kept outside git per ADR 0058 (Drive `small-world-machine-assets/characters/dino/animations/`, sha256 in its `MANIFEST.txt`).
