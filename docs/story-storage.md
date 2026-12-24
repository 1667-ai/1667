---
summary: Project discovery, storage tiers, locking, migration, and export
read_when:
  - selecting a project root
  - changing story storage or project locking
  - migrating or exporting story data
---

# Story storage

1667 searches the current directory and its parent directories for a `.1667/`
directory. The directory that contains `.1667/` is the project root.

Use separate project roots for separate story libraries.

```sh
mkdir book
cd book
1667 init
1667
```

`1667 init` creates `book/.1667/`. A start in `book/` opens this project. A
start in one of its subdirectories also opens this project.

An interactive start outside a project asks for permission to create a project.
A non-interactive start does not create a project. `--global` opens the
machine-wide project. `--data <project-root>` opens an explicit project root.
The option accepts a relative path.

## Storage tiers

1667 uses three storage tiers:

| Tier | Location | Contents |
| --- | --- | --- |
| Machine | Platform state root | Provider secrets, HTTP authentication records, and the `global/` project |
| Project | `.1667/` in the project root | Stories, settings, `lock`, and `run.json` |
| Working | Project root | User files, including Open Loom files and Markdown files |

1667 stores provider secrets only in the machine tier. The settings document
contains an opaque secret identifier. During generation, 1667 sends the
selected secret only to the configured provider.

HTTP server mode requires the machine tier outside the project.

The project `.gitignore` excludes machine-local provider secret files. It also
excludes `lock` and `run.json`.

## Vault encryption

Use `1667 encrypt` to seal the project files of a stopped vault:

```sh
1667 encrypt
```

1667 asks for the Vault Password two times. A non-interactive command must use
`--passphrase-file <path>`. The passphrase file must be outside `.1667/`.

Use `1667 decrypt` to unseal the project files:

```sh
1667 decrypt
```

A start in a sealed vault asks for the Vault Password. The prompt permits three
attempts. The `export`, `import`, `import-card`, `import-lorebook`, and `profile`
commands accept `--passphrase-file <path>`. The `serve` command does not open a
sealed vault.

Keep the Vault Password in a safe location. 1667 cannot recover a lost Vault
Password. An interrupted operation stays safe. Run the same `encrypt` or
`decrypt` command again to complete the operation.

Vault encryption protects new project file contents on disk. It does not remove
plaintext from old backups, snapshots, sync history, or freed disk blocks. It
does not protect process memory or operating system swap. Generation sends the
required story content to the selected provider. An export writes plaintext to
the working tier.

File names and directory names stay plaintext. They show story identifiers,
object counts, object sizes, and writing activity. Object file names also show
content hashes.

These control files stay plaintext:

- `lock`
- `data-id` and its scratch file
- `owner.json` and its publication files
- `run.json`
- `.gitignore`
- `vault.json`
- `.1667-vault-unseal-progress/` during an unseal operation
- `stories/<id>/.1667-cleanup-needed`

The unseal progress directory contains one record for each file that 1667
unsealed. 1667 removes the directory after it publishes the format-4 marker.

Provider secrets stay in the machine tier. Vault encryption does not change the
machine tier.

### Seal versions

Each sealed file holds a Seal Version. 1667 reads two Seal Versions:

- Version 1 protects the contents of the file.
- Version 2 protects the contents of the file and the Seal Binding.

The Seal Binding gives protection against an attacker who can write in a sealed
vault. That attacker cannot move the contents of one story object to the name of
a different story object. The authentication of the file fails, and 1667 refuses
the file.

Only a story object has a Seal Binding. A story object holds a content hash in
its name, and the Seal Binding is its object kind and its content hash. Thus
1667 can store one story object in more than one story as links to the same
file, and all of these names keep the same Seal Binding.

Each other sealed file has no Seal Binding. 1667 writes these files first with
a temporary name, then gives them their correct name. A Seal Binding would
protect only the temporary name, and the file would then fail. If a version-2
sealed file is at one of these locations, 1667 refuses the file.

This version of 1667 reads both Seal Versions. It writes Seal Version 2 for
each new story object, and Seal Version 1 for each other file.

1667 writes the seal for the name the file gets, not for its temporary name.
The object store writes a new story object with a temporary name in the shard
directory of the object, then links that file to the name of the object.

