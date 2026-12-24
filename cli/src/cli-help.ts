/** Command-line help, one page per command.
 *
 * The front page must fit a small terminal. A writer who cannot see the usage
 * lines cannot find the command they wanted, so detail lives on the page of the
 * command it belongs to and the front page stays a map. */

export const HELP = `1667 — a full-screen terminal environment for writing fiction
Usage: 1667 [options] | 1667 <command> [options]

Commands:
  init             Make a project in this directory
  encrypt          Seal this project with a Vault Password
  decrypt          Unseal this project
  export           Write an Open Loom file, Markdown file or NovelAI archive
  import           Make a new story from a file
  import-card      Add Facts from a character card to a story that exists
  import-lorebook  Add Facts from a NovelAI lorebook to a story that exists
  profile          Import or export a Generation Profile
  serve            Run the HTTP server
  web              Open the story project in a web browser
  auth             Manage subscription sign-in and access records
  upgrade, update  Update this program
Options:
  --story <id>       Open this story instead of the most recently updated
  --data <path>      Open this project root instead of discovering one
  --global           Open the machine-wide project instead of a folder
  --url [base-url]   Connect to a loopback 1667 HTTP server; bare reads run.json
  --auth-file <path> Use the canonical private auth record for --url
  --version [--json] Print embedded build identity
Run '1667 <command> --help' for one command, or read docs/development.md.`;

export const EXPORT_HELP = `1667 export — write a story to a file

Usage: 1667 export [--story <id>|--all] [--format openloom|markdown|story|scenario|lorebook]
                   [--force] [--passphrase-file <path>] [--data <path>|--global]

The default Open Loom file (.openloom) contains all takes and directions.
It can include private data from an imported file. Check it before you share it.
Use --format markdown for the selected line with chapter headings.
Use --format story, scenario or lorebook for a NovelAI archive.
The command reports omissions on standard error.

The command writes the path of each file to standard output. It never replaces
an existing file (story.openloom, story-2.openloom, …) unless you use --force.

Options:
  --story <id>       Export this story; defaults to the most recently updated
  --all              Export every story, newest first, with numeric suffixes
                     for equal file names
  --format <format>  Select the file format. The default is openloom.
  --force            Replace the selected output file
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>      Open this project root instead of discovering one
  --global           Open the machine-wide project instead of a folder`;

export const IMPORT_HELP = `1667 import — make a new story from a file

Usage: 1667 import [--passphrase-file <path>] [--data <path>|--global] <file...>

Makes a new story for each tree in an Open Loom file (.openloom).
Makes one new story from each Markdown, SillyTavern (.jsonl), NovelAI .story,
or NovelAI .scenario file.

In Markdown, '##' headings become chapter boundaries. Prose blocks become story
parts.

In a chat file, each character message becomes a story part; the user messages
before it become that part's direction, and unanswered ones at the end are
dropped.

A .story container also carries its embedded lorebook, its Memory, and its
Author's Note. Memory becomes one always-active Fact. The command reports what
it changed or omitted on standard error.

Import never writes back to the file it read. One unreadable file does not stop
the others: the command reports each failure and exits non-zero at the end.

To add Facts to a story that already exists, use 1667 import-card or
1667 import-lorebook.

Options:
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>      Open this project root instead of discovering one
  --global           Open the machine-wide project instead of a folder`;

export const IMPORT_CARD_HELP = `1667 import-card — add character card Facts to a story

Usage: 1667 import-card --story <id-or-title> [--passphrase-file <path>]
                       [--data <path>|--global] <file...>

Adds Facts from one or more V1, V2, or V3 JSON or PNG character cards to a
story that already exists. It does not make a new story, so --story is
required. A PNG with a V3 'ccv3' chunk reads that chunk over a V1 or V2
'chara' fallback.

A V2 or V3 card's embedded character_book becomes Facts too, one for each
entry, through the same mapping as 1667 import-lorebook. The command reports
what it imported or omitted on standard error.

The command palette command 'import character card' does the same for the open
story.

One unreadable file does not stop the others: the command reports each failure
and exits non-zero at the end.

Options:
  --story <id-or-title>  The story that receives the Facts; required
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>          Open this project root instead of discovering one
  --global               Open the machine-wide project instead of a folder`;

