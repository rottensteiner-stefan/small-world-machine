import {
  AbstractShowcase,
  AmbientLight,
  CameraStrategyType,
  Color,
  DirectionalLight,
  Grid,
  Object3D,
  ObjLoader,
  OrbitController,
  PhongMaterial,
  Vector3D,
  WireframeMaterial,
} from "@small-world-machine/engine";
import { Hud } from "./Hud.js";

export class Showcase extends AbstractShowcase {
  private _carModel: Object3D | undefined;
  private _currentColorIndex: number = 0;
  private _currentScale: number = 5.0;
  private _autoRotate: boolean = false;
  private _rotateSpeed: number = 1.0;
  private _hud: Hud | undefined;

  protected override async setupScene(): Promise<void> {
    this.defaultFov = (75 * Math.PI) / 180;
    this.configureCamera();

    this.setInitialCamera(new Vector3D(5, 4, 8), new Vector3D(0, 0.5, 0));

    // Turntable orbit around the grid center (target = (0,0,0)) so drag-to-rotate pivots
    // at the middle of the grid, matching the pre-migration behavior.
    this.camera.setStrategy(CameraStrategyType.HYBRID_SYNC);
    this.camera.target.set(0, 0.5, 0);
    this.camera.addBehavior(new OrbitController({ input: this.input }));

    const ambientLight: AmbientLight = new AmbientLight({ color: Color.WHITE, intensity: 0.3 });
    this.scene.add(ambientLight);

    const sun: DirectionalLight = new DirectionalLight({ color: Color.WHITE, intensity: 0.8 });
    sun.direction.set(-1, -1, -1);
    this.scene.add(sun);

    const gridObj: Object3D = new Object3D("Floor");
    gridObj.geometry = new Grid({ size: 20, divisions: 20 }).getGeometryData();
    const gridMat: WireframeMaterial = new WireframeMaterial();
    gridMat.color = Color.fromName("darkslategray")!;
    gridObj.material = gridMat;
    this.scene.add(gridObj);

    const loader: ObjLoader = new ObjLoader();
    loader.setBasePath("./assets/models/");

    try {
      this._carModel = await loader.load("vehicle-racer.obj");
      this._setCarScale(this._currentScale);
      this._setCarColor(this._currentColorIndex);
      this._carModel.position.set(0, 0.0, 0);
      this.scene.add(this._carModel);
    } catch (error: unknown) {
      console.error("[Showcase 3] Error loading model:", error);
    }

    this._hud = new Hud(
      {
        colorIndex: this._currentColorIndex,
        scale: this._currentScale,
        autoRotate: this._autoRotate,
        rotateSpeed: this._rotateSpeed,
      },
      {
        setColorIndex: (idx: number): void => this._setCarColor(idx),
        setScale: (scale: number): void => this._setCarScale(scale),
        setAutoRotate: (on: boolean): void => this._setAutoRotate(on),
        setRotateSpeed: (spd: number): void => this._setRotateSpeed(spd),
        reset: (): void => this._reset(),
      },
    );
  }

  private _setCarColor(index: number): void {
    this._currentColorIndex = index;
    if (!this._carModel) return;

    // Find the parts of the car that use the colormap material
    this._carModel.traverse((child) => {
      if (child.material instanceof PhongMaterial && child.material.diffuseMap) {
        // Shifting the X offset picks a different color column in colormap.webp (8 columns of 64px, step 0.125)
        child.material.diffuseMap.offset.x = index * 0.125;
      }
    });
    this._hud?.syncColor(index);
  }

  private _setCarScale(scale: number): void {
    this._currentScale = scale;
    if (!this._carModel) return;

    this._carModel.scale.set(scale, scale, scale);
    this._hud?.syncScale(scale);
  }

  private _setAutoRotate(enabled: boolean): void {
    this._autoRotate = enabled;
    this._hud?.syncAutoRotate(enabled);
  }

  private _setRotateSpeed(speed: number): void {
    this._rotateSpeed = speed;
    this._hud?.syncRotateSpeed(speed);
  }

  private _reset(): void {
    this._setCarScale(5.0);
    this._setCarColor(0);
    this._setAutoRotate(false);
    this._setRotateSpeed(1.0);
    if (this._carModel) {
      this._carModel.rotation.set(0, 0, 0);
    }
    this.setInitialCamera(new Vector3D(5, 4, 8), new Vector3D(0, 0.5, 0));
    this.camera.target.set(0, 0.5, 0);
  }

  protected override update(deltaTime: number): void {
    if (this._autoRotate && this._carModel) {
      this._carModel.rotation.y += deltaTime * this._rotateSpeed * 0.8;
    }
  }

  protected override onKeyDown(event: KeyboardEvent): void {
    super.onKeyDown(event);
    if (this._hud?.handleKey(event)) {
      event.preventDefault();
    }
  }

  public override destroy(): void {
    this._hud?.dispose();
    super.destroy();
  }
}

const app = new Showcase();
app.start().catch((err: unknown) => console.error("[Showcase3] Failed to start:", err));
