import 'dart:convert';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';

class DeviceSigner {
  static const _channel = MethodChannel('hamchi/signing');
  final String _alias;
  final String publicKey;
  DeviceSigner._(this._alias, this.publicKey);

  static Future<DeviceSigner> open(String alias) async {
    final key = await _channel.invokeMethod<String>('publicKey', {
      'alias': alias,
    });
    if (key == null || base64Decode(key).length != 65) {
      throw StateError('Device key missing');
    }
    return DeviceSigner._(alias, key);
  }

  Future<Map<String, String>> headers(
    String method,
    Uri uri,
    List<int> bytes,
  ) async {
    final timestamp = (DateTime.now().millisecondsSinceEpoch ~/ 1000)
        .toString();
    final rng = Random.secure();
    final nonce = base64UrlEncode(List.generate(18, (_) => rng.nextInt(256)));
    final message = [
      'hamchi-v1',
      uri.authority,
      method,
      uri.path,
      sha256.convert(bytes).toString(),
      timestamp,
      nonce,
      publicKey,
    ].join('\n');
    final signature = await _channel.invokeMethod<String>('sign', {
      'alias': _alias,
      'message': message,
    });
    return {
      'X-Hamchi-Key': publicKey,
      'X-Hamchi-Time': timestamp,
      'X-Hamchi-Nonce': nonce,
      'X-Hamchi-Signature': signature!,
    };
  }
}
