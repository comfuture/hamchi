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
          'methods': [
            {'id': 'id', 'label': '네이버 아이디', 'password': true},
          ],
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
          'methods': [
            {
              'id': 'member',
              'format': 'number',
              'label': '회원번호',
              'password': true,
            },
            {
              'id': 'email',
              'format': 'email',
              'label': '이메일',
              'password': true,
            },
          ],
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
  testWidgets(
    'selecting a provider goes directly to a Vault form, never a browser',
    (tester) async {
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
      expect(find.text('웹에서 로그인'), findsNothing);
      final inputs = find.descendant(
        of: find.byType(BottomSheet),
        matching: find.byType(TextField),
      );
      expect(inputs, findsNWidgets(2));
      await tester.enterText(inputs.first, '12345678');
      await tester.enterText(inputs.last, 'discard');
      await tester.tap(find.text('이메일'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(inputs.last).controller!.text, isEmpty);
      expect(tester.widget<TextField>(inputs.last).obscureText, isTrue);
      await tester.enterText(inputs.first, 'test@example.org');
      await tester.enterText(inputs.last, 'test-only');
      await tester.tap(find.text('Cloud Vault에 저장'));
      await tester.pumpAndSettle();
      expect(url, isNull);
      expect(api.calls[1], {
        'op': 'save',
        'kind': 'login',
        'provider': 'korail',
        'method': 'email',
        'username': 'test@example.org',
        'secret': 'test-only',
      });
    },
  );
  testWidgets('preset pins profile URL and masks the bearer', (tester) async {
    final api = _Api();
    await tester.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'naver');
    await tester.pumpAndSettle();
    expect(find.text('코레일'), findsNothing);
    for (final label in ['네이버', '액세스 토큰']) {
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }
    final fields = find.byType(TextField);
    expect(find.text('openapi.naver.com'), findsOneWidget);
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
