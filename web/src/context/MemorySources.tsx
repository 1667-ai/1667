import type { MemorySource } from "../../../shared/story-memory.js";
import { useAppContext } from "../app/context.js";

export function MemorySources({ sources, onClose }: {
  readonly sources: readonly MemorySource[];
  readonly onClose: () => void;
}) {
  const { actions } = useAppContext();
  return (
    <div className="memory-sources" role="group" aria-label="Memory sources">
      {sources.map(({ partId, partNumber }) => (
        <button
          key={partId}
          type="button"
          className="btn btn-ghost btn-small"
          title={`Go to part ${partNumber}`}
          onClick={(event) => {
            event.stopPropagation();
            actions.story.focusPart(partId);
            onClose();
          }}
        >
          Part {partNumber}
        </button>
      ))}
    </div>
  );
}
