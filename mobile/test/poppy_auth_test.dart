import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/connections.dart';
import 'package:hamchi/poppy_auth.dart';

const company = <String, dynamic>{
  'id': 'record-1',
  'source': 'shop.example',
  'domain': 'shop.example',
  'name': '상점',
  'identifier': 'https://auth.example/tenant',
  'direct': true,
  'oauthEnabled': true,
  'channels': ['conversation'],
  'hosts': ['auth.example'],
};
const idle = <String, dynamic>{
  'status': 'idle',
  'granted': [],
  'pendingRevocation': false,
};
final pending = {...idle, 'status': 'pending'};
final connected = {
  ...idle,
  'status': 'connected',
  'granted': ['orders:read'],
};
const options = {
  ...idle,
  'domain': 'shop.example',
  'issuer': 'https://auth.example/tenant',
  'authorizationHost': 'auth.example',
  'scopes': <Json>[
    {
      'name': 'orders:read',
      'description': '주문 정보 조회',
      'changes': 'none',
      'personal_data': true,
    },
    {
      'name': 'orders:write',
      'description': '주문 변경',
      'changes': 'future',
      'personal_data': false,
    },
  ],
};

class _Api extends Fake implements Api {
  final calls = <Json>[];
  final replies = <Json>[];
  final launches = <Uri>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/connections');
    calls.add(body);
    return replies.removeAt(0);
  }

  Future<bool> launch(Uri url) async {
    launches.add(url);
    return true;
  }
}

Future<void> tap(WidgetTester t, String title) async {
  final button = find.text(title);
  await t.ensureVisible(button);
  await t.pumpAndSettle();
  await t.tap(button);
  await t.pumpAndSettle();
}

Future<void> _page(WidgetTester t, _Api api, {Json? grant}) async {
  await t.pumpWidget(
    MaterialApp(
      home: PoppyAuth(api, {
        ...company,
        'grant': ?grant,
      }, openBrowser: api.launch),
    ),
  );
  await t.pumpAndSettle();
}

