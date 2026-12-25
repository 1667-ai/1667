import { createAsideActions, type AsideActions } from "../aside/actions.js";
import { createAsideUseActions, type AsideUseActions } from "../aside/use-actions.js";
import { createComposeActions, type ComposeActions } from "../compose/actions.js";
import { createContextActions, type ContextActions } from "../context/actions.js";
import { createEditorActions, type EditorActions } from "../editor/actions.js";
import { createFactActions, type FactActions } from "../facts/index.js";
import { createImportActions, type ImportActions } from "../imports/actions.js";
import type { FactCheckActions, FactCheckActionDependencies } from "../factcheck/actions.js";
import { catchAtBoundary, runAction } from "./toasts.js";
import { createTakeMergeActions } from "../generation/take-merge.js";
import { createDirectionActions } from "../generation/directions.js";
import { createGenerationActions, type GenerationActions } from "../generation/actions.js";
import type { FlushScheduler } from "../generation/stream-buffer.js";
import { createThoughtActions, type ThoughtActions } from "../inspect/thoughts.js";
import { createLibraryActions, type LibraryActions } from "../library/actions.js";
import { createChapterActions, type ChapterActions } from "../chapters/actions.js";
import { createNotesActions, type NotesActions } from "../notes/actions.js";
import { createPanelActions, type PanelActions } from "../panel/actions.js";
import type { SettingsActions } from "../settings/actions.js";
import { createTagActions, type TagsActions } from "../tags/actions.js";
import { createStoryActions, type StoryActions } from "../story/actions.js";
import { createPartCommands, type PartCommands } from "../story/part-commands.js";
import { storyRunLocked } from "./run-lock.js";
import type { AppState } from "./state.js";
import type { Store } from "./store.js";

export type LazySettingsActions = SettingsActions & { readonly load: () => Promise<void> };

/** The settings code downloads with the settings page, which calls `load()`
 * before it renders. Nothing outside that page calls a settings action, so no
 * call is ever queued: a call before `load()` finishes is a programming error. */
function createLazySettings(store: Store<AppState>): LazySettingsActions {
  let loaded: SettingsActions | null = null;
  let pending: Promise<void> | null = null;
  const load = (): Promise<void> => {
    pending ??= import("../settings/actions.js").then(
      (module) => { loaded = module.createSettingsActions(store); },
      (error: unknown) => { pending = null; throw error; }
    );
    return pending;
  };
  return new Proxy({} as LazySettingsActions, {
    get(_target, key) {
      if (key === "load") return load;
      if (typeof key !== "string") return undefined;
      if (loaded === null) throw new Error("The settings code is not loaded yet.");
      return (loaded as unknown as Record<string, unknown>)[key];
    }
  });
}

/** Only download the Fact check actions when the writer asks for a check
 * or selects a finding. Do not apply a delayed command to another story. */
function createLazyFactChecks(store: Store<AppState>, deps: FactCheckActionDependencies): FactCheckActions {
  let loaded: FactCheckActions | undefined;
  const invoke = (run: (actions: FactCheckActions) => void | Promise<void>) => {
    const { story } = store.get();
    return catchAtBoundary(() => runAction(store, "Fact check", async () => {
      if (!loaded) {
        const { createFactCheckActions } = await import("../factcheck/actions.js");
        loaded ??= createFactCheckActions(store, deps);
      }
      if (store.get().story === story) await run(loaded);
    }));
  };
  return {
    start: scope => invoke(actions => actions.start(scope)),
    show: () => invoke(actions => actions.show()),
    select: row => { void invoke(actions => actions.select(row)); },
    // Only a loaded check can open the confirmation or run.
    cancel: () => loaded?.cancel(),
    stop: () => loaded?.stop() ?? false,
    confirm: async () => loaded?.confirm()
  };
}

export interface ContentActions {
  readonly library: LibraryActions;
  readonly story: StoryActions;
  readonly generation: GenerationActions;
  readonly takeMerge: ReturnType<typeof createTakeMergeActions>;
  readonly directions: ReturnType<typeof createDirectionActions>;
  readonly part: PartCommands;
  readonly compose: ComposeActions;
  readonly context: ContextActions;
  readonly editor: EditorActions;
  readonly tags: TagsActions;
  readonly chapters: ChapterActions;
  readonly panel: PanelActions;
  readonly aside: AsideActions & AsideUseActions;
  readonly facts: FactActions;
  readonly factCheck: FactCheckActions;
  readonly imports: ImportActions;
  readonly notes: NotesActions;
  readonly thoughts: ThoughtActions;
  /** Loads with the settings page: `load()` first, then every method answers at once. */
  readonly settings: LazySettingsActions;
}

/**
 * Wires the feature action modules that act on stories (`library`, `story`,
 * `generation`) over one store. Split from `createAppActions` so an
 * integration test can build the real wiring without the theme module,
 * which reads browser-only globals when it loads.
 *
 * `library` and `story` share one hook (`story.titleChanged`) so a rename
 * updates whichever story is open without either module writing into the
 * other's state directly; `story` and `generation` share a similar pair —
 * `story.adoptPayload` for a landed generation, and `generationLocks` (a
 * pure read of `state.generation`, not an action reference) for `story`'s
 * own take-switch lock.
 */
export function createContentActions(
  store: Store<AppState>,
  deps: { readonly createScheduler?: () => FlushScheduler } = {}
): ContentActions {
  // `story` needs `library.refresh` (a landed take switch can change the
  // Library row it shows) and `library` needs `story.titleChanged` (a rename
  // updates the open story) — each reads the other only through a callback
  // invoked later, never at construction time, so declaring `story` first
  // and having its callback close over the not-yet-assigned `library` is
  // safe (the same trick `app/bootstrap.ts` uses for `onConnected`/`actions`).
  const story = createStoryActions(store, {
    storyChanged: () => { void library.refresh(); },
    isLocked: (storyId) => storyRunLocked(store.get(), storyId)
  });
  const library = createLibraryActions(store, { titleChanged: story.titleChanged });
  const panel = createPanelActions(store);
  const facts = createFactActions(store, { story, panel });
  const context = createContextActions(store);
  const generation = createGenerationActions(store, {
    refreshRuntime: context.refreshRuntime,
    adoptPayload: story.adoptPayload,
    onTakeComplete: facts.suggest,
    ...(deps.createScheduler === undefined ? {} : { createScheduler: deps.createScheduler })
  });
  const directions = createDirectionActions(store, generation, story.load, facts.suggest, context.refreshRuntime);
  const takeMerge = createTakeMergeActions(store, generation, story.load);
  const compose = createComposeActions(store, { story, generation });
  const editor = createEditorActions(store, { story });
  const tags = createTagActions(store, { story });
  const chapters = createChapterActions(store, { story });
  const factCheck = createLazyFactChecks(store, { story, panel });
  const aside = { ...createAsideActions(store, { story, panel }), ...createAsideUseActions(store, { story, compose, facts, panel }) };
  const imports = createImportActions(store, { story, library });
  const notes = createNotesActions(store, { story });
  const thoughts = createThoughtActions(store);
  const part = createPartCommands(store, { story, generation, compose, editor, tags, chapters, facts, panel });
  const settings = createLazySettings(store);
  return { library, story, generation, takeMerge, directions, part, compose, context, editor, tags, chapters, panel, aside, facts, factCheck, imports, notes, settings, thoughts };
}

