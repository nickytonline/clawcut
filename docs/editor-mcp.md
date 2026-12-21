# Editor MCP on macOS

Open a saved project in Clawcut. The desktop starts a local broker automatically. The cut in the window includes unsaved changes and undo history. The editor works without a model.

## Connect a local client

Configure a stdio server in your client. Replace both paths with absolute paths on your Mac. Run `which node` in a shell with Node 26 active to find the executable.

```json
{
  "mcpServers": {
    "clawcut": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/clawcut/desktop/mcp-stdio.mjs"]
    }
  }
}
```

Each adapter connects to `~/.clawcut-mcp/editor.sock`. The directory has mode 0700 and the socket has mode 0600. Quit the first editor before starting another. Reconnect your client after restarting Electron.

**Any process running as your macOS account can read the cut.** This includes asset filenames, title text, notes and transcript markers. Clawcut omits media bytes, asset paths and credentials. Check what your client forwards to external models, including any personal information in text fields. Local tools cannot list projects, choose filesystem paths, change their own review mode or open an arbitrary folder.

## Choose how to review requests

Use the MCP button in the toolbar. Edit requests also offer approval just once or a wider grant.

| Choice | Effect |
| --- | --- |
| Review | Inspect each change or command before it runs. This is the default. |
| This session | All local clients on this account can edit, save, allow network domains and run commands directly until the project switches, the window reloads or the app quits. |
| Always allow | The same direct access applies across projects and restarts on this Mac. Clawcut stores the choice in device settings. |

Choose **Review** to revoke direct access. The native folder picker, unsaved changes prompt and OpenClaw chat approvals still apply in either direct mode.

## Work with the live timeline

Call `get_editor_state` with `{}` on the same connection before every write or command. Send the returned `revision` alongside the arguments below. Edits, undo, redo and project resets change the revision. If a request is stale or the editor is busy, wait for the person to finish, read again and reconsider the requested change.

| Local tool | Behavior |
| --- | --- |
| `get_editor_state` | Read the revision, `direct`, `unsaved`, fps, duration, orientation, playhead, selection, assets, clips, notes and markers. Times use integer frames. |
| `propose_edits` | Provide an ordered `edits` array of one to ten operations. The editor applies the validated batch as one undoable change. |
| `clear_annotations` | Remove all notes, story beats and transcript markers together. Undo restores them. Clips and assets stay in place. |
| `import_media` | Send `name` with the original extension and canonical base64 `data` for one audio or video asset. The client reads the file. Clawcut makes a project copy without a picker. |
| `import_image` | Supply `name` and canonical base64 `data` for one still PNG, JPEG or WebP. Adds an asset to Media. Use a separate placement edit for the timeline. |
| `request_action` | Send an `action` such as `play`, `pause`, `undo`, `redo`, `save`, `import`, `export` or `projectSettings`. Only `seek` takes a `frame` and only `select` takes a `clipId`. Import and Export use native pickers. |
| `allow_domain` | Allow read-only HTTPS for one `host` in this project. Set `includeSubdomains` to `true` only to include all levels below it. The default is exact host only. |
| `create_project` | Request File → New Project. The person picks or creates an empty folder in Clawcut. Its name becomes the project name. Only the revision is accepted. |

For a three-second opening card at 30 fps, pass these arguments to `propose_edits` with the live revision.

```json
{
  "revision": "<revision from get_editor_state>",
  "edits": [{ "op": "card", "text": "Demo", "frames": 90, "position": "start" }]
}
```

The other operations are `retitle`, `place`, `move`, `split`, `trim`, `remove`, `mute`, `layout`, `fade`, `portrait`, `beat`, `note` and `comment`. See the tool schemas and [model](../src/model.ts). Video placement snaps to a clip boundary. Recompute positions after inserts.

- `pending_review` means the editor is waiting for a person. Dismissal leaves the project unchanged.
- `applied` means the in-memory edit succeeded. A direct import returns `assetId` and `name`. After manual approval, read the asset list again.
- `dispatched` means a command was sent to the UI. Wait for the operation to finish and inspect the result before continuing.

