/** The wire types of the model that 1667 downloads and runs by itself
 * (`/api/local-model`). The host owns every decision; the browser only shows
 * the status and sends one of the commands. */

export interface LocalModelChoice {
  readonly id: string;
  readonly name: string;
  /** One line that helps the writer to choose. */
  readonly note: string;
  readonly downloadBytes: number;
  /** The file is complete on this computer. */
  readonly downloaded: boolean;
  /** The one that fits this computer best. */
  readonly suggested: boolean;
}

export interface LocalModelEndpoint {
  readonly baseUrl: string;
  readonly model: string;
  readonly contextTokens: number;
}

export type LocalModelPhase =
  /** No engine build exists for this system. */
  | { readonly kind: "unsupported" }
  | { readonly kind: "off" }
  /** The engine downloads, then reports the graphics hardware. */
  | { readonly kind: "checking"; readonly receivedBytes: number; readonly totalBytes: number }
  | { readonly kind: "choose" }
  | {
      readonly kind: "downloading";
      readonly modelId: string;
      readonly receivedBytes: number;
      readonly totalBytes: number;
      readonly bytesPerSecond: number;
    }
  | { readonly kind: "starting"; readonly modelId: string }
  | {
      readonly kind: "ready";
      readonly modelId: string;
      readonly endpoint: LocalModelEndpoint;
      /** The writer asked for this model in this run, and no page has put it in
       * the settings yet. False for a model that started with 1667. */
      readonly connect: boolean;
    }
  | { readonly kind: "failed"; readonly message: string };

export interface LocalModelStatus {
  readonly phase: LocalModelPhase;
  readonly choices: readonly LocalModelChoice[];
  /** The hardware that runs the model, in words. Null until it is known. */
  readonly device: string | null;
}

export type LocalModelCommand =
  | { readonly action: "check" }
  | { readonly action: "use"; readonly modelId: string }
  | { readonly action: "connected" }
  | { readonly action: "stop" };

export function parseLocalModelCommand(value: Readonly<Record<string, unknown>>): LocalModelCommand | null {
  const { action, modelId } = value;
  if (action === "check" || action === "connected" || action === "stop") return { action };
  if (action === "use" && typeof modelId === "string" && modelId.length <= 100) return { action, modelId };
  return null;
}
