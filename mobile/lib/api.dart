import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'signing.dart';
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
  Api._(this.signer, this.prefs);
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
    return Api._(signer, prefs);
  }

  Future<Json> post(String path, Json body) async {
    final uri = Uri.https(host, path);
    final data = utf8.encode(jsonEncode(body));
    final headers = await signer.headers('POST', uri, data);
    final response = await http
        .post(
          uri,
          headers: {...headers, 'Content-Type': 'application/json'},
          body: data,
        )
        .timeout(const Duration(seconds: 35));
    if (response.statusCode == 403) throw const DeviceDenied();
    final result = jsonDecode(utf8.decode(response.bodyBytes)) as Json;
    if (response.statusCode != 200) {
      throw Exception(result['error'] ?? '연결에 실패했어요.');
    }
    return result;
  }

  Future<WebSocket> browser() async {
    final uri = Uri.parse('wss://$host/browse');
    return WebSocket.connect(
      uri.toString(),
      headers: await signer.headers('GET', uri, []),
    ).timeout(const Duration(seconds: 18));
  }

  Set<String> get sites =>
      (prefs.getStringList('sites') ?? ['wiki', 'github', 'npm']).toSet();
}

class DeviceDenied implements Exception {
  const DeviceDenied();
}
