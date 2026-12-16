import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/style.dart';

void main() {
  testWidgets(
    'compact tables wrap within the bubble at each display size and type scale',
    (t) async {
      for (final (width, scale, columns) in [
        (320.0, 1.0, 2),
        (384.0, 1.0, 3),
        (390.0, 1.3, 2),
        (760.0, 1.0, 4),
      ]) {
        await t.binding.setSurfaceSize(Size(width, 800));
        final row = List.filled(columns, '길게 이어지는 항목 설명').join('|');
        final rule = List.filled(columns, '---').join('|');
        await t.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: MediaQuery(
                data: MediaQueryData(
                  size: Size(width, 800),
                  textScaler: TextScaler.linear(scale),
                ),
                child: Builder(
                  builder: (context) {
                    expect(replyColumns(context), columns);
                    return message(
                      context,
                      '|$row|\n|$rule|\n|$row|',
                      false,
                      onLink: (_) {},
                    );
                  },
                ),
              ),
            ),
          ),
        );
        expect(
          t.getSize(find.byType(Table)).width,
          lessThanOrEqualTo(width * .82 - 30 + .01),
        );
        expect(t.takeException(), isNull);
      }
      await t.binding.setSurfaceSize(null);
    },
  );

  testWidgets(
    'assistant Markdown fits a phone and only opens explicit HTTPS taps',
    (t) async {
      final links = <String>[];
      const text = '''
## 비교 결과

**절약액**은 `10원`이에요.

- 항목 A
- 항목 B

| 구간 | 소요 시간 | 이동 운임 | 공항 대기 | 합계 |
| --- | --- | --- | --- | --- |
| 서울역에서 부산역까지 | 2시간 30분 | 59,800원 | 없음 | 59,800원 |

```python
print(42)
```

[출처](https://example.com/info)

[차단](javascript:alert)

![그림](https://example.com/pixel.png)
''';
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => SizedBox(
                width: 320,
                child: SingleChildScrollView(
                  child: Column(
                    children: [
                      message(context, text, false, onLink: links.add),
                      message(context, '**원문**', true, onLink: links.add),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.byType(MarkdownBody), findsOneWidget);
      expect(find.byType(Table), findsOneWidget);
      expect(find.text('비교 결과', findRichText: true), findsOneWidget);
      expect(find.text('**원문**'), findsOneWidget);
      expect(find.byType(Image), findsNothing);
      expect(links, isEmpty);
      for (final name in ['차단', '출처']) {
        final link = find.text(name, findRichText: true);
        await t.ensureVisible(link);
        await t.pumpAndSettle();
        await t.tap(link);
        await t.pump();
      }
      expect(links, ['https://example.com/info']);
      expect(t.takeException(), isNull);
    },
  );
}