**Save** writes the current cut to the open folder’s `project.json`. Check that the same revision now has `unsaved: false`. An external change on disk can prevent a save. **New Project** asks the person to Save, Discard or Cancel when the current cut has changes. Save must succeed before the folder picker opens. Discard takes effect only when the new project opens. Cancelling the picker keeps the current project. Wait for the new revision and empty timeline before sending edits. The new project has its own undo history.

### Repair the opening of a video clip

Use `propose_edits` with the current revision and the video clip ID from `get_editor_state`.

```json
{
  "revision": "<current revision>",
  "edits": [{ "op": "holdOpening", "id": "<video clip ID>", "frames": 3 }]
}
```

Frames are zero-based relative to the clip’s in-point. This example shows frame 3 in place of frames 0–2 and continues in sync. The entire picture holds for 100 ms at 30 fps. The source file, audio, duration and following cuts stay unchanged. Use a whole number from 1 through 30 within the clip, or 0 to clear. Active holds appear as `openingHold` on clips.

Send this as a single edit in **Review** to show a local Before and After comparison. Direct access applies it immediately. The in-app Agent offers a separate review even when the local MCP has direct access. Comparison images stay inside Clawcut.

### Import without the file picker

Pass a filename and up to 8 MiB of decoded bytes. The tool accepts a basename without path separators, colons or control characters. For example, a local Node SDK client with access to a file can send it directly.

```js
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const data = await readFile(file, "base64");
const state = await client.callTool({ name: "get_editor_state", arguments: {} });
if (state.isError) throw Error(state.content[0].text);
const { revision } = JSON.parse(state.content[0].text);
const result = await client.callTool({
  name: "import_media",
  arguments: { revision, name: basename(file), data },
});
```

- `import_media` accepts a name up to 255 characters. Supported containers include MP4, M4V, MOV, M4A, WebM, MKV, WAV, MP3, AAC, FLAC, OGG and AVI. The local worker checks the container family, limits duration to five minutes and video to 16 megapixels, and prepares thumbnails and waveforms using temporary project storage.
- `import_image` accepts a name up to 250 characters and a still up to 16 megapixels. Clawcut preserves a matching extension, including case and `.jpeg`. It supplies or corrects the extension when needed using the decoded format.

Only one upload can await review. Temporary decoding files are removed before review. Approval or direct access adds a copy to Media. Dismissal, expiry after two minutes or a project switch releases the staged bytes. Each copy gets its own ID and file on disk. Two assets can share the same name, so use the ID to place a clip. Undo removes the library entry and keeps files available for redo.

### Network permissions

**Network access** persists separately from timeline edits. For example, send `{"revision":"<current revision>","host":"example.org","includeSubdomains":true}` to `allow_domain`. An exact rule can be expanded. Repeating a covered grant returns `already_allowed` and never narrows it. An applied change restarts the sandbox. Wait for **Ready** before making a request. Remove or narrow rules in **Project Settings → Network**. If a shared policy lacks local approval or the file changed outside the editor, review it there before adding a domain. The local tool accepts no URLs, wildcards, ports or paths.

## OpenClaw and verification

OpenClaw discovers its separate turn-scoped tools inside OpenShell. Its context includes only approved timeline fields and the referenced asset. Its `media__import_image` takes no arguments and uses the single HTTPS link in the current question under the project's network policy. The host socket and project stay outside the sandbox. See [agent lifecycle](agent-lifecycle.md).

Run `npm test` for a real SDK client and adapter with the React editor, simulated Electron IPC, temporary folders and local media tools. With OpenShell, the agent image and Ollama serving `qwen3:14b`, run `npm run test:editor-mcp` to include a live OpenClaw title proposal, review, undo and discussion. To check native dialogs, use a disposable project in Electron. Verify a cancelled new project preserves an unsaved edit and a completed switch clears session access.
