import { Object3D, SmallWorldMachine } from "../index.js";
import type { EngineOptions } from "../../interfaces/index.js";
import {
  CameraStrategyType,
  CubeLayout,
  Keys,
  ProjectionType,
  RendererType,
} from "../../enums/index.js";
import { PerspectiveProjection, Vector3D } from "../../math/index.js";
import { Cube } from "../../geometry/index.js";
import { SkyboxMaterial } from "../materials/index.js";
import { CubeTexture, Texture } from "../textures/index.js";
import { FlyController, OrbitController } from "../controllers/index.js";
import { SceneParams } from "./SceneParams.js";

/**
 * Window-level event dispatched by {@link AbstractShowcase} once `start()` has finished setting up
 * the scene (including awaited asset loads) and the render loop has produced a stable frame. Lets
 * external tooling (preview, visual QA, e2e tests) hook into readiness instead of racing a fixed
 * delay. The event's `detail` carries the resolved renderer type, so consumers can also verify
 * which backend actually came up.
 */
export const SHOWCASE_READY_EVENT = "small-world-machine:scene-ready";

/**
 * Reads a `?rendererType=` override from the page URL (e.g. `?rendererType=WEB_GL2`),
 * matched case-insensitively against `RendererType`'s members and common aliases. Lets any showcase's
 * renderer be swapped from the address bar or UI switcher without touching its source. Exported for
 * apps that extend `SmallWorldMachine` directly instead of `AbstractShowcase` (yad).
 */
export function getRendererTypeFromQuery(): RendererType | undefined {
  if (typeof window === "undefined" || !window.location) return undefined;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("rendererType");
  if (!raw) return undefined;
  const upper = raw.toUpperCase().replace(/-/g, "_");
  if (upper === "WEBGL2" || upper === "GLSL" || upper === "WEB_GL2") return RendererType.WEB_GL2;
  if (upper === "WEBGPU" || upper === "WGSL" || upper === "WEB_GPU") return RendererType.WEB_GPU;
  if (upper === "WEBGL1" || upper === "WEB_GL1") return RendererType.WEB_GL1;
  return (Object.values(RendererType) as string[]).includes(upper)
    ? (upper as RendererType)
    : undefined;
}

/**
 * Reads a `?captureFps=<N>` override from the URL (a positive number), or `undefined`. A showcase
 * started with it advances by exactly `1 / N` seconds per frame (see
 * `SmallWorldMachine.captureFrameRate`), independent of wall-clock time -- for recordings and
 * reproducible captures.
 */
