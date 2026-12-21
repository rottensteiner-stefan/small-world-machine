import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AudioSystem, Vector3D } from "../../src/index.js";
import { makeMockAudioContext } from "./mockAudioContext.js";

describe("AudioSystem", () => {
  let context: AudioContext;
  let audio: AudioSystem;

  beforeEach(() => {
    context = makeMockAudioContext();
    audio = new AudioSystem(context);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("should clamp master volume between 0 and 1", () => {
    audio.setMasterVolume(0.5);
    expect(audio.masterGain.gain.value).toBe(0.5);
    audio.setMasterVolume(5);
    expect(audio.masterGain.gain.value).toBe(1);
    audio.setMasterVolume(-5);
    expect(audio.masterGain.gain.value).toBe(0);
  });

  it("should clamp SFX and music volume between 0 and 1", () => {
    audio.setSFXVolume(2);
    expect(audio.sfxGain.gain.value).toBe(1);
    audio.setMusicVolume(-1);
    expect(audio.musicGain.gain.value).toBe(0);
  });

  it("should resume a suspended context", () => {
    (context as unknown as { state: string }).state = "suspended";
    audio.resume();
    expect(context.resume).toHaveBeenCalledTimes(1);
  });

  it("should not resume a running context", () => {
    audio.resume();
    expect(context.resume).not.toHaveBeenCalled();
  });

  it("should return null when playing a sound that was never loaded", () => {
    expect(audio.play("does-not-exist")).toBeNull();
  });

  it("should return null when playing a spatial sound that was never loaded", () => {
    expect(audio.playSpatial("does-not-exist", new Vector3D())).toBeNull();
  });

  it("should load and play a sound", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
        }),
      ),
    );

    await audio.load("./explosion.wav", "explosion");
    const source = audio.play("explosion", true, 0.5);

    expect(source).not.toBeNull();
    expect(context.createBufferSource).toHaveBeenCalled();
  });

  it("should not re-fetch a sound that's already loaded", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await audio.load("./explosion.wav", "explosion");
    await audio.load("./explosion.wav", "explosion");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should dispatch AUDIO_LOADED on the injected bus after a successful load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
      ),
    );
    const events: import("../../src/index.js").Events = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
    const subscribed = new AudioSystem(makeMockAudioContext(), events);

    await subscribed.load("./explosion.wav", "boom");

    expect(events.dispatchEvent).toHaveBeenCalledWith(
      "AudioLoaded",
      expect.objectContaining({ name: "boom", url: "./explosion.wav" }),
    );
  });

  it("should reject a failed download with the URL instead of decoding the error page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 404,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
        }),
      ),
    );

    await expect(audio.load("./missing.mp3", "missing")).rejects.toThrow("./missing.mp3: HTTP 404");
    expect(context.decodeAudioData).not.toHaveBeenCalled();
  });

  it("should propagate a failed decode to the caller instead of swallowing it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
      ),
    );
    vi.mocked(context.decodeAudioData).mockRejectedValueOnce(new Error("bad audio"));

    await expect(audio.load("./broken.wav", "broken")).rejects.toThrow("bad audio");
  });

  it("should play a spatial sound with the given position", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
      ),
    );

    await audio.load("./explosion.wav", "explosion");
    const result = audio.playSpatial("explosion", new Vector3D(1, 2, 3));

    expect(result).not.toBeNull();
    expect(result?.panner.positionX.value).toBe(1);
    expect(result?.panner.positionY.value).toBe(2);
    expect(result?.panner.positionZ.value).toBe(3);
  });

  it("should update the listener position from the camera", () => {
    const camera = {
      position: new Vector3D(1, 2, 3),
      target: new Vector3D(1, 2, 2), // theta = phi = 0 -> forward is (0, 0, -1), looking down -Z
      theta: 0,
      phi: 0,
    } as unknown as import("../../src/index.js").CameraInterfaceData;

    audio.updateListener(camera);

    const listener = context.listener;
    expect(listener.positionX.value).toBe(1);
    expect(listener.positionY.value).toBe(2);
    expect(listener.positionZ.value).toBe(3);
    // theta = phi = 0 -> forward should be (0, 0, -1) (looking down -Z)
    expect(listener.forwardX.value).toBeCloseTo(0);
    expect(listener.forwardY.value).toBeCloseTo(0);
    expect(listener.forwardZ.value).toBeCloseTo(-1);
  });

  it("orients the listener along the real target direction, not a mirrored spherical guess (D01)", () => {
    // theta = PI/2 with the engine convention (right-handed, -Z forward) means the view aims at
    // world +X: forward must be (1, 0, 0) -- the pre-fix `-sin(theta)` mirrored this to -X and the
    // old test only covered theta = 0, which is blind to the sign because both signs vanish.
    const camera = {
      position: new Vector3D(0, 0, 0),
      target: new Vector3D(1, 0, 0),
      theta: Math.PI / 2,
      phi: 0,
    } as unknown as import("../../src/index.js").CameraInterfaceData;

    audio.updateListener(camera);

    const listener = context.listener;
    expect(listener.forwardX.value).toBeCloseTo(1);
    expect(listener.forwardY.value).toBeCloseTo(0);
    expect(listener.forwardZ.value).toBeCloseTo(0);
  });

  it("falls back to the engine convention formula when the camera target is degenerate (D01)", () => {
    // target == position has no direction; the update must not throw and must use the theta/phi
    // convention with the corrected sign (right-handed, -Z forward).
    const camera = {
      position: new Vector3D(5, 5, 5),
      target: new Vector3D(5, 5, 5),
      theta: Math.PI / 2,
      phi: 0,
    } as unknown as import("../../src/index.js").CameraInterfaceData;

    expect(() => audio.updateListener(camera)).not.toThrow();
    const listener = context.listener;
    expect(listener.forwardX.value).toBeCloseTo(1);
    expect(listener.forwardY.value).toBeCloseTo(0);
    expect(listener.forwardZ.value).toBeCloseTo(0);
  });

  describe("endless sound lifecycle (startDrone/startFire leak fix)", () => {
    function oscillatorMocks(): { stop: ReturnType<typeof vi.fn> }[] {
      return (context.createOscillator as ReturnType<typeof vi.fn>).mock.results.map(
        (r) => r.value,
      );
    }
    function bufferSourceMocks(): { stop: ReturnType<typeof vi.fn> }[] {
      return (context.createBufferSource as ReturnType<typeof vi.fn>).mock.results.map(
        (r) => r.value,
      );
    }

    it("startDrone() returns a handle whose stop() stops every oscillator/noise source it created", () => {
      const handle = audio.startDrone();
      const oscillators = oscillatorMocks();
      const buffers = bufferSourceMocks();
      expect(oscillators.length).toBeGreaterThan(0);
      expect(buffers.length).toBeGreaterThan(0);

      handle.stop();

      for (const osc of oscillators) expect(osc.stop).toHaveBeenCalledTimes(1);
      for (const buf of buffers) expect(buf.stop).toHaveBeenCalledTimes(1);
    });

    it("startDrone()'s handle.stop() is idempotent -- calling it twice does not stop nodes twice", () => {
      const handle = audio.startDrone();
      const [firstOscillator] = oscillatorMocks();

      handle.stop();
      handle.stop();

      expect(firstOscillator!.stop).toHaveBeenCalledTimes(1);
    });

    it("startFire() returns a handle whose stop() stops the noise source it created", () => {
      const handle = audio.startFire(new Vector3D());
      const [noiseSource] = bufferSourceMocks();

      handle.stop();

      expect(noiseSource!.stop).toHaveBeenCalledTimes(1);
    });

    it("dispose() stops every still-active drone/fire sound even if the caller never called stop()", () => {
      audio.startDrone();
      audio.startFire(new Vector3D());
      const oscillators = oscillatorMocks();
      const buffers = bufferSourceMocks();

      audio.dispose();

      for (const osc of oscillators) expect(osc.stop).toHaveBeenCalledTimes(1);
      for (const buf of buffers) expect(buf.stop).toHaveBeenCalledTimes(1);
    });

    it("dispose() does not double-stop a sound the caller already stopped itself", () => {
      const handle = audio.startFire(new Vector3D());
      const [noiseSource] = bufferSourceMocks();
      handle.stop();

      audio.dispose();

      expect(noiseSource!.stop).toHaveBeenCalledTimes(1);
    });

    const withWindowAudioContext = (mockCtx: AudioContext, fn: () => void): void => {
      const globalRecord = globalThis as unknown as Record<string, unknown>;
      const hadWindow = "window" in globalThis;
      const win = (hadWindow ? globalRecord["window"] : {}) as Record<string, unknown>;
      const origAudioContext = win["AudioContext"];
      if (!hadWindow) {
        Object.defineProperty(globalThis, "window", {
          value: win,
          configurable: true,
          writable: true,
        });
      }
      win["AudioContext"] = function MockAudioContext(): AudioContext {
        return mockCtx;
      };
      try {
        fn();
      } finally {
        if (!hadWindow) {
          delete globalRecord["window"];
        } else {
          win["AudioContext"] = origAudioContext;
        }
      }
    };

    it("dispose() does not close an injected AudioContext (AU03)", () => {
      audio.dispose();
      expect(context.close).not.toHaveBeenCalled();
      expect(audio.masterGain.disconnect).toHaveBeenCalledTimes(1);
    });

    it("dispose() closes a self-created AudioContext (AU03)", () => {
      const ownedContext = makeMockAudioContext();
      withWindowAudioContext(ownedContext, () => {
        const ownedAudio = new AudioSystem();
        ownedAudio.dispose();
        expect(ownedContext.close).toHaveBeenCalledTimes(1);
      });
    });

    it("dispose() does not try to close an already-closed owned context", () => {
      const ownedContext = makeMockAudioContext();
      (ownedContext as unknown as { state: string }).state = "closed";
      withWindowAudioContext(ownedContext, () => {
        const ownedAudio = new AudioSystem();
        ownedAudio.dispose();
        expect(ownedContext.close).not.toHaveBeenCalled();
      });
    });
  });

  describe("Audit E4 lifecycle & spatial regressions", () => {
    it("disconnects one-shot play/playSpatial/playFootstep nodes on onended (AU01)", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
        ),
      );
      await audio.load("./hit.wav", "hit");

      const src = audio.play("hit")!;
      expect(typeof src.onended).toBe("function");
      src.onended?.(new Event("ended"));
      expect(src.disconnect).toHaveBeenCalledTimes(1);

      const spatial = audio.playSpatial("hit", new Vector3D(1, 2, 3))!;
      spatial.source.onended?.(new Event("ended"));
      expect(spatial.source.disconnect).toHaveBeenCalledTimes(1);
      expect(spatial.panner.disconnect).toHaveBeenCalledTimes(1);

      audio.playFootstep();
      const oscs = (context.createOscillator as ReturnType<typeof vi.fn>).mock.results;
      const lastOsc = oscs[oscs.length - 1]!.value as OscillatorNode;
      lastOsc.onended?.(new Event("ended"));
      expect(lastOsc.disconnect).toHaveBeenCalledTimes(1);
    });

    it("keeps listener up orthogonal to forward when looking straight up or down (AU04)", () => {
      const camera = {
        position: new Vector3D(0, 0, 0),
        target: new Vector3D(0, 1, 0),
        up: new Vector3D(0, 1, 0),
        theta: 0,
        phi: Math.PI / 2,
      } as unknown as import("../../src/index.js").CameraInterfaceData;

      audio.updateListener(camera);
      const l = context.listener;
      const dot =
        l.forwardX.value * l.upX.value +
        l.forwardY.value * l.upY.value +
        l.forwardZ.value * l.upZ.value;
      const upLen = Math.hypot(l.upX.value, l.upY.value, l.upZ.value);
      expect(Math.abs(dot)).toBeLessThan(1e-5);
      expect(upLen).toBeCloseTo(1, 5);
    });

    it("deduplicates concurrent load() calls and clears buffers on dispose() (AU05/AU06)", async () => {
      let resolveFetch!: (v: Response) => void;
      const fetchMock = vi.fn(
        () =>
          new Promise<Response>((r) => {
            resolveFetch = r;
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const p1 = audio.load("./boom.wav", "boom");
      const p2 = audio.load("./boom.wav", "boom");
      resolveFetch({
        ok: true,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
      } as unknown as Response);
      await Promise.all([p1, p2]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(context.decodeAudioData).toHaveBeenCalledTimes(1);

      audio.dispose();
      expect(audio.play("boom")).toBeNull();
    });

    it("ignores non-positive and NaN durations in playTone and playWhiteNoiseBurst", () => {
      const oscCountBefore = (context.createOscillator as ReturnType<typeof vi.fn>).mock.calls
        .length;
      const bufCountBefore = (context.createBufferSource as ReturnType<typeof vi.fn>).mock.calls
        .length;

      audio.playTone(440, 0);
      audio.playTone(440, -0.5);
      audio.playTone(440, NaN);
      audio.playWhiteNoiseBurst(0);
      audio.playWhiteNoiseBurst(-0.1);
      audio.playWhiteNoiseBurst(NaN);

      expect((context.createOscillator as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        oscCountBefore,
      );
      expect((context.createBufferSource as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        bufCountBefore,
      );
    });
  });
});
