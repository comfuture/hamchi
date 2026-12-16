import 'dart:convert';
import 'dart:math';
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'api.dart';
import 'style.dart';

String callDuration(int seconds) =>
    '${(seconds ~/ 60).toString().padLeft(2, '0')}:${(seconds % 60).toString().padLeft(2, '0')}';

class CallSession {
  final elapsed = Stopwatch();
  final key =
      'call.${base64UrlEncode(List.generate(18, (_) => _random.nextInt(256)))}';
  static final _random = Random.secure();
  final _items = <String, Json>{};
  DateTime? _start;
  bool _finished = false;
  bool get connected => _start != null;
  List<Json> get turns => _items.values
      .where((m) => (m['content'] as String).trim().isNotEmpty)
      .toList();
  Json get summary => {
    'call': key,
    'time': _start!.millisecondsSinceEpoch,
    'seconds': elapsed.elapsed.inSeconds,
    'count': turns.length,
  };

  // Transcription can finish after the assistant has already replied.
  // Reserve each item's position as soon as speech starts.
  void record(Json e) {
    if (_finished) return;
    final type = e['type'];
    if (type == 'session.created') {
      _start ??= DateTime.now();
      elapsed.start();
      return;
    }
    final id = e['item_id'] ?? e['item']?['id'];
    if (id is! String) return;
    String? role;
    switch (type) {
      case 'conversation.item.added':
      case 'conversation.item.created':
        role = e['item']['role'];
      case 'input_audio_buffer.speech_started':
      case 'input_audio_buffer.committed':
      case 'conversation.item.input_audio_transcription.delta':
      case 'conversation.item.input_audio_transcription.completed':
        role = 'user';
      case 'response.output_audio_transcript.delta':
      case 'response.output_audio_transcript.done':
        role = 'assistant';
    }
    if (role != 'user' && role != 'assistant') return;
    final turn = _items.putIfAbsent(id, () => {'role': role, 'content': ''});
    if (e['delta'] is String) turn['content'] += e['delta'];
    if (e['transcript'] is String) turn['content'] = e['transcript'];
  }

  void finish() {
    _finished = true;
    elapsed.stop();
  }
}

class CallRow extends StatelessWidget {
  const CallRow(this.entry, {super.key});
  final Json entry;
  Future<void> open(BuildContext context) async {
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
        onTap: () => open(context),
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
