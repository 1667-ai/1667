import { readFile } from "node:fs/promises";

/**
 * Everything that 1667 may download to run a model by itself. Each file has a
 * fixed address, size, and checksum, so a change upstream cannot change what a
 * writer runs. One engine and a few models, on purpose: each further one is a
 * thing to support.
 */
export interface PinnedFile {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface EngineBuild extends PinnedFile {
  /** The folder name of the unpacked engine. */
  readonly id: string;
}

export interface CatalogModel extends PinnedFile {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly fileName: string;
  /** Memory that the model needs to run well: of the graphics card, or of the
   * whole computer on a Mac. */
  readonly comfortableBytes: number;
}

export interface LocalModelCatalog {
  readonly port: number;
  readonly contextTokens: number;
  readonly engine: EngineBuild | null;
  /** From the smallest to the largest. The smallest runs on any computer. */
  readonly models: readonly CatalogModel[];
}

/** A test points this variable at a JSON file with a catalog of its own. */
export const LOCAL_MODEL_CATALOG_VARIABLE = "AI_1667_LOCAL_MODEL_CATALOG";

const GIB = 1_024 ** 3;
const ENGINE_RELEASE = "b13701";
const ENGINE_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${ENGINE_RELEASE}`;

function engine(asset: string, bytes: number, sha256: string): EngineBuild {
  return { id: asset.replace(/\.(tar\.gz|zip)$/u, ""), url: `${ENGINE_URL}/${asset}`, bytes, sha256 };
}

/** The Vulkan builds run on the cards of every maker, and on the processor
 * when there is none. */
const ENGINES: Readonly<Record<string, EngineBuild>> = {
  "darwin-arm64": engine(
    `llama-${ENGINE_RELEASE}-bin-macos-arm64.tar.gz`, 17_924_460,
    "92f3eeef9795701a0fa4d145b75b9ba6f2b6fbfbb7ddf1e59f1c9df9904a1d6b"
  ),
  "win32-x64": engine(
    `llama-${ENGINE_RELEASE}-bin-win-vulkan-x64.zip`, 31_191_613,
    "3e7be1ea888ccf1ee40aef308553d4a0ef605f38918d464fc58e9453ebac957a"
  ),
  "linux-x64": engine(
    `llama-${ENGINE_RELEASE}-bin-ubuntu-vulkan-x64.tar.gz`, 29_523_931,
    "4e4d3ffc791520ef7baf548625fb43055c13d73ef0c0279a8c68f16cf1f6eaf6"
  ),
  "linux-arm64": engine(
    `llama-${ENGINE_RELEASE}-bin-ubuntu-vulkan-arm64.tar.gz`, 24_956_999,
    "9d35a2ce84fabb7f6814873a19612ecd98b20b89590a08640a750e39113fe5af"
  )
};

const MODELS: readonly CatalogModel[] = [
  {
    id: "gemma-4-e2b",
    name: "Gemma 4 E2B",
    note: "Small and quick. Runs on any computer.",
    fileName: "gemma-4-E2B_q4_0-it.gguf",
    url: "https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/"
      + "675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf",
    bytes: 3_349_516_256,
    sha256: "fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634",
    comfortableBytes: 0
  },
  {
    id: "gemma-4-12b",
    name: "Gemma 4 12B",
    note: "Better prose. Wants a graphics card with 12 GB, or a Mac with 16 GB.",
    fileName: "gemma-4-12b-it-qat-q4_0.gguf",
    url: "https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/resolve/"
      + "29d097773436b69ff9feafd636ab4cf873786537/gemma-4-12b-it-qat-q4_0.gguf",
    bytes: 6_975_879_296,
    sha256: "93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b",
    // The file, the context, and room for the other programs.
    comfortableBytes: 9 * GIB
  }
];

export async function loadLocalModelCatalog(): Promise<LocalModelCatalog> {
  const override = process.env[LOCAL_MODEL_CATALOG_VARIABLE];
  if (override !== undefined) return JSON.parse(await readFile(override, "utf8")) as LocalModelCatalog;
  return {
    // Fixed, because the saved settings of a project name the address.
    port: 16_670,
    contextTokens: 16_384,
    engine: ENGINES[`${process.platform}-${process.arch}`] ?? null,
    models: MODELS
  };
}
