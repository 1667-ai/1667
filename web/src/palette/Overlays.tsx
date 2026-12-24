import { useLayoutEffect } from "react";
import { pushKeyLayer } from "../app/keymap.js";
import { useAppContext } from "../app/context.js";
import { useStore } from "../app/store.js";
import { lazyView } from "../ui/LazyView.js";
import { SearchDialog } from "../search/SearchDialog.js";
import { PaletteDialog } from "./PaletteDialog.js";
import "./features.js";

// The palette and search take typed text the moment a key opens them, so they
// are part of the first load. The keys help and the notice log only list, so
// they load on demand; the keys help names the map's keys, and so the map's layout code.
const ConceptDialog = lazyView(() => import("../search/ConceptDialog.js"), "ConceptDialog", { floating: true, asked: true });
const KeysDialog = lazyView(() => import("./KeysDialog.js"), "KeysDialog", { floating: true, asked: true });
const LogDialog = lazyView(() => import("./LogDialog.js"), "LogDialog", { floating: true, asked: true });

/**
 * The palette, keys help, notice log and search: dialogs over the page, not routes,
 * so Back and Forward never see them. While one is open it sits on the key
 * stack and claims Esc, so Esc closes it and never stops a running generation.
 */
export function Overlays({ openLibrary }: { readonly openLibrary: () => void }) {
  const { store, actions } = useAppContext();
  const overlay = useStore(store, (state) => state.overlay);

  // A layout effect runs before the effects of the views below, so the layer of a
  // view that still downloads goes on top, and Esc closes that view too.
  useLayoutEffect(() => {
    if (overlay === null) return;
    return pushKeyLayer({ resolve: () => null, handle: () => false, claimsEscape: true });
  }, [overlay]);

  if (overlay === "palette") return <PaletteDialog onClose={actions.overlay.close} openLibrary={openLibrary} />;
  if (overlay === "keys") return <KeysDialog onClose={actions.overlay.close} onDismiss={actions.overlay.close} />;
  if (overlay === "log") return <LogDialog onClose={actions.overlay.close} onDismiss={actions.overlay.close} />;
  if (overlay === "concepts") return <ConceptDialog onClose={actions.overlay.close} onDismiss={actions.overlay.close} />;
  if (overlay === "search") return <SearchDialog onClose={actions.overlay.close} />;
  return null;
}
