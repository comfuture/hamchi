import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'signing.dart';
import 'play_enrollment.dart';
import 'agent_memory.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

typedef Json = Map<String, dynamic>;

class Api {
  static const host = String.fromEnvironment(
    'WORKER',
    defaultValue: 'mori-live-7f3d.comfuture.workers.dev',
  );
  static const storage = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.unlocked_this_device,
    ),
  );
  final DeviceSigner signer;
  final SharedPreferences prefs;
  final String owner;
  late final memory = AgentMemory(
    prefs,
    owner,
    (body) => post('/memory', body),
  );
  PlayEnrollment? _play;
  Future<void> ensureRegistered() async {
    try {
      await _play?.ensure();
    } catch (_) {
      throw const PlayVerificationFailed();
    }
  }

  Api._(this.signer, this.prefs, this.owner);
  static Future<Api> init() async {
    final prefs = await SharedPreferences.getInstance();
    // A reinstall can leave Keychain data behind. Create a new user when the sandbox is fresh.
    String? secret = prefs.getBool('installed') == true
        ? await storage.read(key: 'installation')
        : null;
    if (secret == null) {
      final random = Random.secure();
      secret = List.generate(
        32,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join();
      await storage.write(key: 'installation', value: secret);
      await prefs.remove('chat');
      await prefs.remove('sites');
      await prefs.setBool('installed', true);
    }
    // Keep the old namespace for operator-approved Vault migration.
    final owner = sha256.convert(utf8.encode(secret)).toString();
    final signer = await DeviceSigner.open(owner);
    if (kDebugMode) {
      await prefs.setString('devicePublicKey', signer.publicKey);
      await prefs.setString('previousOwner', owner);
    }
    final api = Api._(signer, prefs, owner);
    if (Platform.isAndroid &&
        kReleaseMode &&
        await PlayEnrollment.channel.invokeMethod<bool>('installedByPlay') ==
            true) {
      api._play = PlayEnrollment(
        host,
        signer.publicKey,
        prefs,
        (body) => api._signedPost('/enroll', body),
      );
    }
    return api;
  }

  Future<Json> post(String path, Json body) async {
    await ensureRegistered();
    try {
      return await _signedPost(path, body);
    } on DeviceDenied {
      if (_play == null) rethrow;
      await _play!.invalidate();
      await ensureRegistered();
      return _signedPost(path, body);
    }
  }

  Future<Json> _signedPost(String path, Json body) async {
    final uri = Uri.https(host, path);
    final data = utf8.encode(jsonEncode(body));
    final headers = await signer.headers('POST', uri, data);
    final response = await http
        .post(
          uri,
          headers: {...headers, 'Content-Type': 'application/json'},
          body: data,
        )
        .timeout(const Duration(seconds: 60));
    if (response.statusCode == 429) throw const DailyLimit();
    if (response.statusCode == 403) throw const DeviceDenied();
    final result = jsonDecode(utf8.decode(response.bodyBytes)) as Json;
    if (response.statusCode != 200) {
      throw Exception(result['error'] ?? '연결에 실패했어요.');
    }
    return result;
  }

  Future<WebSocket> browser() => _socket('/browse');
  Future<WebSocket> shell() => _socket('/shell');
  Future<WebSocket> _socket(String path) async {
    await ensureRegistered();
    final uri = Uri.parse('wss://$host$path');
    return WebSocket.connect(
      uri.toString(),
      headers: await signer.headers('GET', uri, []),
    ).timeout(const Duration(seconds: 18));
  }
}

class DeviceDenied implements Exception {
  const DeviceDenied();
}

class DailyLimit implements Exception {
  const DailyLimit();
}
