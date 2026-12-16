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

Future<Json> decodeChatStream(
  Stream<List<int>> bytes,
  ValueChanged<String> onDelta,
) async {
  await for (final line
      in bytes.transform(utf8.decoder).transform(const LineSplitter())) {
    if (line.trim().isEmpty) continue;
    final frame = jsonDecode(line) as Json;
    if (frame['result'] case final Json result) return result;
    if (frame['delta'] case final String delta) {
      onDelta(delta);
    } else {
      throw const FormatException('Invalid chat stream');
    }
  }
  throw const FormatException('Incomplete chat stream');
}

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
        (body) => api._signedPost('/enroll', body, null),
      );
    }
    return api;
  }

  Future<Json> post(String path, Json body) => _post(path, body, null);
  Future<Json> chat(Json body, ValueChanged<String> onDelta) =>
      _post('/chat', {...body, 'stream': true}, onDelta);

  Future<Json> _post(
    String path,
    Json body,
    ValueChanged<String>? onDelta,
  ) async {
    await ensureRegistered();
    try {
      return await _signedPost(path, body, onDelta);
    } on DeviceDenied {
      if (_play == null) rethrow;
      await _play!.invalidate();
      await ensureRegistered();
      return _signedPost(path, body, onDelta);
    }
  }

  Future<Json> _signedPost(
    String path,
    Json body,
    ValueChanged<String>? onDelta,
  ) async {
    final uri = Uri.https(host, path);
    final data = utf8.encode(jsonEncode(body));
    final headers = await signer.headers('POST', uri, data);
    final client = http.Client();
    const timeout = Duration(seconds: 60);
    try {
      final request = http.Request('POST', uri)
        ..headers.addAll({...headers, 'Content-Type': 'application/json'})
        ..bodyBytes = data;
      final response = await client.send(request).timeout(timeout);
      if (response.statusCode == 429) throw const DailyLimit();
      if (response.statusCode == 403) throw const DeviceDenied();
      final bytes = response.stream.timeout(timeout);
      if (response.statusCode == 200 &&
          onDelta != null &&
          response.headers['content-type']?.startsWith(
                'application/x-ndjson',
              ) ==
              true) {
        return await decodeChatStream(bytes, onDelta);
      }
      final result = jsonDecode(await utf8.decoder.bind(bytes).join()) as Json;
      if (response.statusCode != 200) {
        throw Exception(result['error'] ?? '연결에 실패했어요.');
      }
      return result;
    } finally {
      client.close();
    }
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