export const IMPORT_LOREBOOK_HELP = `1667 import-lorebook — add lorebook Facts to a story

Usage: 1667 import-lorebook --story <id-or-title> [--passphrase-file <path>]
                           [--data <path>|--global] <file...>

Adds one Fact for each entry of a lorebook to a story that already exists. It
does not make a new story, so --story is required.

It reads a NovelAI .lorebook archive, as JSON or inside a PNG, and a SillyTavern
World Info .json file. 1667 reads the file to know which format it has. It does
not use the file name.

An entry's text becomes the Fact text and its category or display name becomes
the tag. Entry keys become Fact keys with keyed activation; an always-on entry
arrives as an always-active Fact. A disabled entry is skipped.

The command reports what it imported, changed, or dropped on standard error.

The command palette command 'import archive' does the same for the open story,
and also reads .scenario and .story files.

Options:
  --story <id-or-title>  The story that receives the Facts; required
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>          Open this project root instead of discovering one
  --global               Open the machine-wide project instead of a folder`;

export const PROFILE_HELP = `1667 profile — import or export a Generation Profile

Usage: 1667 profile import [--profile <name>] [--passphrase-file <path>]
                            [--data <path>|--global] <file...>
       1667 profile export [--profile <name>] [--force] [--passphrase-file <path>]
                            [--data <path>|--global]

Import reads a NovelAI Sampler Preset or a Profile Export. It creates a new
Generation Profile and does not change the selected profile. 1667 reports
parameters that the selected route cannot use on standard error.

Export writes a shareable Profile Export JSON file in the project root. It
does not include a connection, credentials, headers, or private endpoint data.

Options:
  --profile <name>  Select a profile ID or unique profile name
  --force           Replace the export file
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>     Open this project root instead of discovering one
  --global          Open the machine-wide project instead of a folder`;

export const WEB_HELP = `1667 web — write in a web browser

Usage: 1667 web [--data <path>|--global|--demo] [--port <n>] [--no-open]

By default, 1667 web opens the story project and takes the project lock.
Other commands cannot open the project until you stop this command.

1667 web serves the web UI on this computer only. By default, the command
opens the URL in your browser. The URL for a project contains a private
token. Do not share the URL.

With --demo, the browser shows a sample story. The command opens no project.
The demo URL has no token. If you reload the page, you lose your changes.

The web UI has the Library and the story page. A story page has the
manuscript and the composer. Use the composer to continue, direct, retake,
write, and edit story parts. The web UI also has the map, tags, chapters,
Facts, Aside, search, the command palette, settings, and the context meter.
It has inspector pages for the next request, generation records, and token
probabilities. You can import files and export an Open Loom file or a Markdown file.

Press ? in the browser to see the keys. Some keys differ from the TUI. The
browser keeps Ctrl+P, and also Ctrl+R and Ctrl+G when the system is not a Mac.

Press Ctrl+C to stop the command. This closes the page and frees the
project. Read docs/web.md for more.

Options:
  --data <path>  Open this project root instead of discovering one
  --global       Open the machine-wide project instead of a folder
  --demo         Use the sample story without a project
  --port <n>     Loopback port (default: a free port)
  --no-open      Do not open the URL in a browser`;

export const INIT_HELP = `1667 init — make a project in this directory

Usage: 1667 init [--adopt [--from <legacy-data-dir>]]

Makes .1667/ in the current directory. Stories live there, beside your writing,
and 1667 finds them by walking up from the current directory the way git finds
.git.

Use separate project roots for separate story libraries.

Options:
  --adopt            Adopt an existing legacy data directory
  --from <path>      The legacy data directory to adopt; requires --adopt`;

export const ENCRYPT_HELP = `1667 encrypt — seal this project

Usage: 1667 encrypt [--passphrase-file <path>] [--data <path>|--global]

Seals every project file except control files. The command changes the project
to format 5. A stopped seal resumes when you run this command again.

With a terminal, enter the Vault Password two times. Without a terminal, use
--passphrase-file. The file must be outside the data directory. An empty Vault
Password is refused.

If you lose the Vault Password, 1667 cannot recover the vault.

A story object that an earlier version of 1667 sealed keeps the older Seal
Version, and this command keeps it. Run '1667 reseal --help' to see how to
give these objects the protection of the current Seal Version.

Options:
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>             Open this project root instead of discovering one
  --global                  Open the machine-wide project instead of a folder`;

