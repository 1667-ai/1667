/**
 * Package facts for the `web/` bundle.
 *
 * The browser imports React and the Open Loom reader. The list includes
 * their runtime dependencies. `cli/scripts/build-standalone.ts` asserts
 * this set equals the node_modules package names Vite's own Rollup output
 * reports (`cli/scripts/web-build.ts`'s `bundledPackageNames`) for the
 * running build: the web analogue of verifying with a Bun metafile, which
 * cannot see into a bundle that enters the compiled executable as a define
 * string.
 */
export const WEB_BUNDLED_PACKAGE_NAMES = Object.freeze([
  "@1667-ai/openloom",
  "ajv",
  "ajv-formats",
  "fast-deep-equal",
  "jsonc-parser",
  "react",
  "react-dom",
  "scheduler"
] as const);