export function getCaptureFrameRateFromQuery(): number | undefined {
  if (typeof window === "undefined" || !window.location) return undefined;
  const raw = Number(new URLSearchParams(window.location.search).get("captureFps"));
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

export abstract class AbstractShowcase extends SmallWorldMachine {
  /**
   * Renderer-switch hotkeys: Option/Alt+1 opens WebGL1, +2 WebGL2, +3 WebGPU. The digits are
   * matched by `event.code` (top-row digit keys) so the combo works on any keyboard layout.
   * Option/Alt+digits is the only conflict-free modifier pairing: plain Cmd+1..9 is taken by
   * browser tab switching, Cmd+Shift+3/4 by macOS screenshots, bare 1/2/3 by Showcase 38's
   * camera presets, and F-keys by macOS media/brightness. On macOS `event.altKey` reports the
   * Option key, on Windows/Linux plain Alt -- one handler covers every platform.
   */
  private static readonly _RENDERER_SWITCH_KEYS: Readonly<Record<string, RendererType>> = {
    [Keys.D1]: RendererType.WEB_GL1,
    [Keys.D2]: RendererType.WEB_GL2,
    [Keys.D3]: RendererType.WEB_GPU,
  };

  private _showcaseKeyDownHandler = (event: KeyboardEvent): void => this.onKeyDown(event);
  private _navButtons: HTMLButtonElement[] = [];

  /**
   * SceneParams manager for live parameter sliders in the Forge HUD.
   * Register sliders in {@link setupScene} via `this.sceneParams.addParam(...)`.
   * The Forge window opens automatically when {@link attachDevTools} is called and
   * at least one parameter is registered.
   */
  public readonly sceneParams: SceneParams = new SceneParams();

  private _initialCamPos: Vector3D = new Vector3D();
  private _initialCamTarget: Vector3D = new Vector3D();
  private _initialCamTheta: number = 0;
  private _initialCamPhi: number = 0;
  private _hasExplicitInitialCamera: boolean = false;

  /**
   * The default camera controller attached if none is manually registered in setupScene().
   * 'fly' (default): 6-DOF spectator FlyCam (WASD + QE/Space/C + mouse look + Shift boost + Alt slow).
   * 'orbit': Turntable OrbitController around target.
   * 'none': No camera controller automatically attached.
   */
  protected defaultCameraController: "fly" | "orbit" | "none" = "fly";

  /** Base flight speed when using the default FlyController. Defaults to 7.0 units/sec. */
  protected defaultMoveSpeed: number = 7.0;

  /** Whether collisions with scene geometry are enabled for the default FlyController. Defaults to false (noclip). */
  protected defaultFlyCollision: boolean = false;

  /**
   * Default vertical field of view in radians for the perspective camera, used by
   * {@link configureCamera}. Defaults to 65deg (the value the showcases historically used).
   */
  protected defaultFov: number = (65 * Math.PI) / 180;

  /** Default near plane distance for the perspective camera, used by {@link configureCamera}. */
  protected defaultNear: number = 0.1;

  /** Default far plane distance for the perspective camera, used by {@link configureCamera}. */
  protected defaultFar: number = 1000;

  /**
   * The constructor is passed to Application.
   * Also registers the global keyboard listener for showcases.
   */
  constructor(config: EngineOptions = {}) {
    const rendererTypeOverride = getRendererTypeFromQuery();
    super(rendererTypeOverride ? { ...config, rendererType: rendererTypeOverride } : config);
    this.captureFrameRate = getCaptureFrameRateFromQuery() ?? 0;
    window.addEventListener("keydown", this._showcaseKeyDownHandler);
    this._initShowcaseNavigation();
  }

  /**
   * Sets the initial/reference camera position and target for this showcase.
   * Immediately synchronizes position, target, spherical theta/phi angles and view matrix.
   * Calling this ensures pressing 'R' returns exactly to this perspective.
   */
  public setInitialCamera(position: Vector3D, target: Vector3D): void {
    this._hasExplicitInitialCamera = true;
    this._initialCamPos.copyFrom(position);
    this._initialCamTarget.copyFrom(target);
    this.camera.position.copyFrom(position);
    this.camera.target.copyFrom(target);
    const dir = target.clone().sub(position).normalize();
    this.camera.phi = Math.asin(dir.y);
    this.camera.theta = Math.atan2(dir.x, -dir.z);
    this._initialCamTheta = this.camera.theta;
    this._initialCamPhi = this.camera.phi;
    this.camera.updateViewMatrix();
  }

  /**
   * Resets the camera to its initial/reference position and orientation.
   * Can be invoked manually or triggered via the 'R' key.
   */
  public resetCamera(): void {
    this.camera.position.copyFrom(this._initialCamPos);
    this.camera.target.copyFrom(this._initialCamTarget);
    this.camera.theta = this._initialCamTheta;
    this.camera.phi = this._initialCamPhi;

    const relX = this.camera.position.x - this.camera.target.x;
    const relY = this.camera.position.y - this.camera.target.y;
    const relZ = this.camera.position.z - this.camera.target.z;
    const radius = Math.sqrt(relX * relX + relY * relY + relZ * relZ);

    if (this.camera.strategy && "radius" in this.camera.strategy) {
      (this.camera.strategy as { radius: number }).radius = radius;
      // Orbit strategies (Smooth/Stiff) place the camera at target + radius * (sinθ·cosφ, sinφ,
      // cosθ·cosφ), i.e. their angles describe `position - target`. The stored initial angles follow
      // the look-direction convention (`target - position`); reusing them mirrored the view below the
      // ground on `R`. Derive the orbit angles from the restored position instead.
      if (radius > 0.00001) {
        this.camera.phi = Math.asin(Math.max(-1, Math.min(1, relY / radius)));
        this.camera.theta = Math.atan2(relX, relZ);
      }
    }

    this.camera.updateViewMatrix();
  }

  public override async start(): Promise<void> {
    await super.start();
    if (!this._hasExplicitInitialCamera) {
      this._initialCamPos.copyFrom(this.camera.position);
      this._initialCamTarget.copyFrom(this.camera.target);
      const dir = this.camera.target.clone().sub(this.camera.position);
      const len = dir.length();
      if (len > 0.00001) {
        dir.scale(1.0 / len);
        this.camera.phi = Math.asin(Math.max(-0.9999, Math.min(0.9999, dir.y)));
        this.camera.theta = Math.atan2(dir.x, -dir.z);
      }
      this._initialCamTheta = this.camera.theta;
      this._initialCamPhi = this.camera.phi;
    }

    if (this.camera.behaviors.length === 0) {
      if (this.defaultCameraController === "fly") {
        this.camera.setStrategy(CameraStrategyType.FPS);
        this.camera.addBehavior(
          new FlyController({
            input: this.input,
            moveSpeed: this.defaultMoveSpeed,
            ...(this.defaultFlyCollision ? { scene: this.scene } : {}),
          }),
        );
      } else if (this.defaultCameraController === "orbit") {
        this.camera.setStrategy(CameraStrategyType.DEFAULT);
        this.camera.addBehavior(
          new OrbitController({
            input: this.input,
          }),
        );
      }
    }

    // Wait for the first rendered frame before announcing readiness, so the scene has actually
    // drawn once by the time external tooling observes `SHOWCASE_READY_EVENT`. `super.start()`
    // above both awaited `setupScene()` (which covers model/texture loading) and kicked off the
    // render loop, so this is purely about synchronizing with that loop's first painted frame.
    await this._waitForStableFrame();
    if (this._isShowcaseDestroyed) return;

    const rendererType = this.renderer?.type;
    window.dispatchEvent(
      new CustomEvent<{ rendererType?: RendererType }>(SHOWCASE_READY_EVENT, {
        detail: { rendererType },
      }),
    );
  }

  private _isShowcaseDestroyed: boolean = false;
  private _readyRafId: number | null = null;
  private _readyTimeoutId: number | null = null;
  private _readyResolve: (() => void) | null = null;

  /**
   * Resolves after `requestAnimationFrame` has produced a stable frame, waiting for any pending
   * WebGPU queue work (e.g. cold pipeline compilation under SwiftShader) so `SHOWCASE_READY_EVENT`
   * never fires before frame 1 has finished on the GPU. Falls back to a short timeout when
   * `requestAnimationFrame` is unavailable or never fires so readiness cannot dead-lock.
   */
  private async _waitForStableFrame(): Promise<void> {
    if (this._isShowcaseDestroyed) return;
    if (
      "function" !== typeof (window as unknown as Record<string, unknown>)["requestAnimationFrame"]
    ) {
      await this._waitForSingleFrame();
      return;
    }

    await this._waitForSingleFrame();
    if (this._isShowcaseDestroyed) return;

    const gpuQueue = this.renderer?.gpuDevice?.queue;
    if (gpuQueue && "function" === typeof gpuQueue.onSubmittedWorkDone) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          this._readyResolve = null;
          resolve();
        };
        this._readyResolve = finish;
        gpuQueue.onSubmittedWorkDone().then(finish, finish);
      });
      if (this._isShowcaseDestroyed) return;
    }

    // Wait one more frame so the finished frame (and TAA history init / swapchain present)
    // has landed before announcing readiness.
    await this._waitForSingleFrame();
  }

  private async _waitForSingleFrame(): Promise<void> {
    if (this._isShowcaseDestroyed) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (this._readyTimeoutId !== null) {
          window.clearTimeout(this._readyTimeoutId);
          this._readyTimeoutId = null;
        }
        if (this._readyRafId !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(this._readyRafId);
          this._readyRafId = null;
        }
        this._readyResolve = null;
        resolve();
      };
      this._readyResolve = finish;

      const raf = (window as unknown as Record<string, unknown>)["requestAnimationFrame"] as
        ((cb: FrameRequestCallback) => number) | undefined;
      if ("function" !== typeof raf) {
        this._readyTimeoutId = window.setTimeout(finish, 500);
        return;
      }
      this._readyTimeoutId = window.setTimeout(finish, 1500);
      this._readyRafId = raf((): void => {
        this._readyRafId = null;
        finish();
      });
    });
  }

  /**
   * Destroys the showcase instance, freeing resources and removing showcase-specific DOM/listeners.
   */
  public override destroy(): void {
    this._isShowcaseDestroyed = true;
    this._readyResolve?.();
    window.removeEventListener("keydown", this._showcaseKeyDownHandler);
    for (const btn of this._navButtons) {
      btn.remove();
    }
    this._navButtons = [];
    this.sceneParams.unmount();
    super.destroy();
  }

  /**
   * Creates the ◀/▶ buttons from the curated tour the `showcase-layout` Vite plugin writes onto the
   * header (`data-prev`/`data-next`, sourced from each index.html's `prev`/`next`). No ID list to
   * maintain: a page without tour attributes simply gets no buttons.
   */
  private _initShowcaseNavigation(): void {
    const header = document.getElementById("info");
    const prev = header?.dataset["prev"];
    const next = header?.dataset["next"];
    if (!prev && !next) return;

    const createButton = (
      text: string,
      position: "left" | "right" | "top-left",
      action: () => void,
    ): void => {
      const btn = document.createElement("button");
      btn.innerText = text;

      const style: Partial<CSSStyleDeclaration> = {
        position: "absolute",
        background: "rgba(0, 15, 25, 0.6)",
        border: "1px solid #b000ff",
        color: "#b000ff",
        padding: "8px 18px",
        borderRadius: "2px",
        cursor: "pointer",
        fontSize: "1.1rem",
        fontWeight: "700",
        textTransform: "uppercase",
        letterSpacing: "2px",
        zIndex: "1000",
        pointerEvents: "auto",
        transition: "all 0.3s ease",
        fontFamily: "inherit",
      };

      if (position === "left") {
        style.top = "24px";
        style.left = "20px";
      } else if (position === "right") {
        style.top = "24px";
        style.right = "20px";
      } else if (position === "top-left") {
        style.top = "20px";
        style.left = "20px";
      }

      Object.assign(btn.style, style);

      btn.onmouseenter = (): void => {
        btn.style.background = "#b000ff";
        btn.style.color = "#000";
        btn.style.boxShadow = "0 0 20px rgba(176, 0, 255, 0.8), 0 0 40px rgba(176, 0, 255, 0.4)";
      };
      btn.onmouseleave = (): void => {
        btn.style.background = "rgba(0, 15, 25, 0.6)";
        btn.style.color = "#b000ff";
        btn.style.boxShadow = "none";
      };

      btn.onclick = action;

      document.body.appendChild(btn);
      this._navButtons.push(btn);
    };

    // Path only: a renderer override (?rendererType=) is a per-page choice and is not carried along.
    const goTo = (relative: string): void => {
      window.location.href = new URL(relative, window.location.href).pathname;
    };
    if (prev) createButton("◀", "left", () => goTo(prev));
    if (next) createButton("▶", "right", () => goTo(next));
  }

  /**
   * Helper to wait for all currently loading assets to finish.
   * Useful to call at the end of setupScene.
   */
  protected async waitForAssets(): Promise<void> {
    if (!this.context.assetManager.isLoaded) {
      await this.context.assetManager.onLoaded();
    }
  }

  /**
   * Builds the perspective camera projection from the canvas size (instead of the window), using
   * {@link defaultFov} / {@link defaultNear} / {@link defaultFar}. No-ops for non-perspective
   * cameras (e.g. an orthographic showcase keeps its own projection). Subclasses keep their
   * historical framing by assigning the three fields before the call, then replacing their former
   * hand-written projection block with a single `this.configureCamera();`.
   */
  protected configureCamera(): void {
    if (!this.canvas) return; // start() assigns the canvas after renderer init; stay inert otherwise
    if (ProjectionType.PERSPECTIVE === this.camera.projection.type) {
      // A hidden / collapsed canvas reports 0x0: keep the previous aspect instead of NaN/Infinity.
      const height: number = this.canvas.clientHeight;
      const aspect: number =
        height > 0 && this.canvas.clientWidth > 0
          ? this.canvas.clientWidth / height
          : this.camera.aspect;
      // The Camera projection setter re-derives the aspect internally from `camera.aspect`, so it
      // is updated explicitly (the camera's stored aspect would otherwise shadow the canvas value).
      this.camera.aspect = aspect;
      this.camera.projection = new PerspectiveProjection({
        fov: this.defaultFov,
        aspect,
        near: this.defaultNear,
        far: this.defaultFar,
      });
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Loads the pre-baked image-based-lighting set (brdf LUT, diffuse irradiance cube and the five
   * prefilter mips) from `basePath` and applies it to the scene, with `environmentIntensity`
   * defaulting to the 1.5 the showcases conventionally used. All four loads run in parallel; a
   * failed load THROWS (fail fast, no silent `console.warn` swallow).
   * @param basePath Directory the IBL assets live in (may or may not end with `/`).
   * @param intensity Value to assign to `scene.environmentIntensity` after applying the maps.
   */
  protected async loadIbl(basePath: string, intensity: number = 1.5): Promise<void> {
    const base: string = basePath.endsWith("/") ? basePath : `${basePath}/`;
    // BRDF LUT is a data texture (its V axis is roughness, not image "top"), so it must NOT be
    // flipped by the `flipY: true` default -- same doctrine as glTF and cubemap textures.
    const brdfLUT: Promise<Texture> = Texture.fromUrl(`${base}brdf_lut.webp`, { flipY: false });
    const irradianceMap: CubeTexture = new CubeTexture();
    const prefilterMap: CubeTexture = new CubeTexture();
    await Promise.all([
      brdfLUT,
      irradianceMap.loadFrom(`${base}irradiance.webp`, CubeLayout.CROSS_HORIZONTAL),
      prefilterMap.loadMipmapsFrom(
        [
          `${base}prefilter/mip0.webp`,
          `${base}prefilter/mip1.webp`,
          `${base}prefilter/mip2.webp`,
          `${base}prefilter/mip3.webp`,
          `${base}prefilter/mip4.webp`,
        ],
        CubeLayout.CROSS_HORIZONTAL,
      ),
    ]);
    this.scene.brdfLUT = await brdfLUT;
    this.scene.irradianceMap = irradianceMap;
    this.scene.prefilterMap = prefilterMap;
    this.scene.environmentIntensity = intensity;
  }

  /**
   * Loads a skybox cube map, attaches a `Skybox` object (geometry size `size`, `frustumCulled =
   * false`, {@link SkyboxMaterial}) to the scene and returns the loaded cube map so callers can
   * keep reusing it as a material `envMap`. The skybox vertex shaders (all backends) bind
   * themselves to the camera since 3a087deb, so no per-frame camera-follow code is needed. A
   * failed load THROWS (fail fast, no silent `console.warn` swallow).
   */
  protected async loadSkybox(path: string, size: number = 1000): Promise<CubeTexture> {
    const cubeMap: CubeTexture = new CubeTexture();
    await cubeMap.loadFrom(path, CubeLayout.CROSS_HORIZONTAL);
    const skybox: Object3D = new Object3D("Skybox");
    skybox.geometry = new Cube({ size }).getGeometryData();
    skybox.material = new SkyboxMaterial({ cubeMap });
    skybox.frustumCulled = false;
    this.scene.add(skybox);
    return cubeMap;
  }

  /**
   * Central keyboard control for all showcasess.
   * Inheriting classes can override this method and call super.onKeyDown(event).
   */
  protected onKeyDown(event: KeyboardEvent): void {
    const rendererTarget = AbstractShowcase._RENDERER_SWITCH_KEYS[event.code];
    if (rendererTarget && this._isRendererSwitchShortcut(event)) {
      event.preventDefault();
      // Skip the round-trip if the requested backend already came up (e.g. default BEST resolved
      // to WebGPU): the visual state is identical, a reload would only waste GPU init work.
      if (this.renderer?.type === rendererTarget) return;
      this._switchRenderer(rendererTarget);
      return;
    }
    if (Keys.B === event.code) {
      this.debug = !this.debug;
    }
    if (event.key === "r" || event.key === "R") {
      this.resetCamera();
    }
  }

  /**
   * True when Option/Alt is held and no other modifier is pressed, keeping the combo unambiguous
   * and clear of browser shortcuts (tab switching, screenshots) and showcase digit keys.
   */
  private _isRendererSwitchShortcut(event: KeyboardEvent): boolean {
    return event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
  }

  /**
   * Writes a `?rendererType=` override into the page URL (preserving any other query params) and
   * triggers a full reload. The engine re-reads the param at boot via
   * {@link getRendererTypeFromQuery}, so switching needs no runtime renderer recreation.
   */
  private _switchRenderer(rendererType: RendererType): void {
    console.info(`[Showcase] Switching renderer to ${rendererType}...`);
    const url = new URL(window.location.href);
    url.searchParams.set("rendererType", rendererType);
    window.location.href = url.toString();
  }

  /**
   * A hook method that is called when the canvas element is recreated.
   * By default, it binds the click event to request PointerLock. Inheriting classes can override this if needed.
   */
  protected onCanvasRecreated(): void {
    this.canvas.addEventListener("click", (event: MouseEvent): void => {
      // Wenn SHIFT gedrückt ist, ignorieren wir den PointerLock (damit der Inspector arbeiten kann)
      if (event.shiftKey) return;

      if (!this.input.isPointerLocked) {
        this.input.requestPointerLock(this.canvas);
      }
    });
  }

  /**
   * Default update method for examples. Subclasses can override this to implement custom logic.
   * @param _deltaTime Time elapsed since the last frame.
   */
  protected update(_deltaTime: number): void {
    // Default implementation does nothing
  }
}
