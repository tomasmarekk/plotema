# Reactive dialogue in Godot

Use the same Rust session for the entire playthrough. The bridge targets Godot 4.8 desktop. It runs the local Plotema runtime on a worker thread and delivers signals on the scene tree thread. No editor or server is required during play.

Copy `plotema_responses.gd` into the project. Export a response bank from Plotema and supply absolute filesystem paths for the bank and the runtime built for the player's platform. Both must be accessible outside the PCK. Use a trusted executable distributed with your game. On Linux and macOS it needs execute permission. Check the packaging and signing requirements of each target.

```gdscript
extends Node

var dialogue := preload("res://plotema_responses.gd").new()

func _ready() -> void:
    add_child(dialogue)
    dialogue.connected_to_bank.connect(on_connected)
    dialogue.response_received.connect(on_response)
    dialogue.session_ended.connect(on_end)
    var folder := OS.get_executable_path().get_base_dir()
    var binary := "plotema-runtime.exe" if OS.get_name() == "Windows" else "plotema-runtime"
    var result := dialogue.start(folder.path_join(binary), folder.path_join("station.json"), 42)
    if result != OK:
        push_error(error_string(result))

func on_connected(_info: Dictionary) -> void:
    # Replace the key and variable ID with ones from your bank.
    if not dialogue.fire("Train.Arrival", 1200, {"minutes": 15}):
        push_warning("Event not queued")

func on_response(reply: Dictionary) -> void:
    if reply.type == "error":
        push_warning(reply.code)
        return
    for line in reply.lines:
        print(line.name, "  ", line.text)
    for id in reply.effects:
        print(id, " = ", int(reply.effects[id]))

func on_end(result: Dictionary) -> void:
    if result.type == "error":
        push_warning(result.code)
```

Call `fire` with absolute simulation time in milliseconds and integer assignments keyed by variable ID. At most 128 calls can be pending. Handle a false return before submitting more events. Replies arrive in order. An empty line array means silence. Apply effects even if a subsequent event overrides them. Call `finish()` when leaving the session. It drains queued requests and closes the capture. A lost child process reports an error through `session_ended` and any outstanding calls are abandoned.

For a recording, give `start` a fourth argument, a **new** absolute path ending in `.plotema-live`. The directory must exist. A bad bank or an existing capture prevents startup. Keep recordings private because they contain event keys, IDs, timings and variable values.

## Reproduce a session without a scene

Copy `replay.gd` next to the bridge in an existing Godot project. Export a matching event sequence from Plotema. Replace the four paths below with absolute paths. The final optional number adds a delay in seconds before each event for watching the session in the editor. It does not affect simulation time.

```sh
godot --headless --path . --script replay.gd -- /path/plotema-runtime /path/station.json /path/events.json /path/run.plotema-live 0.8
```

The runner prints each reply and exits with a nonzero status on a rejected event, incomplete capture or process failure. See the [runtime protocol](../../crates/runtime/README.md#streaming-responses) for the message format.
