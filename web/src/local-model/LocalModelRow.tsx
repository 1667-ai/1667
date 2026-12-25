import { useState, type ReactNode } from "react";
import type { LocalModelChoice, LocalModelCommand, LocalModelStatus } from "../../../shared/local-model.js";
import type { GenerationSettings } from "../../../shared/types.js";
import { Row } from "../settings/SettingsFields.js";
import { Modal } from "../ui/Modal.js";
import { isDownloaded, phaseText, useLocalModel } from "./local-model.js";

/** The first row of the Connection settings: a model for a writer who has no
 * account and no model server. */
export function LocalModelRow({ prose }: { readonly prose: GenerationSettings }) {
  const { status, send } = useLocalModel();
  if (status === null || status.phase.kind === "unsupported") return null;
  return (
    <Row label="On this computer" labelId="settings-local-model" hint={hint(status)}>
      <Controls status={status} send={send} prose={prose} />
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

interface ControlsProps {
  readonly status: LocalModelStatus;
  readonly send: (command: LocalModelCommand) => void;
}

/** `prose` is what the saved settings of this project write with. */
type ProjectProps = ControlsProps & { readonly prose: GenerationSettings };

function Controls({ status, send, prose }: ProjectProps): ReactNode {
  const { phase } = status;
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
      return <Choices status={status} send={send} />;
    case "ready":
      return <Ready status={status} send={send} prose={prose} />;
    case "unsupported":
      return null;
    default:
      return (
        <div className="settings-input-line">
          <span className="settings-static" role="status">{phaseText(status)}</span>
          {phase.kind === "downloading" && (
            <progress aria-label="Download" max={phase.totalBytes} value={phase.receivedBytes} />
          )}
          <button type="button" className="btn btn-small" onClick={() => send({ action: "cancel" })}>Cancel</button>
        </div>
      );
  }
}

function Ready({ status, send, prose }: ProjectProps) {
  const [changing, setChanging] = useState(false);
  const model = status.choices.find((choice) => choice.id === status.running);
  if (model === undefined) return null;
  const connected = prose.baseUrl === status.baseUrl && prose.model === model.id;
  return (
    <>
      <div className="settings-input-line">
        <span className="settings-static">{model.name} is ready</span>
        <button type="button" className="btn btn-small" aria-expanded={changing} onClick={() => setChanging(!changing)}>
          Change model
        </button>
        <button type="button" className="btn btn-small" onClick={() => send({ action: "stop" })}>Turn off</button>
      </div>
      {!connected && (
        <div className="settings-input-line">
          <button type="button" className="btn btn-primary" onClick={() => send({ action: "use", modelId: model.id })}>
            Use in this project
          </button>
        </div>
      )}
      {changing && <Choices status={status} send={send} />}
    </>
  );
}

/** Every model but the one that runs. */
function Choices({ status, send }: ControlsProps) {
  const [deleting, setDeleting] = useState<LocalModelChoice | null>(null);
  return (
    <>
      {status.choices.filter((choice) => choice.id !== status.running).map((choice) => (
        <div key={choice.id} className="settings-input-line">
          <button
            type="button"
            className={`btn${choice.suggested ? " btn-primary" : ""}`}
            onClick={() => send({ action: "use", modelId: choice.id })}
          >
            {isDownloaded(choice)
              ? `Start ${choice.name}`
              : `Download ${choice.name} (${gigabytes(choice.downloadBytes - choice.storedBytes)} GB)`}
          </button>
          {choice.storedBytes > 0 && (
            <button
              type="button"
              className="btn btn-small"
              aria-label={`Delete ${choice.name}`}
              title="Delete the download from this computer"
              onClick={() => setDeleting(choice)}
            >
              Delete
            </button>
          )}
          <span className="settings-hint">{choice.suggested ? `Suggested. ${choice.note}` : choice.note}</span>
        </div>
      ))}
      {deleting !== null && (
        <Modal onCancel={() => setDeleting(null)} ariaLabel="Delete model">
          <h2>Delete model</h2>
          <p className="modal-status">
            Delete {deleting.name} from this computer? This frees {gigabytes(deleting.storedBytes)} GB. You can
            download it again.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" title="Cancel (Esc)" autoFocus onClick={() => setDeleting(null)}>Cancel</button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => { setDeleting(null); send({ action: "delete", modelId: deleting.id }); }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </>
  );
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
