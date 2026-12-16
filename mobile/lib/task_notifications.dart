import 'dart:async';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'api.dart';

class TaskNotifications with WidgetsBindingObserver {
  TaskNotifications(this.api, this.open);
  final Api api;
  final void Function(String) open;
  static const _channel = MethodChannel('hamchi/notifications');
  String get _permissionAsked => 'task_notifications.v1.${api.owner}';
  bool _closed = false;
  bool _syncing = false;
  bool _pendingTask = false;
  String? _lastFid;

  Future<void> start() async {
    WidgetsBinding.instance.addObserver(this);
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'open' && !_closed) open(call.arguments as String);
    });
    try {
      final id = await _channel.invokeMethod<String>('initial');
      if (id != null && !_closed) open(id);
      if (!_closed) await sync();
    } on PlatformException {
      // A missing notification never blocks chat or task execution.
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(sync());
  }

  Future<void> sync({bool newTask = false}) async {
    if (_closed) return;
    if (_syncing) {
      _pendingTask |= newTask;
      return;
    }
    final asked = api.prefs.getBool(_permissionAsked) ?? false;
    final prompt = !asked && newTask;
    _syncing = true;
    try {
      // null means Firebase isn't configured or Play Services isn't ready.
      // Empty means notifications were denied or disabled by the user.
      final fid = await _channel.invokeMethod<String>('fid', prompt);
      if (_closed || fid == null) return;
      // A user can enable notifications from Android settings before the
      // first job. Checking on launch must never request the permission.
      if (!asked && !prompt && fid.isEmpty) return;
      if (!asked) await api.prefs.setBool(_permissionAsked, true);
      if (fid == _lastFid) return;
      final result = await api.post('/messaging', {'fid': fid});
      if (fid.isEmpty || result['enabled'] == true) _lastFid = fid;
    } catch (_) {
      // Try again on resume, without logging any registration information.
    } finally {
      _syncing = false;
      if (_pendingTask) {
        _pendingTask = false;
        await sync(newTask: true);
      }
    }
  }

  void dispose() {
    _closed = true;
    WidgetsBinding.instance.removeObserver(this);
    _channel.setMethodCallHandler(null);
  }
}
