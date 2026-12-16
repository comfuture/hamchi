import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

typedef EnrollmentRequest =
    Future<Map<String, dynamic>> Function(Map<String, dynamic> body);

class PlayEnrollment {
  static const channel = MethodChannel('hamchi/integrity');
  final String host, publicKey;
  final SharedPreferences prefs;
  final EnrollmentRequest send;
  PlayEnrollment(this.host, this.publicKey, this.prefs, this.send);

  String get _cacheKey => 'play_registration.v1.$host';
  Future<void>? _pending;
  bool _ready = false;

  // Startup, notifications and the first user action may all race.
  Future<void> ensure() {
    if (_ready) return Future.value();
    return _pending ??= _register().whenComplete(() => _pending = null);
  }

  Future<void> _register() async {
    if (prefs.getString(_cacheKey) == publicKey) {
      _ready = true;
      return;
    }
    final initial = await send({'op': 'challenge'});
    if (initial['registered'] != true) {
      final challenge = initial['challenge'] as String;
      final hash = base64Url
          .encode(
            sha256
                .convert(
                  utf8.encode(
                    ['hamchi-enroll-v1', host, publicKey, challenge].join('\n'),
                  ),
                )
                .bytes,
          )
          .replaceAll('=', '');
      final token = await channel
          .invokeMethod<String>('token', hash)
          .timeout(const Duration(seconds: 45));
      if (token == null || token.isEmpty) throw const PlayVerificationFailed();
      final result = await send({
        'op': 'register',
        'challenge': challenge,
        'token': token,
      });
      if (result['registered'] != true) throw const PlayVerificationFailed();
    }
    await prefs.setString(_cacheKey, publicKey);
    _ready = true;
  }

  Future<void> invalidate() async {
    _ready = false;
    await prefs.remove(_cacheKey);
  }
}

class PlayVerificationFailed implements Exception {
  const PlayVerificationFailed();
  static const message =
      'Google Play에서 기기를 확인하지 못했어요. 인터넷 연결과 Play 스토어 계정을 확인한 뒤 다시 시도해 주세요.';
}
