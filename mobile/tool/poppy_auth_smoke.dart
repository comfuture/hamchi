// Local browser transition check only. Fake grants never reach a Worker.
import 'package:flutter/material.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/poppy_auth.dart';
import 'package:hamchi/style.dart';

const url = String.fromEnvironment(
  'POPPY_SMOKE_URL',
  defaultValue: 'https://example.com/',
);
final origin = Uri.parse(url).origin;

class _Demo implements Api {
  String status = 'idle';
  @override
  Future<Json> post(String path, Json body) async {
    final op = body['op'];
    if (op == 'poppy-auth-start') status = 'pending';
    if (op == 'poppy-auth-status' && status == 'pending') status = 'connected';
    if (op == 'poppy-auth-cancel') status = 'idle';
    if (op == 'poppy-auth-disconnect') status = 'disconnected';
    return {
      'status': status,
      'pendingRevocation': false,
      'granted': <String>[if (status == 'connected') 'orders:read'],
      if (op == 'poppy-auth-start') 'url': url,
      if (op == 'poppy-auth-options') ...{
        'issuer': origin,
        'authorizationHost': Uri.parse(url).authority,
        'domain': Uri.parse(url).host,
        'scopes': <Json>[
          {
            'name': 'orders:read',
            'description': '테스트 주문 내역 조회',
            'changes': 'none',
            'personal_data': true,
          },
        ],
      },
    };
  }

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnsupportedError('Smoke API');
}

void main() => runApp(
  MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      brightness: Brightness.dark,
      scaffoldBackgroundColor: bg,
      colorScheme: ColorScheme.fromSeed(
        seedColor: purple,
        brightness: Brightness.dark,
        surface: surface,
      ),
    ),
    home: PoppyAuth(_Demo(), {
      'domain': Uri.parse(url).host,
      'identifier': origin,
      'id': 'local',
      'direct': true,
      'oauthEnabled': true,
    }),
  ),
);
