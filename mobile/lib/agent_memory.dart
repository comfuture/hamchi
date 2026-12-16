import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'api.dart' show Json;

const voiceNames = {
  'shimmer': '햇살 스타일 · Shimmer',
  'marin': 'Marin',
  'coral': 'Coral',
  'sage': 'Sage',
  'alloy': 'Alloy',
  'ash': 'Ash',
  'ballad': 'Ballad',
  'echo': 'Echo',
  'verse': 'Verse',
  'cedar': 'Cedar',
};

String _clip(String text, int max) =>
    String.fromCharCodes(text.runes.take(max));
final _secret = RegExp(
  r'비밀\s*번호|패스워드|인증\s*번호|일회용\s*코드|password|bearer\s|api[-_ ]?key|access[-_ ]?token|sk-[\w-]{12,}|\b\d{3,4}[- ]\d{4}[- ]\d{4}\b',
  caseSensitive: false,
);
final _salient = RegExp(
  r'기억|결정|확정|정정|앞으로|다음부터|바꿀게|다른 얘기|오늘은 여기|remember|decided|from now on',
  caseSensitive: false,
);

class AgentMemory extends ChangeNotifier {
  AgentMemory(this.prefs, String owner, this.extract)
    : key = 'agent_memory.v1.$owner' {
    _state = jsonDecode(prefs.getString(key) ?? '{}') as Json;
  }
  final SharedPreferences prefs;
  final String key;
  final Future<Json> Function(Json) extract;
  late final Json _state;
  Timer? _timer;
  bool _running = false;
  bool _closed = false;
  bool retryPending = false;
  int _revision = 0;
  String get voice =>
      voiceNames.containsKey(_state['voice']) ? _state['voice'] : 'shimmer';
  String get summary => _state['summary'] ?? '';
  String get instructions => _state['instructions'] ?? '';
  List<Json> get threads => ((_state['threads'] ?? []) as List).cast<Json>();
  int get _through => _state['through'] ?? 0;
  int get _cut => _state['cut'] ?? 0;
  static const idle = Duration(minutes: 5);

  Future<void> _save(Json changes) async {
    final before = Map.of(_state);
    _state.addAll(changes);
    try {
      if (!await prefs.setString(key, jsonEncode(_state))) {
        throw StateError('write');
      }
    } catch (_) {
      _state = before;
      rethrow;
    }
    if (!_closed) notifyListeners();
  }

  Future<void> setVoice(String id) => _save({'voice': id});
  Future<void> setInstructions(String value) =>
      _save({'instructions': _clip(value.trim(), 1200)});
  Future<void> setSummary(String value) {
    if (value.trim() == summary) return Future.value();
    _revision++;
    final edited = DateTime.now().millisecondsSinceEpoch;
    return _save({
      'summary': _clip(value.trim(), 1000),
      'edited': edited,
      'through': edited,
      'cut': edited,
    });
  }

  // Keep an index of the last week. Older topics are recalled only by a match.
  String recall(String query, {DateTime? now}) {
    final since = (now ?? DateTime.now())
        .subtract(const Duration(days: 7))
        .millisecondsSinceEpoch;
    final words = RegExp(
      r'[\p{L}\d]{2,}',
      unicode: true,
    ).allMatches(query.toLowerCase()).map((m) => m[0]!).toSet();
    final ranked = <(int, Json)>[];
    for (final t in threads) {
      if (t['time'] <= (_state['edited'] ?? 0)) continue;
      final topic = (t['topic'] as String).toLowerCase();
      final text = '$topic ${t['decision']} ${t['open']}'.toLowerCase();
      int score = t['time'] >= since ? 1 : 0;
      if (query.toLowerCase().contains(topic)) score += 6;
      for (final word in words) {
        if (text.contains(word)) score += 2;
      }
      if (score > 0) ranked.add((score, t));
    }
    ranked.sort(
      (a, b) => b.$1 != a.$1
          ? b.$1.compareTo(a.$1)
          : (b.$2['time'] as int).compareTo(a.$2['time']),
    );
    return _clip(
      [
        if (summary.isNotEmpty) '요약 · $summary',
        for (final (_, t) in ranked.take(3))
          "${t['topic']} · ${t['decision']} ${t['open']}",
      ].join('\n'),
      2400,
    );
  }

