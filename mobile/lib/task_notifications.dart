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
    if (_closed || _syncing) return;
    final asked = api.prefs.getBool(_permissionAsked) ?? false;
    if (!asked && !newTask) return;
    _syncing = true;
    try {
      // null means Firebase isn't configured or Play Services isn't ready.
      // Empty means notifications were denied or disabled by the user.
      final fid = await _channel.invokeMethod<String>('fid', !asked);
      if (_closed || fid == null) return;
      if (!asked) await api.prefs.setBool(_permissionAsked, true);
      if (fid == _lastFid) return;
      final result = await api.post('/messaging', {'fid': fid});
      if (fid.isEmpty || result['enabled'] == true) _lastFid = fid;
    } catch (_) {
      // Try again on resume, without logging any registration information.
    } finally {
      _syncing = false;
    }
  }

  void dispose() {
    _closed = true;
    WidgetsBinding.instance.removeObserver(this);
    _channel.setMethodCallHandler(null);
  }
}
