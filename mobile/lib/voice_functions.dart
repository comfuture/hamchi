import 'dart:convert';
import 'api.dart';

typedef VoiceExecutor = Future<Json> Function(String name, Json arguments);

/// Accept only complete function calls. Realtime may emit argument deltas,
/// arguments.done and response.done for the very same invocation.
class VoiceFunctions {
  final _seen = <String>{};
  final VoiceExecutor execute;
  VoiceFunctions(this.execute);

  Future<List<Json>> run(Json response) async {
    if (response['status'] != 'completed') return [];
    final outputs = <Json>[];
    for (final item in (response['output'] as List? ?? [])) {
      if (item['type'] != 'function_call') continue;
      final id = item['call_id'];
      if (id is! String || id.isEmpty || !_seen.add(id)) continue;
      Json result;
      try {
        result = await execute(
          item['name'],
          jsonDecode(item['arguments']) as Json,
        );
      } catch (_) {
        result = {'error': '도구 실행 결과를 확인하지 못했어요.'};
      }
      outputs.add({
        'type': 'conversation.item.create',
        'item': {
          'type': 'function_call_output',
          'call_id': id,
          'output': jsonEncode(result),
        },
      });
    }
    return outputs;
  }
}
