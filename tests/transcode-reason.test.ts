import { describe, expect, it } from "vitest";
import type { AppSettings, EncoderCapabilities } from "@shared/types.js";
import { DEFAULT_SETTINGS } from "@shared/defaults.js";
import { initialState, mergeSignals } from '@shared/plex/modules/framework.js'
import { analyzeFile } from "@shared/plex/analyze.js";
import { mainAudio, mp4, video } from "./fixtures.js";

const CPU_ONLY: EncoderCapabilities = {
  platform: "linux",
  available: [],
  nvenc: false,
  videotoolbox: false,
  qsv: false,
  amf: false,
  libplacebo: false,
};
const NVENC: EncoderCapabilities = { ...CPU_ONLY, nvenc: true };

const settings = (over: Partial<AppSettings>): AppSettings => ({
  ...DEFAULT_SETTINGS,
  ...over,
});
const fileOf = (over: Parameters<typeof video>[0]) =>
  mp4([
    video({ language: "eng", ...over }),
    mainAudio({ index: 1, language: "eng" }),
  ]);

const MPEG2 = fileOf({ codec: "mpeg2video", profile: "Main" });
const H264 = fileOf({ codec: "h264", profile: "High" });
const INTERLACED_MPEG2 = fileOf({
  codec: "mpeg2video",
  profile: "Main",
  isInterlaced: true,
});

describe("why a re-encode is wanted", () => {
  it("calls an MPEG-2 file unplayable", () => {
    const result = analyzeFile(MPEG2, settings({}), undefined, CPU_ONLY);
    expect(result.plan.transcodeReason).toBe("unplayable");
  });

  it("calls an off-target H.264 file a preference", () => {
    const result = analyzeFile(
      H264,
      settings({ preferredVideoEncoding: "hevc" }),
      undefined,
      NVENC,
    );
    expect(result.plan.transcodeReason).toBe("preference");
  });

  it("calls a file that is both, unplayable", () => {
    const result = analyzeFile(
      INTERLACED_MPEG2,
      settings({ preferredVideoEncoding: "hevc" }),
      undefined,
      NVENC,
    );
    expect(result.plan.transcodeReason).toBe("unplayable");
    expect(result.plan.requiresTranscode).toBe(true);
  });

  it("calls an interlaced MPEG-2 file unplayable on a CPU-only machine too", () => {
    const result = analyzeFile(
      INTERLACED_MPEG2,
      settings({ preferredVideoEncoding: "hevc" }),
      undefined,
      CPU_ONLY,
    );
    expect(result.plan.transcodeReason).toBe("unplayable");
    expect(result.plan.requiresTranscode).toBe(true);
  });

  it("records no reason when nothing asks for a re-encode", () => {
    const result = analyzeFile(
      H264,
      settings({ preferredVideoEncoding: "hevc" }),
      undefined,
      CPU_ONLY,
    );
    expect(result.plan.transcodeReason).toBeUndefined();
  });
});

describe('merging reasons', () => {
  const fold = (order: Array<'unplayable' | 'preference'>) =>
    order.reduce(
      (state, transcodeReason) => mergeSignals(state, { needsTranscode: true, transcodeReason }),
      initialState(DEFAULT_SETTINGS)
    ).transcodeReason

  it('lets unplayable win in either order', () => {
    expect(fold(['preference', 'unplayable'])).toBe('unplayable')
    expect(fold(['unplayable', 'preference'])).toBe('unplayable')
  })
})