  // Only explicitly marked text exchanges qualify. Old versions mixed
  // microphone transcripts and text in the same chat log.
  Iterable<Json> _visible(List<Json> log) =>
      log.where((m) => m['turn'] != null && m['turn'] > _cut);
  Json request(List<Json> log) {
    final recent = <Json>[];
    int budget = 8300;
    for (final m in _visible(log).toList().reversed) {
      final text = _clip(m['content'], 2800);
      if (text.length > budget || recent.length == 16) break;
      recent.add({'role': m['role'], 'content': text});
      budget -= text.length;
    }
    final context = recall(
      recent
          .where((m) => m['role'] == 'user')
          .take(2)
          .map((m) => m['content'])
          .join(' '),
    );
    return {
      'messages': recent.reversed.toList(),
      'instructions': instructions,
      if (context.isNotEmpty) 'memory': context,
    };
  }

  List<Json> _pending(List<Json> log) {
    final users = <int, String>{};
    final result = <Json>[];
    for (final m in log) {
      final int? id = m['turn'];
      if (id == null || id <= _through) continue;
      if (m['role'] == 'user') {
        users[id] = m['content'];
      } else if (users.containsKey(id)) {
        result.add({
          'id': id,
          'user': users[id],
          'answer': m['external'] == true ? '' : m['content'],
        });
      }
    }
    return result;
  }

  void schedule(List<Json> log) {
    if (_closed || _running) return;
    _timer?.cancel();
    final pending = _pending(log);
    if (pending.isEmpty) return;
    final window = _visible(log).toList();
    final full =
        window.length >= 14 ||
        window.fold<int>(0, (n, m) => n + (m['content'] as String).length) >=
            6400;
    final important = pending.any((t) => _salient.hasMatch(t['user']));
    final wait = DateTime.fromMillisecondsSinceEpoch(
      pending.last['id'],
    ).add(idle).difference(DateTime.now());
    if (full || important || pending.length >= 4 || wait <= Duration.zero) {
      unawaited(_flush(log, pending, full));
    } else {
      _timer = Timer(wait, () => schedule(log));
    }
  }

  Future<void> _flush(List<Json> log, List<Json> pending, bool full) async {
    _running = true;
    final revision = _revision;
    final batch = pending.take(6).toList();
    final exchanges = <Json>[];
    int budget = 8500;
    int last = 0;
    for (final t in batch) {
      final user = _clip(t['user'], 1800);
      final reply = _clip(t['answer'], 900);
      if (budget < user.length + reply.length) break;
      last = t['id'];
      if (_secret.hasMatch(t['user'])) continue;
      budget -= user.length + reply.length;
      exchanges.add({
        'user': user,
        'answer': _secret.hasMatch(reply) ? '' : reply,
      });
    }
    try {
      final result = exchanges.isEmpty
          ? {'summary': summary, 'threads': []}
          : await extract({
              'summary': summary,
              'topics': threads.take(20).map((t) => t['topic']).toList(),
              'exchanges': exchanges,
            });
      if (_closed) return;
      if (revision != _revision) return;
      final merged = List<Json>.of(threads);
      for (final thread in (result['threads'] as List).cast<Json>()) {
        if (_secret.hasMatch(jsonEncode(thread))) continue;
        merged.removeWhere((m) => m['topic'] == thread['topic']);
        merged.insert(0, {
          ...thread,
          'time': DateTime.now().millisecondsSinceEpoch,
        });
      }
      final ids = _visible(
        log,
      ).where((m) => m['role'] == 'user' && m['turn'] <= last).toList();
      final String next = result['summary'];
      retryPending = false;
      await _save({
        'summary': _secret.hasMatch(next) ? summary : next,
        'threads': merged.take(48).toList(),
        'through': last,
        if (full && ids.length > 2) 'cut': ids[ids.length - 3]['turn'],
      });
    } catch (_) {
      retryPending = true;
      if (!_closed) notifyListeners();
    } finally {
      _running = false;
      if (!_closed && !retryPending) schedule(log);
    }
  }

  @override
  void dispose() {
    _closed = true;
    _timer?.cancel();
    super.dispose();
  }
}
