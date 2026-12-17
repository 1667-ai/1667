// Opens a built synthetic vault the way a 1667 command does and loads every
// story, printing part counts and load times.
//   node --import tsx test/fixtures/synthetic-vault/verify-synthetic-vault.ts \
//     --data <project> [--passphrase-file <file>]

import { openProjectBackend } from "../../../cli/src/vault-project-backend.js";
import { resolveExistingProject } from "../../../cli/src/project-command.js";

const argv = process.argv.slice(2);
const option = (name: string): string | null => {
  const index = argv.indexOf(name);
  return index < 0 ? null : argv[index + 1] ?? null;
};
const project = await resolveExistingProject({ data: option("--data"), global: false }, "export");
const opened = Date.now();
const backend = await openProjectBackend(project, option("--passphrase-file"));
console.log(`opened in ${Date.now() - opened} ms`);
try {
  const stories = await backend.api.listStories();
  console.log(`${stories.length} stories`);
  const rows: string[] = [];
  for (const summary of [...stories].sort((a, b) => b.partCount - a.partCount)) {
    const started = Date.now();
    const payload = await backend.api.loadStory(summary.id);
    rows.push(`${String(summary.partCount).padStart(6)} parts  ${String(payload.path.length).padStart(5)} on line  ${String(Date.now() - started).padStart(6)} ms  ${summary.title.slice(0, 50)}`);
  }
  console.log(rows.slice(0, 25).join("\n"));
  if (rows.length > 25) console.log(`… ${rows.length - 25} smaller stories`);
} finally {
  await backend.dispose();
}