export const DECRYPT_HELP = `1667 decrypt — unseal this project

Usage: 1667 decrypt [--passphrase-file <path>] [--data <path>|--global]

Unseals every project file and changes the project to format 4. A stopped
unseal resumes when you run this command again.

With a terminal, enter the Vault Password. Without a terminal, use
--passphrase-file. The file must be outside the data directory. An empty Vault
Password is refused.

Options:
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>             Open this project root instead of discovering one
  --global                  Open the machine-wide project instead of a folder`;

export const RESEAL_HELP = `1667 reseal — bind each older story object

Usage: 1667 reseal [--passphrase-file <path>] [--data <path>|--global]

Gives Seal Version 2 to each story object that holds Seal Version 1. Seal
Version 2 ties the file to its own name, so an attacker who can write in the
vault cannot move one object to the name of a different object.

Run this command on a vault that an earlier version of 1667 sealed. That vault
keeps Seal Version 1 on each object it already holds, because 1667 seals a new
object only. The project stays sealed, and the command writes no plaintext.

A stopped run leaves a vault that holds both Seal Versions, and 1667 reads
both. Run this command again to finish the rest.

Each other file keeps Seal Version 1. Those files get their correct name by a
rename, and Seal Version 2 would protect the temporary name only.

Options:
  --passphrase-file <path>  Read the Vault Password from this file
  --data <path>             Open this project root instead of discovering one
  --global                  Open the machine-wide project instead of a folder`;

export const AUTH_HELP = `1667 auth — manage subscription sign-in

Usage: 1667 auth login chatgpt
       1667 auth login claude
       1667 auth status
       1667 auth logout chatgpt
       1667 auth logout claude
       1667 auth show --scope <story|admin> (--url <base-url> | --auth-file <path>)

The login commands use a subscription plan. They are experimental community
integrations. The provider receives story text and generated text. The flow
can stop when the provider changes its private contract. Use an API key
connection when you need the developer API instead.

Status reads local credential metadata. It does not refresh a credential or
contact a provider. A stale OAuth credential with a refresh credential shows
\`signed in (refreshes on next use)\`.
Logout removes the selected local credential. It does not promise remote token
revocation.

The show command prints the access record a client needs to reach a running
1667 HTTP server. The story scope reads and writes stories. The admin scope
also controls the server.

Give exactly one of --url and --auth-file. The command refuses to print a
capability to output that is not a terminal.

Options:
  --scope <scope>    story or admin; required
  --url <base-url>   Read the record for the server at this base URL
  --auth-file <path> Read the canonical private auth record from this path`;

const COMMAND_HELP: ReadonlyMap<string, string> = new Map([
  ["init", INIT_HELP],
  ["encrypt", ENCRYPT_HELP],
  ["decrypt", DECRYPT_HELP],
  ["reseal", RESEAL_HELP],
  ["auth", AUTH_HELP],
  ["export", EXPORT_HELP],
  ["import", IMPORT_HELP],
  ["import-card", IMPORT_CARD_HELP],
  ["import-lorebook", IMPORT_LOREBOOK_HELP],
  ["profile", PROFILE_HELP],
  ["web", WEB_HELP]
]);

/** The help page for a command, or null when the command has none. */
export function commandHelp(command: string): string | null {
  return COMMAND_HELP.get(command) ?? null;
}

/** True when the first argument after a command asks for help.
 *
 * A command's own parser refuses an option it does not know, so the request has
 * to be answered before parsing. Otherwise `1667 import --help` reports an
 * unknown option, which is the least useful answer to that question.
 *
 * Only the first position counts. Later on, the flag may belong to the option
 * before it: `--data` and `--from` take the next argument whatever it looks
 * like, so `1667 import --data -h` names a directory and is not a question. */
export function wantsHelp(argv: readonly string[]): boolean {
  return argv[0] === "--help" || argv[0] === "-h";
}
