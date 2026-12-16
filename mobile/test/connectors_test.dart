import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/connections.dart';

class _Api extends Fake implements Api {
  final calls = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/connections');
    calls.add(body);
    return {
      'items': [],
      'providers': [
        {
          'id': 'naver',
          'category': '생활',
          'label': '네이버',
          'detail': '메일과 카페',
          'web': 'https://nid.naver.com/nidlogin.login',
          'token': '네이버 로그인',
          'endpoint': 'https://openapi.naver.com/v1/nid/me',
          'help': 'https://developers.naver.com/',
        },
        {
          'id': 'korail',
          'category': '교통',
          'label': '코레일',
          'detail': '기차',
          'web': 'https://www.korail.com/',
        },
      ],
    };
  }
}

void main() {
  testWidgets('web opens the chosen service without registering a visit', (
    tester,
  ) async {
    final api = _Api();
    String? url;
    await tester.pumpWidget(
      MaterialApp(
        home: Connectors(api, (v) async {
          url = v;
        }),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('교통'));
    await tester.pumpAndSettle();
    expect(find.text('네이버'), findsNothing);
    await tester.tap(find.text('코레일'));
    await tester.pumpAndSettle();
    expect(find.text('토큰으로 연결'), findsNothing);
    await tester.tap(find.text('웹에서 로그인'));
    await tester.pumpAndSettle();
    expect(url, 'https://www.korail.com/');
    expect(api.calls.every((r) => r['op'] == 'list'), isTrue);
  });
  testWidgets('preset pins profile URL and masks the bearer', (tester) async {
    final api = _Api();
    await tester.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'naver');
    await tester.pumpAndSettle();
    expect(find.text('코레일'), findsNothing);
    for (final label in ['네이버', '토큰으로 연결']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    final fields = find.byType(TextField);
    expect(tester.widget<TextField>(fields.at(1)).readOnly, isTrue);
    expect(tester.widget<TextField>(fields.last).obscureText, isTrue);
    await tester.enterText(fields.last, 'test-only');
    await tester.tap(find.text('확인 후 연결'));
    await tester.pumpAndSettle();
    expect(api.calls[1], {
      'op': 'save',
      'kind': 'api',
      'provider': 'naver',
      'label': '네이버',
      'endpoint': 'https://openapi.naver.com/v1/nid/me',
      'verify': true,
      'secret': 'test-only',
    });
  });
  testWidgets('manual MCP can clear and omit credentials', (tester) async {
    final api = _Api();
    await tester.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
    await tester.pumpAndSettle();
    for (final label in ['직접 추가', 'MCP']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    final fields = find.byType(TextField);
    await tester.enterText(fields.first, 'docs');
    await tester.enterText(fields.at(1), 'https://example.org/mcp');
    await tester.enterText(fields.last, 'secret');
    await tester.tap(find.text('인증 없이 연결'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('확인 후 연결'));
    await tester.pumpAndSettle();
    expect(api.calls[1]['anonymous'], true);
    expect(api.calls[1].containsKey('secret'), false);
  });
}