A vault can hold both Seal Versions together. A story object that an earlier
version of 1667 wrote keeps Seal Version 1, and 1667 reads it. A new story
object gets Seal Version 2.

1667 does not write Seal Version 2 again for a story object that already has
Seal Version 1. Therefore a vault from an earlier version keeps the protection
of Seal Version 1 for its existing story objects. The `1667 reseal` command
gives these objects Seal Version 2.

An older version of 1667 cannot read a version-2 sealed file. 1667 version
0.11.5 is the first version that reads Seal Version 2. Thus you must use
version 0.11.5 or later after a version-2 sealed file is in the vault.

### The reseal command

`1667 reseal` gives Seal Version 2 to each story object that holds Seal
Version 1. Run this command on a vault that an earlier version of 1667 sealed.

The command opens each version-1 story object, then seals it again with the
Seal Binding of its own name. The project stays sealed. The command writes no
plaintext to the disk, and it writes one ciphertext in the place of another.

The command keeps no record of its progress. A Seal Version shows the state of
each file, so the command finds the remaining work again. A stopped run leaves
a vault that holds both Seal Versions, 1667 reads both, and a second run
completes the remaining objects.

The command changes a file only if the path of the file takes a Seal Binding.
Each other file keeps Seal Version 1.

The command refuses the vault in these conditions:

- The vault is not in the sealed state. The `encrypt` or the `decrypt` command
  must complete its pass first.
- A payload in the vault is plaintext.
- A sealed file holds a Seal Version that this version of 1667 cannot read.
- A file holds Seal Version 2, but the path of the file takes no Seal Binding.
- Two names of one hard-linked file take different Seal Bindings.

The command makes no change to the vault if it refuses the vault.

## Story objects

1667 stores story prose in the project tier as text revisions and chunks. A
story can also hold these other kinds of stored object:

- The text of each Fact State.
- The alternative tokens the model weighed for one take, when that take
  requested them.
- The thought a model wrote before its prose, when the take keeps one.
- A Normalized Image that the writer attached to one take.

1667 names each stored object with the SHA-256 of its exact bytes. Each time
1667 saves the project, it removes a stored object that no take refers to.

1667 stores custom advisor descriptions with the story. If you clear the
descriptions, 1667 removes them from the story. An advisor request does
not change the story. Continue stores the selected direction with each take.

Each Fact has a list of Fact States. Each text state refers to one text
revision. An End State has no text revision. A Fact Name is optional metadata.
1667 reads an older Fact as one unscoped state. It keeps the older storage
format until a Fact Name or a state feature needs the new format.

1667 also keeps one Draft Lease for each attached image that no take refers to
yet. A Draft Lease protects its image from removal. The lease expires after 24
hours. 1667 then removes the lease first and the image afterwards.

