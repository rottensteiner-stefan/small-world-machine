import * as nodeModule from "node:module";
import { load, resolve } from "./_wgsl_raw_loader.mjs";

if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({ resolve, load });
} else {
  nodeModule.register(new URL("./_wgsl_raw_loader.mjs", import.meta.url).href);
}