void main() {
  for (final unscoped in [true, false]) {
    testWidgets('explain browser access before sign-in (unscoped $unscoped)', (
      t,
    ) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      const scope = 'poppy:browser-sign-in';
      final api = _Api()
        ..replies.addAll([
          {
            ...options,
            'scopes': <Json>[
              {
                'name': scope,
                'description': '조회만 가능',
                'changes': 'none',
                'personal_data': false,
                'unscoped': unscoped,
              },
            ],
          },
          {...pending, 'url': 'https://auth.example/authorize'},
        ]);
      await _page(t, api);
      await tap(t, '권한 선택');
      expect(find.text('조회만 가능'), findsNothing);
      expect(
        find.textContaining(unscoped ? '계정 전체 권한' : '승인한 범위만'),
        findsOneWidget,
      );
      expect(
        find.textContaining('되돌릴 수 없는 변경'),
        unscoped ? findsOneWidget : findsNothing,
      );
      expect(find.textContaining('저장된 로그인 정보나 직접 연 탭'), findsOneWidget);
      expect(
        t.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value,
        isFalse,
      );
      await tap(t, scope);
      expect(api.launches, isEmpty);
      await tap(t, '브라우저에서 로그인');
      expect(api.launches, hasLength(1));
      expect(api.calls.last, {
        'op': 'poppy-auth-start',
        'id': company['id'],
        'scopes': [scope],
      });
    });
  }

  testWidgets(
    'retry only retired credentials when a new grant remains active',
    (t) async {
      final api = _Api()..replies.add(connected);
      await _page(t, api, grant: {...connected, 'pendingRevocation': true});
      expect(find.textContaining('현재 연결은 유지돼요'), findsOneWidget);
      expect(find.text('계정 연결 해제'), findsOneWidget);
      await tap(t, '권한 철회 재시도');
      expect(api.calls.single['op'], 'poppy-auth-retry');
      expect(find.text('orders:read'), findsOneWidget);
      expect(find.text('권한 변경'), findsOneWidget);
    },
  );

  testWidgets(
    'explicit selection and external launch, then foreground refresh shows only approved scopes',
    (t) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      const url = 'https://auth.example/authorize?state=private';
      final api = _Api()
        ..replies.addAll([
          options,
          {...pending, 'url': url},
          connected,
        ]);
      await _page(t, api);
      expect(api.calls, isEmpty);
      expect(find.text('shop.example'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      await tap(t, '권한 선택');
      expect(
        find.textContaining('인증 서버 · https://auth.example/tenant'),
        findsOneWidget,
      );
      expect(find.textContaining('개인정보 접근 가능'), findsOneWidget);
      expect(find.text('로그인 사이트 · auth.example'), findsOneWidget);
      expect(find.textContaining('되돌릴 수 없는 변경 가능'), findsOneWidget);
      final button = find.widgetWithText(FilledButton, '브라우저에서 로그인');
      expect(t.widget<FilledButton>(button).onPressed, isNull);
      await tap(t, 'orders:read');
      await tap(t, 'orders:write');
      expect(api.launches, isEmpty);
      await tap(t, '브라우저에서 로그인');
      expect(api.launches.single.toString(), url);
      expect(find.textContaining('private'), findsNothing);
      expect(api.calls.last, {
        'op': 'poppy-auth-start',
        'id': 'record-1',
        'scopes': ['orders:read', 'orders:write'],
      });
      expect(find.text('로그인 취소'), findsOneWidget);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pumpAndSettle();
      expect(api.calls.last, {'op': 'poppy-auth-status', 'id': 'record-1'});
      expect(find.text('현재 승인된 권한'), findsOneWidget);
      expect(find.text('orders:read'), findsOneWidget);
      expect(find.text('orders:write'), findsNothing);
      expect(api.launches, hasLength(1));
    },
  );

  testWidgets(
    'restore a pending attempt, manual retry and cancellation preserve previous grants',
    (t) async {
      final activePending = {...connected, 'status': 'pending'};
      final api = _Api()
        ..replies.addAll([activePending, activePending, connected]);
      await _page(t, api, grant: activePending);
      expect(find.text('현재 승인된 권한'), findsOneWidget);
      await tap(t, '상태 확인');
      await tap(t, '로그인 취소');
      expect(api.calls.map((e) => e['op']), [
        'poppy-auth-status',
        'poppy-auth-status',
        'poppy-auth-cancel',
      ]);
      expect(find.text('권한 변경'), findsOneWidget);
      expect(api.launches, isEmpty);
    },
  );

  testWidgets(
    'a failed or declined request retains the previous approval without reopening a link',
    (t) async {
      final api = _Api()
        ..replies.addAll([
          {...connected, 'status': 'denied'},
          {...connected, 'status': 'expired'},
        ]);
      await _page(t, api, grant: pending);
      expect(find.textContaining('승인하지 않았어요'), findsOneWidget);
      expect(find.text('orders:read'), findsOneWidget);
      await tap(t, '상태 확인');
      expect(find.textContaining('만료됐어요'), findsOneWidget);
      expect(find.text('orders:read'), findsOneWidget);
      expect(api.launches, isEmpty);
    },
  );

  testWidgets(
    'changed issuer and insecure launch URL do not open the browser',
    (t) async {
      final api = _Api()
        ..replies.addAll([
          {...options, 'issuer': 'https://different.example'},
          options,
          {...pending, 'url': 'http://auth.example/sign'},
        ]);
      await _page(t, api);
      await tap(t, '권한 선택');
      expect(find.textContaining('기업 정보가 바뀌었어요'), findsOneWidget);
      expect(find.byType(CheckboxListTile), findsNothing);
      await tap(t, '권한 선택');
      await tap(t, 'orders:read');
      await tap(t, '브라우저에서 로그인');
      expect(api.launches, isEmpty);
      expect(find.textContaining('열지 못했어요'), findsOneWidget);
      expect(find.text('로그인 취소'), findsOneWidget);
    },
  );

  testWidgets(
    'list sign-in requires both direct support and Worker enablement',
    (t) async {
      final api = _Api()
        ..replies.add({
          'items': [],
          'companies': <Json>[
            company,
            {...company, 'direct': false},
            {...company, 'oauthEnabled': false},
          ],
        });
      await t.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
      await t.pumpAndSettle();
      expect(find.text('직접 로그인'), findsOneWidget);
      await tap(t, '직접 로그인');
      expect(find.text('권한 선택'), findsOneWidget);
      expect(api.calls, hasLength(1));
    },
  );

  testWidgets(
    'disconnect and retry failed revocation remain available when sign-in is disabled',
    (t) async {
      final disconnected = {...idle, 'status': 'disconnected'};
      final api = _Api()
        ..replies.addAll([
          {
            'items': [],
            'companies': <Json>[
              {
                ...company,
                'grant': connected,
                'oauthEnabled': false,
                'direct': false,
              },
            ],
          },
          {...disconnected, 'pendingRevocation': true},
          disconnected,
        ]);
      await t.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
      await t.pumpAndSettle();
      await tap(t, '계정 관리');
      expect(find.text('권한 변경'), findsNothing);
      await tap(t, '계정 연결 해제');
      await tap(t, '취소');
      expect(api.calls, hasLength(1));
      await tap(t, '계정 연결 해제');
      await tap(t, '해제');
      expect(find.textContaining('철회가 끝나지 않았어요'), findsOneWidget);
      expect(find.text('계정 연결을 해제했어요.'), findsNothing);
      await tap(t, '권한 철회 재시도');
      expect(find.text('계정 연결을 해제했어요.'), findsOneWidget);
      expect(api.calls.skip(1).map((e) => e['op']), [
        'poppy-auth-disconnect',
        'poppy-auth-retry',
      ]);
    },
  );

  testWidgets(
    'delete and changed metadata direct the user to disconnect first',
    (t) async {
      final list = {
        'items': [],
        'companies': <Json>[
          {...company, 'grant': connected},
        ],
      };
      const blocked = {'status': 'disconnect-required'};
      final api = _Api()
        ..replies.addAll([
          list,
          blocked,
          list,
          {'status': 'changed', 'confirmation': 'key', 'company': company},
          blocked,
        ]);
      await t.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('기업 삭제'));
      await t.pumpAndSettle();
      await tap(t, '삭제');
      expect(find.textContaining('연결 해제를 먼저 완료'), findsOneWidget);
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await tap(t, '상점');
      await tap(t, '다시 확인');
      await tap(t, '변경된 정보 저장');
      expect(find.textContaining('연결 해제를 먼저 완료'), findsOneWidget);
      expect(find.text('목록으로'), findsOneWidget);
      expect(api.calls.any((r) => r['op'] == 'poppy-auth-disconnect'), isFalse);
    },
  );
}
