import 'dart:convert';
import 'dart:math';
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'api.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'style.dart';
import 'voice_turns.dart';

String callDuration(int seconds) =>
    '${(seconds ~/ 60).toString().padLeft(2, '0')}:${(seconds % 60).toString().padLeft(2, '0')}';

class CallSession {
  final elapsed = Stopwatch();
  final key =
      'call.${base64UrlEncode(List.generate(18, (_) => _random.nextInt(256)))}';
  static final _random = Random.secure();
  final _speech = VoiceTurns();
  DateTime? _start;
  bool _finished = false;
  bool get connected => _start != null;
  List<Json> get turns => _speech.messages;
  Json get summary => {
    'call': key,
    'time': _start!.millisecondsSinceEpoch,
    'seconds': elapsed.elapsed.inSeconds,
    'count': turns.length,
  };

  void record(Json e) {
    if (_finished) return;
    if (e['type'] == 'session.started') {
      _start ??= DateTime.now();
      elapsed.start();
    } else {
      _speech.add(e);
    }
  }

  void finish() {
    _finished = true;
    elapsed.stop();
  }
}

class CallRow extends StatelessWidget {
  const CallRow(this.entry, {super.key});
  final Json entry;
  static Future<void> open(BuildContext context, Json entry) async {
    try {
      final raw = await Api.storage.read(key: entry['call']);
      if (raw == null) throw StateError('Missing call');
      final turns = (jsonDecode(raw) as List).cast<Json>();
      if (context.mounted) {
        Navigator.push(
          context,
          MaterialPageRoute(builder: (_) => CallDetails(entry, turns)),
        );
      }
    } catch (_) {
      if (context.mounted) toast(context, '통화 기록을 불러오지 못했어요.');
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 12),
    child: Material(
      color: surface,
      borderRadius: BorderRadius.circular(26),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => open(context, entry),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 9, 15, 9),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              const CircleAvatar(
                radius: 17,
                backgroundColor: Color(0xff293e38),
                child: Icon(
                  CupertinoIcons.phone_fill,
                  color: Color(0xff88e3bc),
                  size: 17,
                ),
              ),
              const SizedBox(width: 10),
              const Text('통화 기록', style: bold),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  '${callDuration(entry['seconds'])}  ·  대화 ${entry['count']}개',
                  style: const TextStyle(color: muted, fontSize: 13),
                ),
              ),
              const SizedBox(width: 8),
              const Icon(CupertinoIcons.chevron_right, color: muted, size: 14),
            ],
          ),
        ),
      ),
    ),
  );
}

class CallDetails extends StatelessWidget {
  const CallDetails(this.entry, this.turns, {super.key});
  final Json entry;
  final List<Json> turns;
  @override
  Widget build(BuildContext context) {
    final date = DateTime.fromMillisecondsSinceEpoch(entry['time']);
    return Scaffold(
      appBar: AppBar(title: const Text('통화 기록')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 32),
          children: [
            const Center(child: Ham(size: 62)),
            const SizedBox(height: 10),
            const Center(child: Text('햄치', style: bold)),
            const SizedBox(height: 6),
            Center(
              child: Text(
                '${date.month}월 ${date.day}일  ${TimeOfDay.fromDateTime(date).format(context)}   ·   ${callDuration(entry['seconds'])}',
                style: const TextStyle(color: muted, fontSize: 13),
              ),
            ),
            const SizedBox(height: 16),
            if (turns.isEmpty)
              const Center(
                child: Text('기록된 대화가 없어요.', style: TextStyle(color: muted)),
              ),
            for (final turn in turns)
              message(context, turn['content'], turn['role'] == 'user'),
          ],
        ),
      ),
    );
  }
}

class CallArchive {
  CallArchive(this.prefs, String owner) : key = 'call_history.v1.$owner';
  final SharedPreferences prefs;
  final String key;
  List<Json> get entries =>
      (jsonDecode(prefs.getString(key) ?? '[]') as List).cast<Json>();

  // Only resolve keys referenced by this installation's own archive.
  Future<List<Json>> readTurns(String key) async {
    if (!key.startsWith('call.') || !entries.any((row) => row['call'] == key)) {
      throw StateError('Unknown call');
    }
    final raw = await Api.storage.read(key: key);
    if (raw == null) return const [];
    return (jsonDecode(raw) as List).cast<Json>();
  }

  Future<void> save(CallSession session) async {
    await Api.storage.write(key: session.key, value: jsonEncode(session.turns));
    final rows = [session.summary, ...entries];
    if (!await prefs.setString(key, jsonEncode(rows))) {
      throw StateError('write');
    }
  }
}

class CallList extends StatelessWidget {
  const CallList(this.entries, {super.key});
  final List<Json> entries;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('통화기록')),
    body: entries.isEmpty
        ? const Center(
            child: Text('아직 통화기록이 없어요.', style: TextStyle(color: muted)),
          )
        : ListView.separated(
            padding: const EdgeInsets.all(16),
            itemCount: entries.length,
            separatorBuilder: (_, _) => const SizedBox(height: 8),
            itemBuilder: (context, index) {
              final item = entries[index];
              final date = DateTime.fromMillisecondsSinceEpoch(item['time']);
              return ListTile(
                tileColor: surface,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                ),
                leading: const Icon(
                  CupertinoIcons.phone_fill,
                  color: Color(0xff88e3bc),
                ),
                title: Text(
                  '${date.year}. ${date.month}. ${date.day}.  ${TimeOfDay.fromDateTime(date).format(context)}',
                  style: bold,
                ),
                subtitle: Text(
                  '${callDuration(item['seconds'])}  ·  대화 ${item['count']}개',
                  style: const TextStyle(color: muted),
                ),
                trailing: const Icon(CupertinoIcons.chevron_right, size: 16),
                onTap: () => CallRow.open(context, item),
              );
            },
          ),
  );
}
