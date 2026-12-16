## Headless smoke test. Copy both scripts into a Godot project and run
## godot --headless --path . --script replay.gd -- RUNTIME BANK TRACE CAPTURE
extends SceneTree

const Bridge := preload("plotema_responses.gd")

var bridge := Bridge.new()
var steps: Array
var current := 0
var delay := 0.0


func _initialize() -> void:
	begin.call_deferred()


func begin() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 4 or args.size() > 5:
		fail("Expected runtime, bank, trace and capture paths, optionally seconds between events")
		return
	if args.size() == 5:
		delay = args[4].to_float()
	var trace: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[2]))
	if not trace is Dictionary or not trace.has("steps") or not trace.has("seed"):
		fail("Expected a Plotema event sequence")
		return
	steps = trace.steps
	root.add_child(bridge)
	bridge.connected_to_bank.connect(on_ready)
	bridge.response_received.connect(on_response)
	bridge.session_ended.connect(on_end)
	if bridge.start(args[0], args[1], int(trace.seed), args[3]) != OK:
		fail("Unable to start the dialogue worker")


func on_ready(info: Dictionary) -> void:
	print(JSON.stringify(info))
	play_next()


func play_next() -> void:
	if current >= steps.size():
		bridge.finish()
		return
	if delay > 0:
		await create_timer(delay).timeout
	var step: Dictionary = steps[current]
	var values := {}
	# Godot parses all JSON numbers as floats.
	for id in step.values:
		values[id] = int(step.values[id])
	if not bridge.fire(step.key, int(step.atMs), values):
		fail("Could not queue the event")


func on_response(reply: Dictionary) -> void:
	print(JSON.stringify(reply))
	if reply.type != "played" or int(reply.step) != current or reply.capture != "recording":
		fail("Unexpected event result")
		return
	current += 1
	play_next()


func on_end(summary: Dictionary) -> void:
	print(JSON.stringify(summary))
	if summary.type != "finished" or current != steps.size() or summary.capture != "finished":
		fail("Session did not finish")
		return
	quit(0)


func fail(message: String) -> void:
	printerr(message)
	quit(1)