A story can also hold a Generation Record: the durable record of one model
request that created or changed a take. 1667 loads a Generation Record only
when you open it. A Generation Record never contains a credential, a custom
header value, a base URL, or provider response text. See [Generation
Record](model-providers.md#generation-record).

The `mergeInstruction` field identifies an instruction that needs two source
takes. A copy of the take keeps this field. A change to the instruction
removes the field. Earlier versions of 1667 cannot read stories with this field.

A story can hold one legacy Aside document and multiple Aside sessions. Each
Aside session has a stable ID. Its content stays in a bounded,
content-addressed object. An anchored Aside session stores the IDs of its story
part and take. If that take is not in the story, 1667 shows the session in the
unanchored bucket. 1667 does not remove the session.

1667 keeps the legacy Aside document unchanged. It shows that document as one
unanchored session. A new session write does not replace or remove the legacy
document.

The story payload contains only Aside presence data. It contains anchors and
session counts. It does not contain session IDs, questions, answers, or Thoughts.
1667 loads session text only when you open the applicable Aside anchor. Side
Notes and Aside turns never enter Write prompts. See [Technical
terms](technical-terms.md).

A story can also hold Fact consistency runs. Each run is a bounded,
content-addressed object. The run records the checked story line, each checked
story part, each selected take, the verified findings, and the number of
rejected findings.

The story payload contains only Fact consistency presence data. It does not
contain finding text. 1667 loads a run when the writer opens its findings.
Fact consistency runs stay separate from Aside documents. Fact consistency
findings never enter Write prompts.

A new run replaces the story pointer to the previous run. A receipt that can
replay the previous run keeps that run live. Object cleanup can remove the run
after its receipt is no longer retained. A run does not contain raw provider
output or a model Thought.

### Saved concept tags

1667 saves [concept tags](model-providers.md#use-concept-tags) in `concepts.json` in the story directory.
A sealed vault seals this file.
The file contains labels, scores, passage positions, model information, and a text hash for each take.
It contains no copy of the prose.
After an edit, 1667 ignores tags if the text hash does not match.
When you delete the story, 1667 removes this file during cleanup.
The maximum size of the file is 8 MiB.
If the concept tags exceed this limit during import, 1667 still imports the story.
It gives a warning and keeps the tags only in the original Open Loom file.

## Project lock

One writer can own a project. An advisory lock on `.1667/lock` enforces this
limit. A second process refuses to open the project. The error identifies the
owner process. The operating system releases the lock after a process failure.

1667 refuses a file system that does not enforce the lock.

## Reserved file publication

1667 writes some control files one time and then does not change them. These
are reserved files. The data-directory ID and each mutation receipt record
are reserved files.

A publication writes a scratch file with the suffix `.1667-publish-v1.tmp`.
It makes the bytes durable. It then links the scratch file to the reserved
name. In this commit window, the two names point to one file. The
publication then removes the scratch name.

A committed reserved file has one name. A reader refuses a reserved file
that has two or more names.

One owner operates on one reserved name at one time. In one process, 1667
does the operations on the same reserved name in sequence. Across
processes, the project lock or the applicable machine-tier lock gives this
ownership. Crash recovery runs only with this ownership. A read does not
change the file system when no scratch name is present.

## Migrate legacy data

Use this command to migrate a stopped legacy data directory:

```sh
npm run migrate-data -- /path/to/legacy-data /path/to/project/.1667
```

Run this command from the repository root. The destination must not exist.
Migration preserves the source. Migration accepts a legacy directory that
contains only `settings.json`. Migration also accepts StoryTavern story
bundles. 1667 keeps their content hashes valid. It writes 1667 format
identifiers when it next changes a story.

## Export a story

`1667 export` writes `<Story Title>.openloom` in the project root.
The default Open Loom file contains all takes and the selected story line.
The `ai.1667` extension keeps directions, chapter breaks, tags, Fact States,
and story settings. Other editors can ignore this extension.

**Check the file before you share it.** The file can include private text,
unused takes, Facts, and images. An imported file can also contain prompts
and provider responses. A sealed vault does not seal exported files.
1667 omits local Generation Records, reasoning, and Side Notes.

To export a story and open a separate copy, use these commands.

```sh
1667 export
1667 import "The crossing.openloom"
```

Use the file name that the first command shows.
In the TUI, select `export open loom` or `import archive`.
In the web UI, you can also drop the file on the Library.

1667 reads the [Open Loom 2.0 draft and the independent 2.1 draft](https://github.com/1667-ai/openloom).
It writes version 2.0 when the file needs no 2.1 fields.
It uses version 2.1 for data such as token probabilities.
Both versions can contain saved concept tags.
1667 uses `extensions["ai.1667"].concepts` on each node.
1667 reads this field on import.
It keeps the concept tags separate from bookmarks and `meta.tags`.
The extension contains no concept endpoint.
Other applications can ignore the extension.

The `textHash` field contains the SHA-256 hash of the UTF-8 take text.
Passage positions count UTF-16 code units from the start of that text.
They exclude the paragraph break that 1667 adds between takes.
The first position is 0. The `end` position is outside the passage.

The maximum file size is 20 MB.
1667 also checks the size of shared passages on each story line.
If new tags exceed the limit, 1667 gives a warning and omits the new tags.
If the file still exceeds the limit, 1667 tries again without concept tags.
If only the tags changed, 1667 can export the original file.
It also does this for a later Open Loom version that it can only read.

Use `1667 export --format markdown` for the selected prose and chapter headings.
The Markdown file omits directions and alternative takes.

Use `--format` to write an Archive.

```sh
1667 export --format story
1667 export --format scenario
1667 export --format lorebook
```

A `.story` Archive contains the selected prose in order. It also contains the
Facts, the Memory, and the Author's Note. It does not contain directions,
unselected takes, summary parts, chapter boundaries, retry history,
Generation Records, or Side Notes. When Side Notes exist, the fidelity
report includes `Side Notes were not exported.`

An Archive can hold only one body for each Fact. The export uses the Fact State
that applies to the selected story line. It omits a Fact that is out of scope
or ended on that line. The fidelity report states when the export omits Fact
State history.

A `.scenario` Archive contains the selected prose in one prompt. It contains
the same Facts, Memory, and Author's Note as a `.story` Archive. It does not
create placeholder variables. It does not contain the Author Brief, because a
Scenario carries the story's own Author's Note.

A Fact tagged `memory` becomes the Archive Memory. Memory is always in context,
so that Fact loses its activation mode and its keys. The other Facts go to the
Lorebook. The fidelity report gives this.

A `.lorebook` Archive contains one entry for each Fact. A Fact tag becomes a
category. The entry keeps the Fact activation mode and Fact keys.

The command writes the path of each file to standard output. For an Archive,
it writes a fidelity report to standard error. The report gives the number of
items that the export changes or omits.

Use `--all` to export every story. The command writes the newest story first.
It uses numeric suffixes when two story titles make the same file name.

If the file exists, 1667 adds a numeric suffix such as `-2`. Use `--force` to
replace the selected output file. During an `--all` export, `--force` keeps
separate file names for title collisions.

`--story <id>` selects a story. Without this option, export uses the most
recently updated story.

For a Markdown file or an Archive, select the story line before export.

## Import an Open Loom file

The command makes one story for each Open Loom tree.
It checks the file before it creates the first story.
Each story has a separate save operation.
If a later save fails, the earlier stories stay in the Library.

1667 opens each shared continuation as a separate take on each route.
It uses the selected route from the file.
It joins the text blocks of a part in their original order.
1667 makes a Fact for each supported `ai.1667.contextEntries` item.
The Fact starts at `startNodeId`. Each node in `stopNodeIds` ends it on that branch.
1667 reads up to four embedded images per take.
It processes up to 64 different images per tree.
It does not open external links.
It keeps other blocks and application data in the Open Loom source.
Parts with `meta.excluded` keep their text and images only in the Open Loom source.
The model does not receive these passages.

1667 saves the Open Loom source as `openloom.json` in the story directory.
A sealed vault seals this file. The file can contain earlier text after an edit.
When you delete the story, 1667 removes this file during cleanup.
If you make no changes, the export keeps the original Open Loom tree.
After an edit, shared takes can have separate identifiers.
1667 omits generation data for text that you changed.

The HTTP endpoint `POST /api/import/openloom` accepts one tree per request.
Send the Open Loom file as UTF-8 JSON.
For Open Loom, send `GET /api/stories/<id>/export/openloom`.
Use `GET /api/stories/<id>/export` for Markdown.

## Import other story files

1667 imports `.story` and `.scenario` Archives with `1667 import`. It imports a
`.lorebook` Archive with `1667 import-lorebook`.

A `.story` export and a `.story` import carry the same items, so a story that
1667 exports and then imports keeps its Facts, its Memory, and its Author's
Note.

## Import a story

`1667 import <file.md>` reads a 1667-exported Markdown file or manuscript. It
creates a new story.

- `#` headings set the story title.
- `##` headings create chapter boundaries.
- Prose blocks separated by blank lines become story parts.

You can also import SillyTavern chat JSONL files with `1667 import <chat.jsonl>`.
A chat message can carry more than one swipe: more than one generated reply at
that point in the chat. 1667 reads the open swipe as the story part, and every
other swipe as an unselected take next to it.

You can also import NovelAI `.story` files with `1667 import <file.story>`.
1667 reads Editor V2 documents and Editor V1 legacy stories. Each ordered V2
text section becomes a story part. Each nonblank line of the joined V1 story
text becomes a story part. 1667 does not infer chapter boundaries.

An Editor V2 document can hold retry history: every earlier generation at a
point in the story, not only the one you kept. 1667 reads a plain retry as an
unselected take, next to the part it retried. It keeps the take you had open in
NovelAI as the selected story line. It drops a retry that edits or removes
prose already in the story line, and it states the count in the Fidelity
Report. Container generation settings are not imported.

## Import an Archive

`1667 import` accepts `.openloom`, `.md`, `.jsonl`, `.story`, and
`.scenario` files.

`1667 import-card` adds Facts to a story that exists. `1667 import-lorebook`
also adds Facts to a story that exists.

Select `import archive` in the command palette to import an Archive in the TUI.
A `.lorebook` file or a World Info `.json` file adds Facts to the open story. A
`.scenario` file or a `.story` file creates a new story.

Use this command to import a Container or a Scenario:

```sh
1667 import <file.story-or-scenario>
```

Use this command to import a Lorebook:

```sh
1667 import-lorebook --story <id-or-title> <file.lorebook>
```

The command also reads a SillyTavern World Info file, which uses the `.json`
name. 1667 reads the file to know which format it has. It does not use the file
name.

The Entry Mapping makes one Fact from each enabled Lorebook Entry.

| Lorebook Entry value | Fact value |
| --- | --- |
| `text` | Fact text |
| `displayName` | Fact tag |
| `category` | Fact tag when `displayName` is empty |
| `keys` | Fact keys |
| `forceActivation: true` | Always active |
| Other `forceActivation` values | Keyed activation |
| `enabled: false` | No Fact |

A World Info Entry uses different names for the same values.

| World Info Entry value | Fact value |
| --- | --- |
| `content` | Fact text |
| `comment` | Fact tag |
| `key` | Fact keys |
| `keysecondary` | Fact secondary keys |
| `selectiveLogic: 0` | AND secondary-key logic. Any secondary key can match. |
| `selectiveLogic: 2` | NOT secondary-key logic. No secondary key can match. |
| `selectiveLogic: 1` or `3` | Unsupported secondary-key logic. The secondary keys are omitted. |
| `world_info_logic: 0` or `2` | Legacy secondary-key logic. Used only when `selectiveLogic` is absent. |
| `scanDepth` from 1 to 20 | Fact scan depth |
| `scanDepth: null` or an absent `scanDepth` | The default Fact scan depth |
| `excludeRecursion: true` | Chain activation off |
| `constant: true` | Always active |
| Other `constant` values | Keyed activation |
| `disable: true` | No Fact |

Current World Info files use `selectiveLogic`. If both logic fields are
present, 1667 uses `selectiveLogic` and reports the conflict. A malformed
current value does not fall back to the legacy field.

A Fact can use literal keys or restricted regex keys. 1667 imports valid regex
keys. It also imports the supported secondary-key logic, scan depth, and chain
activation setting.

These World Info mechanisms do not import: insertion positions, firing
probability, delayed recursion, timed effects, AND-ALL or NOT-ALL logic,
literal-key matching rules, retrieval by meaning, character or trigger
filters, prompt roles, and `{{macro}}` expansion. The Fidelity Report gives
the number of Entries that lose each one.

A literal Fact key matches a whole key and ignores letter case. A World Info
Entry can ask for a different literal-key rule. Thus, a literal key can match
at a different moment after the import.

Entries in the same World Info group are exclusive: SillyTavern uses one of
them. Their Facts can be active together.

Memory becomes one always active Fact. The Fact tag is `memory`. Memory uses
the first Fact slot.

The Author's Note becomes the story's Author's Note. A `.story` import and a
`.scenario` import use the same context position.

A `.scenario` import keeps `${…}` text. It does not import the placeholder
metadata.

The command writes the new story summary to standard output. The summary gives
the story part count and the Fact count.

The command writes a Fidelity Report to standard error. The Fidelity Report
gives the item counts. It also gives the changes and omissions.

A transport can retry an import with the same mutation ID after a crash. 1667
keeps the bounded import plan in the mutation receipt before the import
commits. The retry returns the plan and the Fidelity Report of the import that
occurred. The retry does not add the Facts again.
