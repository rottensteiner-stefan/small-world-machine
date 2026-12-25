import { describe, expect, it, vi } from "vitest";
import { WebGL2Renderer } from "../../src/renderers/WebGL2/WebGL2Renderer.js";

describe("B8: WebGL Texture Unit State Cache, Conflict Unbinding and Cull Face Sync", () => {
  function createMockRenderer(): {
    renderer: WebGL2Renderer;
    mockGl: WebGL2RenderingContext;
    bindTexture: ReturnType<typeof vi.fn>;
    activeTexture: ReturnType<typeof vi.fn>;
    enable: ReturnType<typeof vi.fn>;
    disable: ReturnType<typeof vi.fn>;
  } {
    const bindTexture = vi.fn();
    const activeTexture = vi.fn();
    const enable = vi.fn();
    const disable = vi.fn();

    const mockGl = {
      TEXTURE0: 0x84c0,
      TEXTURE_2D: 0x0de1,
      TEXTURE_CUBE_MAP: 0x8513,
      CULL_FACE: 0x0b44,
      bindTexture,
      activeTexture,
      enable,
      disable,
    } as unknown as WebGL2RenderingContext;

    const renderer = Object.create(WebGL2Renderer.prototype, {
      gl: { value: mockGl, writable: true },
      _activeTextureUnit: { value: -1, writable: true },
      _boundTex2D: { value: new Array(32).fill(null), writable: true },
      _boundTexCube: { value: new Array(32).fill(null), writable: true },
      _boundTex2DArray: { value: new Array(32).fill(null), writable: true },
      _stateCullFaceEnabled: { value: null, writable: true },
    });

    return { renderer, mockGl, bindTexture, activeTexture, enable, disable };
  }

  it("skips redundant activeTexture and bindTexture calls for the same texture unit and target", () => {
    const { renderer, bindTexture, activeTexture, mockGl } = createMockRenderer();
    const dummyTex = {} as WebGLTexture;

    // First bind on unit 0
    renderer.bindTextureUnit(0, mockGl.TEXTURE_2D, dummyTex);
    expect(activeTexture).toHaveBeenCalledTimes(1);
    expect(activeTexture).toHaveBeenCalledWith(mockGl.TEXTURE0);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_2D, dummyTex);

    // Rebinding the same texture on unit 0 should be a no-op (cached)
    bindTexture.mockClear();
    activeTexture.mockClear();
    renderer.bindTextureUnit(0, mockGl.TEXTURE_2D, dummyTex);
    expect(activeTexture).not.toHaveBeenCalled();
    expect(bindTexture).not.toHaveBeenCalled();
  });

  it("automatically unbinds conflicting targets (TEXTURE_2D vs TEXTURE_CUBE_MAP vs TEXTURE_2D_ARRAY)", () => {
    const { renderer, bindTexture, mockGl } = createMockRenderer();
    const tex2D = { id: "2D" } as unknown as WebGLTexture;
    const texCube = { id: "Cube" } as unknown as WebGLTexture;
    const texArray = { id: "Array" } as unknown as WebGLTexture;
    const TEXTURE_2D_ARRAY = 0x8c1a;

    // 1. Bind TEXTURE_2D on unit 2
    renderer.bindTextureUnit(2, mockGl.TEXTURE_2D, tex2D);
    expect(bindTexture).toHaveBeenLastCalledWith(mockGl.TEXTURE_2D, tex2D);

    // 2. Transition unit 2 to TEXTURE_CUBE_MAP: must first unbind TEXTURE_2D
    bindTexture.mockClear();
    renderer.bindTextureUnit(2, mockGl.TEXTURE_CUBE_MAP, texCube);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_2D, null);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_CUBE_MAP, texCube);

    // 3. Transition unit 2 to TEXTURE_2D_ARRAY: must first unbind TEXTURE_CUBE_MAP
    bindTexture.mockClear();
    renderer.bindTextureUnit(2, TEXTURE_2D_ARRAY, texArray);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_CUBE_MAP, null);
    expect(bindTexture).toHaveBeenCalledWith(TEXTURE_2D_ARRAY, texArray);

    // 4. Transition unit 2 back to TEXTURE_2D: must unbind TEXTURE_2D_ARRAY
    bindTexture.mockClear();
    renderer.bindTextureUnit(2, mockGl.TEXTURE_2D, tex2D);
    expect(bindTexture).toHaveBeenCalledWith(TEXTURE_2D_ARRAY, null);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_2D, tex2D);
  });

  it("syncs cull face state and skips redundant GL calls", () => {
    const { renderer, enable, disable, mockGl } = createMockRenderer();

    // Enabling cull face first time
    renderer.setCullFaceEnabled(true);
    expect(enable).toHaveBeenCalledTimes(1);
    expect(enable).toHaveBeenCalledWith(mockGl.CULL_FACE);

    // Enabling again should be a cache hit
    enable.mockClear();
    renderer.setCullFaceEnabled(true);
    expect(enable).not.toHaveBeenCalled();

    // Disabling cull face
    renderer.setCullFaceEnabled(false);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledWith(mockGl.CULL_FACE);

    // Disabling again should be a cache hit
    disable.mockClear();
    renderer.setCullFaceEnabled(false);
    expect(disable).not.toHaveBeenCalled();
  });

  it("resetStateCache flushes the texture and cull face cache", () => {
    const { renderer, bindTexture, enable, mockGl } = createMockRenderer();
    const dummyTex = {} as WebGLTexture;

    renderer.bindTextureUnit(1, mockGl.TEXTURE_2D, dummyTex);
    renderer.setCullFaceEnabled(true);

    renderer.resetStateCache();

    bindTexture.mockClear();
    enable.mockClear();

    // After reset, re-binding the same texture and enabling cull face issues fresh GL calls
    renderer.bindTextureUnit(1, mockGl.TEXTURE_2D, dummyTex);
    renderer.setCullFaceEnabled(true);

    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_2D, dummyTex);
    expect(enable).toHaveBeenCalledWith(mockGl.CULL_FACE);
  });

  it("invalidateActiveTextureUnit clears only the active unit so the next bindTextureUnit rebinds", () => {
    const { renderer, bindTexture, mockGl } = createMockRenderer();
    const tex0 = { id: "tex0" } as unknown as WebGLTexture;
    const tex1 = { id: "tex1" } as unknown as WebGLTexture;

    renderer.bindTextureUnit(0, mockGl.TEXTURE_2D, tex0);
    renderer.bindTextureUnit(1, mockGl.TEXTURE_2D, tex1);
    renderer.invalidateActiveTextureUnit();

    bindTexture.mockClear();
    renderer.bindTextureUnit(0, mockGl.TEXTURE_2D, tex0);
    expect(bindTexture).not.toHaveBeenCalled();

    renderer.bindTextureUnit(1, mockGl.TEXTURE_2D, tex1);
    expect(bindTexture).toHaveBeenCalledWith(mockGl.TEXTURE_2D, tex1);
  });
});
