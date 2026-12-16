import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'api.dart' show Json;
import 'call_history.dart' show CallArchive;

const voiceNames = {
  'noeul': '햇살 스타일 · Noeul',
  'gleam': 'Gleam',
  'meridian': 'Meridian',
  'halo': 'Halo',
  'vesper': 'Vesper',
  'harema': 'Harema',
  'shida': 'Shida',
  'pearl': 'Pearl',
  'ripple': 'Ripple',
  'willow': 'Willow',
};

String _clip(String text, int max) =>
    String.fromCharCodes(text.runes.take(max));
final _secret = RegExp(
  r'비밀\s*번호|패스워드|인증\s*번호|일회용\s*코드|password|bearer\s|api[-_ ]?key|access[-_ ]?token|sk-[\w-]{12,}|\b\d{3,4}[- ]\d{4}[- ]\d{4}\b',
  caseSensitive: false,
);

class AgentMemory extends ChangeNotifier {
  AgentMemory(this.prefs, String owner, this.extract)
    : _archive = CallArchive(prefs, owner),
      key = 'agent_memory.v1.$owner' {
    _state = jsonDecode(prefs.getString(key) ?? '{}') as Json;
  }
  final SharedPreferences prefs;
  final CallArchive _archive;
  final String key;
  final Future<Json> Function(Json) extract;
  late final Json _state;
  Timer? _timer;
  static const tokenLimit = 258000;
  Future<void>? _running;
  late final _window =
      (jsonDecode(prefs.getString('$key.window') ?? '[]') as List).cast<Json>();
  bool _closed = false;
  bool retryPending = false;
  int _revision = 0;
  final _goals = <String, Json>{};
  List<String> get _summarized =>
      ((_state['summarizedJobs'] ?? []) as List).cast<String>();
  String get voice =>
      voiceNames.containsKey(_state['voice']) ? _state['voice'] : 'noeul';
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
    _goals.clear();
    final edited = DateTime.now().millisecondsSinceEpoch;
    return _save({
      'summary': _clip(value.trim(), 1000),
      'edited': edited,
      'through': edited,
      'cut': edited,
    }).then((_) => _prune());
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

  // The scrollback is bounded separately. Only completed, marked text turns
  // enter this per-install window. Old voice transcripts have no turn ID.
  Future<void> _prune() async {
    _window.removeWhere((m) => m['turn'] <= _cut);
    await prefs.setString('$key.window', jsonEncode(_window));
  }

  List<Json> _combined(List<Json> log) {
    final last = _window.isEmpty ? _cut : _window.last['turn'] as int;
    return [
      ..._window.where((m) => m['turn'] > _cut),
      ...log.where(
        (m) => m['turn'] != null && m['turn'] > last && m['turn'] > _cut,
      ),
    ];
  }

  Json request(List<Json> log) {
    final recent = _combined(log);
    final context = recall(
      recent.reversed
          .where((m) => m['role'] == 'user')
          .take(2)
          .map((m) => m['content'])
          .join(' '),
    );
    return {
      'messages': [
        for (final m in recent) {'role': m['role'], 'content': m['content']},
      ],
      'instructions': instructions,
      if (context.isNotEmpty) 'memory': context,
    };
  }

  // Check elapsed wall time again after a suspended app resumes. Don't start
  // an idle compaction while a request is in flight.
  Future<void> beforeTurn() async {
    _timer?.cancel();
    await _running;
    if (_wait() case final wait? when wait <= Duration.zero) await _compact();
  }

  Duration _due(Json last) {
    if ((last['tokens'] ?? 0) >= tokenLimit) return Duration.zero;
    return DateTime.fromMillisecondsSinceEpoch(
      last['time'] ?? last['turn'],
    ).add(idle).difference(DateTime.now());
  }

  List<Json> get _pendingCalls {
    final after = _state['callsThrough'] ?? _state['edited'] ?? 0;
    return _archive.entries.reversed
        .where(
          (row) => row['time'] > after && row['time'] > (_state['edited'] ?? 0),
        )
        .take(8)
        .toList();
  }

  Future<void> _includeCall(Json entry, List<Json> exchanges) async {
    Json? current;
    for (final turn in await _archive.readTurns(entry['call'])) {
      final content = (turn['content'] as String?)?.trim() ?? '';
      if (content.isEmpty) continue;
      if (_secret.hasMatch(content) ||
          RegExp(r'(?<![0-9])[0-9]{6,8}(?![0-9])').hasMatch(content)) {
        current = null;
        continue;
      }
      if (turn['role'] == 'user') {
        current = {'user': content, 'answer': '', 'voice': true};
        exchanges.add(current);
      } else if (turn['role'] == 'assistant' && current != null) {
        current['answer'] = '${current['answer']}\n$content'.trim();
      }
    }
  }

