import type { ReactNode } from "react";
import type { LocalModelCommand, LocalModelStatus } from "../../../shared/local-model.js";
import { Row } from "../settings/SettingsFields.js";
import { phaseText, useLocalModel } from "./local-model.js";

/** The first row of the Connection settings: a model for a writer who has no
 * account and no model server. */
export function LocalModelRow() {
  const { status, send } = useLocalModel();
  if (status === null || status.phase.kind === "unsupported") return null;
  return (
    <Row label="On this computer" labelId="settings-local-model" hint={hint(status)}>
      <Controls status={status} send={send} />
    </Row>
  );
}

function hint({ phase, device }: LocalModelStatus): string | null {
  switch (phase.kind) {
    case "off":
      return "No account and no key. 1667 downloads a model and runs it here, so your stories stay on this computer.";
    case "choose":
      return `This computer: ${device ?? "unknown"}.`;
    case "downloading":
      return `${progressText(phase)} You can leave this page, but keep 1667 open.`;
    case "ready":
      return `Runs on: ${device ?? "unknown"}. It starts and stops with 1667.`;
    default:
      return null;
  }
}

function Controls(
  { status, send }: { readonly status: LocalModelStatus; readonly send: (command: LocalModelCommand) => void }
): ReactNode {
  const { phase, choices } = status;
  switch (phase.kind) {
    case "off":
    case "failed":
      return (
        <>
          {phase.kind === "failed" && <p className="settings-hint settings-hint-danger" role="alert">{phase.message}</p>}
          <div className="settings-input-line">
            <button type="button" className="btn btn-primary" onClick={() => send({ action: "check" })}>
              {phase.kind === "failed" ? "Try again" : "Use a free model on this computer"}
            </button>
          </div>
        </>
      );
    case "choose":
      return choices.map((choice) => (
        <div key={choice.id} className="settings-input-line">
          <button
            type="button"
            className={`btn${choice.suggested ? " btn-primary" : ""}`}
            onClick={() => send({ action: "use", modelId: choice.id })}
          >
            {choice.downloaded ? `Start ${choice.name}` : `Download ${choice.name} (${gigabytes(choice.downloadBytes)} GB)`}
          </button>
          <span className="settings-hint">{choice.suggested ? `Suggested. ${choice.note}` : choice.note}</span>
        </div>
      ));
    case "ready":
      return (
        <div className="settings-input-line">
          <span className="settings-static">{choices.find((choice) => choice.id === phase.modelId)?.name} is ready</span>
          <button type="button" className="btn btn-small" onClick={() => send({ action: "check" })}>Change model</button>
          <button type="button" className="btn btn-small" onClick={() => send({ action: "stop" })}>Turn off</button>
        </div>
      );
    case "unsupported":
      return null;
    default:
      return (
        <div className="settings-input-line">
          <span className="settings-static" role="status">{phaseText(status)}</span>
          {phase.kind === "downloading" && (
            <progress aria-label="Download" max={phase.totalBytes} value={phase.receivedBytes} />
          )}
          <button type="button" className="btn btn-small" onClick={() => send({ action: "stop" })}>Cancel</button>
        </div>
      );
  }
}

function progressText(phase: Extract<LocalModelStatus["phase"], { kind: "downloading" }>): string {
  const amount = `${gigabytes(phase.receivedBytes)} of ${gigabytes(phase.totalBytes)} GB.`;
  if (phase.bytesPerSecond <= 0) return amount;
  const minutes = Math.ceil((phase.totalBytes - phase.receivedBytes) / phase.bytesPerSecond / 60);
  return `${amount} About ${minutes} ${minutes === 1 ? "minute" : "minutes"} left.`;
}

function gigabytes(bytes: number): string {
  return (bytes / 1e9).toFixed(1);
}
