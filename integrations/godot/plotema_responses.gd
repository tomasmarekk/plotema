## One child process per play session. Add this node before calling start().
## All public methods and signal handlers run on the scene tree thread.
extends Node

signal connected_to_bank(info: Dictionary)
signal response_received(reply: Dictionary)
signal session_ended(summary: Dictionary)

const MAX_PENDING := 128

var _worker := Thread.new()
var _mutex := Mutex.new()
var _wake := Semaphore.new()
var _queue: Array[String] = []
var _pending := 0
var _open := false


func start(runtime: String, bank: String, seed: int, capture: String = "") -> Error:
	if not is_inside_tree() or _worker.is_started():
		return ERR_ALREADY_IN_USE
	if runtime.is_empty() or bank.is_empty() or seed < 0 or seed > 4294967295:
		return ERR_INVALID_PARAMETER
	var args := PackedStringArray(["responses", bank, "--stream", str(seed)])
	if not capture.is_empty():
		args.append_array(PackedStringArray(["--capture", capture]))
	_queue.clear()
	_pending = 0
	_wake = Semaphore.new()
	var result := _worker.start(_run.bind(runtime, args))
	_open = result == OK
	return result


## Returns false if the caller should wait, correct the input or restart.
## A true return queues one reply, including for silence and rejected events.
func fire(key: String, at_ms: int, values: Dictionary = {}) -> bool:
	if not _open or _pending >= MAX_PENDING or at_ms < 0 or at_ms > 9007199254740991:
		return false
	for id in values:
		if typeof(id) != TYPE_STRING or typeof(values[id]) != TYPE_INT:
			return false
	_pending += 1
	_enqueue(JSON.stringify({"key": key, "atMs": at_ms, "values": values}))
	return true


func finish() -> void:
	if _open:
		_open = false
		_enqueue('{"finish":true}')


func _enqueue(frame: String) -> void:
	_mutex.lock()
	_queue.push_back(frame)
	_mutex.unlock()
	_wake.post()


func _exit_tree() -> void:
	finish()
	if _worker.is_started():
		_worker.wait_to_finish()


func _deliver(reply: Dictionary) -> void:
	if not is_inside_tree():
		return
	if reply.type == "ready":
		connected_to_bank.emit(reply)
	else:
		_pending -= 1
		response_received.emit(reply)


func _ended(reply: Dictionary) -> void:
	if not _worker.is_started():
		return
	_worker.wait_to_finish()
	_open = false
	_pending = 0
	session_ended.emit(reply)


func _run(runtime: String, args: PackedStringArray) -> void:
	var child := OS.execute_with_pipe(runtime, args, true)
	if child.is_empty():
		_ended.call_deferred({"type": "error", "code": "start"})
		return
	var pipe: FileAccess = child.stdio
	var ready := false
	while true:
		var line := pipe.get_line()
		var reply: Variant = JSON.parse_string(line) if not line.is_empty() else null
		if not reply is Dictionary or not reply.has("type"):
			_ended.call_deferred({"type": "error", "code": "disconnected"})
			return
		if reply.type == "finished":
			_ended.call_deferred(reply)
			return
		if (not ready and reply.type != "ready") or (ready and reply.type not in ["played", "error"]):
			_ended.call_deferred({"type": "error", "code": "protocol"})
			return
		ready = true
		_deliver.call_deferred(reply)
		_wake.wait()
		_mutex.lock()
		var frame: String = _queue.pop_front()
		_mutex.unlock()
		pipe.store_line(frame)
		pipe.flush()
