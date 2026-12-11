# Showcase 3: OBJ & MTL Loader — Dev Log

## Herkunft & Selbstverständnis

Showcase 3 demonstriert das Laden klassischer OBJ- und MTL-Assets (`vehicle-racer.obj` / `vehicle-racer.mtl`) inklusive Multi-Material- und Texture-Offset-Unterstützung mit Turntable-Orbitkamera. Die Diffuse-Textur `colormap.webp` besitzt 8 Farbpaletten-Spalten für das Kenney-Fahrzeug.

---

## 2026-12-11 — Vehicle Inspector HUD & Interaktive Paletten-/Skalierungs-Steuerung

### Vorgenommene Änderungen

- **Neues HUD (`apps/showcases/3/Hud.ts`):**
  - Basiert auf `ShowcaseSettingsPanel` (`#showcase3-hud`, Drawer-Button im Footer).
  - **Farbpalette:** 8 Farbfelder (`Emerald`, `Yellow`, `Orange`, `Racing Red`, `Cobalt`, `Sky Blue`, `Purple`, `Sand`) mit Farbkreis-Vorschau, aktivem Glow/Border, Vor-/Zurück-Buttons und Statuszeile mit Hex & Offset (`0.000` bis `0.875`).
  - **Fahrzeug-Skalierung:** Stufenloser Slider `0.5×` bis `15.0×` (Schrittweite 0.5), Quick-Presets (`1×`, `3×`, `5×`, `8×`, `12×`), sowie Buttons für Verkleinern (`− [`) und Vergrößern (`+ ]`).
  - **Turntable & Bewegung:** Switch für Auto-Rotation (`Space`), Speed-Slider (`0.2×` bis `3.0×`), und Reset-Button (`R`).
  - **Tastatur-Kürzel:** <kbd>1</kbd>–<kbd>8</kbd> für Palettenfarben, <kbd>[</kbd> / <kbd>]</kbd> für Skalierung, <kbd>Space</kbd> für Turntable-Rotation, <kbd>I</kbd> / <kbd>H</kbd> für Drawer-Toggle, <kbd>R</kbd> für Reset.
- **Showcase-Anbindung (`apps/showcases/3/showcase.ts`):**
  - Initialisierung von `Hud` mit synchronisierter Zustandsverwaltung.
  - Traversierung des geladenen Fahrzeugmodells per `_carModel.traverse(...)` zur robusten Anpassung des Textur-Offsets auf allen Mesh-Kindern mit `PhongMaterial`.
  - Saubere Skalierung per `_carModel.scale.set(...)`.
  - Tastaturereignisse via `onKeyDown(event)` an `_hud.handleKey(event)` weitergeleitet.
  - Ressourcen-Freigabe via `destroy()`.
- **HTML-Beschreibung (`apps/showcases/3/index.html`):**
  - Aktualisierter Infotext mit Hinweisen auf Farbwahl (`1`–`8`), Skalierung (`[` / `]`) und HUD (`I`).
