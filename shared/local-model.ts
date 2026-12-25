/** The wire types of the model that 1667 downloads and runs by itself
 * (`/api/local-model`). The host owns every decision; the browser only shows
 * the status and sends one of the commands. */

export interface LocalModelChoice {
  readonly id: string;
  readonly name: string;
  /** One line that helps the writer to choose. */
  readonly note: string;
  readonly downloadBytes: number;
  /** How much of the file is on this computer. A canceled download keeps its
   * part and continues from there. */
  readonly storedBytes: number;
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
  /** The model that answers now, also while another one downloads. */
  readonly running: string | null;
  /** The address of the model, the same for each of them. */
  readonly baseUrl: string;
  /** The hardware that runs the model, in words. Null until it is known. */
  readonly device: string | null;
}

export type LocalModelCommand =
  | { readonly action: "check" }
  | { readonly action: "use"; readonly modelId: string }
  | { readonly action: "connected" }
  /** Ends the work that runs now. A model that answers stays on. */
  | { readonly action: "cancel" }
  | { readonly action: "stop" }
  | { readonly action: "delete"; readonly modelId: string };

export function parseLocalModelCommand(value: Readonly<Record<string, unknown>>): LocalModelCommand | null {
  const { action, modelId } = value;
  if (action === "check" || action === "connected" || action === "cancel" || action === "stop") return { action };
  if ((action === "use" || action === "delete") && typeof modelId === "string") return { action, modelId };
  return null;
}
