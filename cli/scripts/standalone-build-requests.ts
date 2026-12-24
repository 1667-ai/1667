import type { BuildIdentity } from "../../shared/build-identity.js";
import type {
  StandaloneCompiler
} from "../../shared/standalone-compile-target.js";
import type { WebAsset } from "../../host/web-server.js";
import { encodeWebAssets } from "../src/web-assets-codec.js";

export interface StandaloneProductBuildOptions {
  readonly entrypoints: string[];
  readonly outputFile: string;
  readonly buildIdentity: BuildIdentity;
  readonly tiktokenWasmBase64: string;
  readonly photonWasmBase64: string;
  readonly embeddedWorkerSource: string | undefined;
  /** Embedded so a compiled `1667` never needs `web/` on disk at runtime —
   *  unlike `embeddedWorkerSource`, every platform gets this, not only
   *  Windows. See `cli/src/web-assets.ts`. */
  readonly webAssets: ReadonlyMap<string, WebAsset>;
}

export interface PromptTokenizerBuildOptions {
  readonly entrypoint: string;
  readonly outputFile: string;
  readonly tiktokenWasmBase64: string;
}

export function buildStandaloneProduct<Result>(
  compiler: StandaloneCompiler<Result>,
  options: StandaloneProductBuildOptions
): Promise<Result> {
  return compiler.product({
    entrypoints: options.entrypoints,
    compile: {
      outfile: options.outputFile,
      // A trusted executable must not run preload code or absorb backend
      // routing from the directory in which a user launches it.
      autoloadBunfig: false,
      autoloadDotenv: false
    },
    define: {
      __AI_1667_BUILD_IDENTITY__: JSON.stringify(options.buildIdentity),
      __AI_1667_TIKTOKEN_WASM_BASE64__: JSON.stringify(
        options.tiktokenWasmBase64
      ),
      __AI_1667_PHOTON_WASM_BASE64__: JSON.stringify(
        options.photonWasmBase64
      ),
      __AI_1667_EMBEDDED_WORKER_SOURCE__:
        options.embeddedWorkerSource === undefined
          ? "undefined"
          : JSON.stringify(options.embeddedWorkerSource),
      __AI_1667_WEB_ASSETS__: JSON.stringify(encodeWebAssets(options.webAssets))
    },
    // `vite` is a second guard behind `cli/src/web-assets.ts`'s non-literal
    // `import()` of its builder: even if Bun's bundler tried to resolve that
    // dynamic import anyway, `external` stops it from pulling `vite` (never
    // installed for a compiled build, and never needed — a compiled
    // executable's `__AI_1667_WEB_ASSETS__` define means that code path
    // never runs) into the executable.
    external: ["koffi", "vite"],
    // The program and its worker both load the server and its WASM payloads.
    // Shared chunks hold one copy of each instead of two.
    splitting: options.entrypoints.length > 1,
    // Bun 1.4.0 can fold pi-ai's "node:" + "fs" into "node:fsfs" in the
    // combined worker bundle when it minifies identifiers.
    minify: { syntax: true, identifiers: false, whitespace: true }
  });
}

export function buildPromptTokenizerSmoke<Result>(
  compiler: StandaloneCompiler<Result>,
  options: PromptTokenizerBuildOptions
): Promise<Result> {
  return compiler.promptTokenizerSmoke({
    entrypoints: [options.entrypoint],
    compile: {
      outfile: options.outputFile,
      autoloadBunfig: false,
      autoloadDotenv: false
    },
    define: {
      __AI_1667_TIKTOKEN_WASM_BASE64__: JSON.stringify(
        options.tiktokenWasmBase64
      )
    },
    minify: true
  });
}
