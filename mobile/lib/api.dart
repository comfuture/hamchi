import 'dart:convert';
import 'dart:io';
import 'dart:math';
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
  final String _secret;
  final SharedPreferences prefs;
  Api._(this._secret, this.prefs);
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
    return Api._(secret, prefs);
  }

  Map<String, String> get _headers => {'Authorization': 'Bearer $_secret'};
  Future<Json> post(String path, Json body) async {
    final r = await http
        .post(
          Uri.https(host, path),
          headers: {..._headers, 'Content-Type': 'application/json'},
          body: jsonEncode(body),
        )
        .timeout(const Duration(seconds: 35));
    final data = jsonDecode(utf8.decode(r.bodyBytes)) as Json;
    if (r.statusCode != 200) throw Exception(data['error'] ?? '연결에 실패했어요.');
    return data;
  }

  Future<WebSocket> browser() => WebSocket.connect(
    'wss://$host/browse',
    headers: _headers,
  ).timeout(const Duration(seconds: 18));
  Set<String> get sites =>
      (prefs.getStringList('sites') ?? ['wiki', 'github', 'npm']).toSet();
}
