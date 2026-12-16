import 'dart:async';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'api.dart';

class TaskNotifications extends ChangeNotifier with WidgetsBindingObserver {
  TaskNotifications(this.api, this.open);
  final Api api;
  final void Function(String) open;
  static const _channel = MethodChannel('hamchi/notifications');
  String get _permissionAsked => 'task_notifications.v1.${api.owner}';
  String get _muted => 'task_notifications.muted.${api.owner}';
  bool get enabled => _lastFid?.isNotEmpty == true;
  bool get busy => _syncing;
  String? error;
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

  Future<void> setEnabled(bool value) => sync(userChoice: value);

  Future<void> sync({bool newTask = false, bool? userChoice}) async {
    if (_closed) return;
    if (_syncing) {
      _pendingTask |= newTask;
      return;
    }
    _syncing = true;
    error = null;
    notifyListeners();
    try {
      final asked = api.prefs.getBool(_permissionAsked) ?? false;
      final muted = api.prefs.getBool(_muted) ?? false;
      if (userChoice == false) {
        // Only show the switch as off after the server removed this recipient.
        await api.post('/messaging', {'fid': ''});
        _lastFid = '';
        await api.prefs.setBool(_muted, true);
        return;
      }
      if (muted && userChoice != true) return;

      // A passive check never prompts. After a denial, only an explicit
      // tap can take the user to the Android app or channel settings.
      final prompt = !asked && (newTask || userChoice == true);
      final fid = await _channel.invokeMethod<String>('fid', prompt);
      if (_closed) return;
      if (fid == null) {
        error = '알림을 등록할 수 없어요. 잠시 후 다시 시도해 주세요.';
        return;
      }
      if (!asked && !prompt && fid.isEmpty) return;
      if (!asked) await api.prefs.setBool(_permissionAsked, true);
      if (muted) await api.prefs.setBool(_muted, false);
      if (fid.isEmpty && userChoice == true && asked) {
        if (await _channel.invokeMethod<bool>('settings') != true) {
          error = 'Android 설정에서 햄치 알림을 허용해 주세요.';
        }
        return;
      }
      if (fid == _lastFid) return;
      final result = await api.post('/messaging', {'fid': fid});
      if (fid.isNotEmpty && result['enabled'] != true) {
        error = '알림을 등록할 수 없어요. 잠시 후 다시 시도해 주세요.';
        return;
      }
      _lastFid = fid;
    } catch (_) {
      error = '알림 설정을 변경하지 못했어요. 연결을 확인해 주세요.';
    } finally {
      _syncing = false;
      if (!_closed) notifyListeners();
      if (_pendingTask) {
        _pendingTask = false;
        await sync(newTask: true);
      }
    }
  }

  @override
  void dispose() {
    _closed = true;
    WidgetsBinding.instance.removeObserver(this);
    _channel.setMethodCallHandler(null);
    super.dispose();
  }
}