  Duration? _wait() {
    final calls = _pendingCalls;
    if (_goals.isEmpty && _window.isEmpty && calls.isEmpty) return null;
    if (_window.isNotEmpty && (_window.last['tokens'] ?? 0) >= tokenLimit) {
      return Duration.zero;
    }
    final latest =
        [
          if (_window.isNotEmpty) _window.last,
          ..._goals.values,
          if (calls.isNotEmpty)
            <String, dynamic>{
              'time': calls.last['time'] + (calls.last['seconds'] ?? 0) * 1000,
            },
        ].reduce(
          (a, b) => (a['time'] ?? a['turn']) > (b['time'] ?? b['turn']) ? a : b,
        );
    return _due(latest);
  }

  // Job cards do not participate in ordinary turn history. Collect only the
  // original chat request, never tool output, transcripts or browser content.
  void _collectGoals(List<Json> log) {
    final done = _summarized.toSet();
    for (var i = 1; i < log.length; i++) {
      final card = log[i], user = log[i - 1];
      final id = card['job'];
      if (id is! String ||
          card['answer'] == null ||
          card['fromCall'] == true ||
          done.contains(id) ||
          user['role'] != 'user' ||
          user['turn'] != null ||
          (card['time'] ?? 0) <= (_state['edited'] ?? 0)) {
        continue;
      }
      final goal = user['content'] as String?;
      if (goal == null || _secret.hasMatch(goal)) continue;
      _goals[id] = {
        'time': card['answeredAt'] ?? card['time'],
        'user': _clip(goal, 2800),
      };
    }
  }

  void schedule(List<Json> log) {
    if (_closed) return;
    _timer?.cancel();
    final last = _window.isEmpty ? _cut : _window.last['turn'] as int;
    Json? user;
    for (final m in log) {
      final int? id = m['turn'];
      if (id == null || id <= last || id <= _cut) continue;
      if (m['role'] == 'user') {
        user = m;
      } else if (m['role'] == 'assistant' && user?['turn'] == id) {
        for (final item in [user!, m]) {
          _window.add({
            'turn': id,
            'role': item['role'],
            'content': item['content'],
            'time': ?item['time'],
            'tokens': ?item['tokens'],
            'external': ?item['external'],
          });
        }
        user = null;
      }
    }
    _collectGoals(log);
    if (_window.isNotEmpty && _window.last['turn'] != last) unawaited(_prune());
    final wait = _wait();
    if (wait == null) return;
    if (wait <= Duration.zero) {
      unawaited(_compact());
    } else {
      _timer = Timer(wait, _compact);
    }
  }

  Future<void> _compact() =>
      _running ??= _flush().whenComplete(() => _running = null);

  Future<void> _flush() async {
    final calls = _pendingCalls;
    if (_closed || (_window.isEmpty && _goals.isEmpty && calls.isEmpty)) return;
    final revision = _revision;
    final goals = Map.of(_goals);
    final int last = _window.isEmpty ? _cut : _window.last['turn'];
    final exchanges = <Json>[];
    for (int i = 0; i + 1 < _window.length; i += 2) {
      final user = _window[i], reply = _window[i + 1];
      if (user['turn'] <= _through || _secret.hasMatch(user['content'])) {
        continue;
      }
      exchanges.add({
        'user': user['content'],
        'answer':
            reply['external'] == true || _secret.hasMatch(reply['content'])
            ? ''
            : reply['content'],
      });
    }
    try {
      for (final goal in goals.values.map((m) => m['user']).toSet()) {
        exchanges.add({'user': goal, 'answer': '', 'task': true});
      }
      for (final call in calls) {
        await _includeCall(call, exchanges);
      }
      if (_closed || revision != _revision) return;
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
      final String next = result['summary'];
      retryPending = false;
      await _save({
        'summary': _secret.hasMatch(next) ? summary : next,
        'threads': merged.take(48).toList(),
        if (goals.isNotEmpty)
          'summarizedJobs': [...goals.keys, ..._summarized].take(80).toList(),
        if (calls.isNotEmpty) 'callsThrough': calls.last['time'],
        'through': last,
        'cut': last,
      });
      _goals.removeWhere((id, _) => goals.containsKey(id));
      await _prune();
      if (!_closed && _pendingCalls.isNotEmpty) {
        _timer?.cancel();
        final wait = _wait()!;
        _timer = Timer(wait.isNegative ? Duration.zero : wait, _compact);
      }
    } catch (_) {
      retryPending = true;
      if (!_closed) notifyListeners();
    }
  }

  @override
  void dispose() {
    _closed = true;
    _timer?.cancel();
    super.dispose();
  }
}
