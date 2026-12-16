import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'agent_memory.dart';
import 'call_history.dart';
import 'style.dart';
import 'task_notifications.dart';

class SettingsPage extends StatelessWidget {
  const SettingsPage(
    this.memory,
    this.archive, {
    this.notifications,
    super.key,
  });
  final TaskNotifications? notifications;
  final AgentMemory memory;
  final CallArchive archive;
  @override
  Widget build(BuildContext context) {
    void open(Widget child) =>
        Navigator.push(context, MaterialPageRoute(builder: (_) => child));
    Widget row(IconData icon, String label, String detail, VoidCallback tap) =>
        ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 17,
            vertical: 6,
          ),
          leading: Icon(icon, color: lilac, size: 23),
          title: Text(label, style: bold),
          subtitle: Text(
            detail,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(color: muted, height: 1.4, fontSize: 13),
          ),
          trailing: const Icon(
            CupertinoIcons.chevron_right,
            size: 15,
            color: muted,
          ),
          onTap: tap,
        );
    Widget group(String title, List<Widget> items) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 25, 12, 9),
          child: Text(
            title,
            style: const TextStyle(
              color: lilac,
              fontWeight: FontWeight.w600,
              fontSize: 13,
            ),
          ),
        ),
        Material(
          color: surface,
          borderRadius: BorderRadius.circular(22),
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              for (final (i, item) in items.indexed) ...[
                if (i > 0)
                  const Divider(height: 1, indent: 58, color: Colors.white10),
                item,
              ],
            ],
          ),
        ),
      ],
    );
    return Scaffold(
      appBar: AppBar(title: const Text('설정')),
      body: SafeArea(
        child: ListenableBuilder(
          listenable: memory,
          builder: (_, _) {
            final calls = archive.entries;
            return ListView(
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
              children: [
                const Center(child: Ham(size: 74)),
                const SizedBox(height: 10),
                const Center(
                  child: Text(
                    '햄치',
                    style: TextStyle(fontWeight: FontWeight.w700, fontSize: 19),
                  ),
                ),
                group('대화', [
                  row(
                    CupertinoIcons.bubble_left_bubble_right,
                    '에이전트 지침',
                    memory.instructions.isEmpty
                        ? '햄치의 말투와 답변 방식을 정해요.'
                        : memory.instructions,
                    () => open(EditPreference(memory, summary: false)),
                  ),
                  row(
                    CupertinoIcons.book,
                    '메모리 요약',
                    memory.summary.isEmpty
                        ? '대화에서 기억할 내용을 확인하고 편집해요.'
                        : memory.summary,
                    () => open(EditPreference(memory, summary: true)),
                  ),
                ]),
                if (notifications case final notices?)
                  group('알림', [
                    ListenableBuilder(
                      listenable: notices,
                      builder: (_, _) => SwitchListTile.adaptive(
                        contentPadding: const EdgeInsets.fromLTRB(17, 6, 12, 6),
                        secondary: const Icon(
                          Icons.notifications_none_rounded,
                          color: lilac,
                        ),
                        title: const Text('작업 알림', style: bold),
                        subtitle: Text(
                          notices.error ??
                              (notices.busy
                                  ? '알림 설정을 확인하고 있어요.'
                                  : '백그라운드 작업의 완료와 실패를 알려 드려요.'),
                          style: const TextStyle(
                            color: muted,
                            height: 1.4,
                            fontSize: 13,
                          ),
                        ),
                        activeThumbColor: lilac,
                        value: notices.enabled,
                        onChanged: notices.busy ? null : notices.setEnabled,
                      ),
                    ),
                  ]),
                group('전화', [
                  row(
                    CupertinoIcons.waveform,
                    '통화 음성',
                    voiceNames[memory.voice]!,
                    () => open(VoicePicker(memory)),
                  ),
                  row(
                    CupertinoIcons.phone,
                    '통화기록',
                    calls.isEmpty ? '아직 통화기록이 없어요.' : '통화 ${calls.length}건',
                    () => open(CallList(calls)),
                  ),
                ]),
              ],
            );
          },
        ),
      ),
    );
  }
}

class VoicePicker extends StatelessWidget {
  const VoicePicker(this.memory, {super.key});
  final AgentMemory memory;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('통화 음성')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: memory,
        builder: (_, _) => ListView(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 30),
          children: [
            const Padding(
              padding: EdgeInsets.only(left: 8, bottom: 18),
              child: Text(
                '선택한 목소리는 다음 통화부터 들을 수 있어요.',
                style: TextStyle(color: muted),
              ),
            ),
            for (final (i, voice) in voiceNames.entries.indexed)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Material(
                  color: memory.voice == voice.key
                      ? const Color(0xff302946)
                      : surface,
                  borderRadius: BorderRadius.circular(18),
                  clipBehavior: Clip.antiAlias,
                  child: ListTile(
                    leading: Icon(
                      i == 0
                          ? CupertinoIcons.sun_max_fill
                          : CupertinoIcons.waveform,
                      color: i == 0 ? const Color(0xffffca71) : lilac,
                    ),
                    title: Text(voice.value, style: bold),
                    subtitle: i == 0
                        ? const Text(
                            '기본 · 밝고 다정한 한국어 말투',
                            style: TextStyle(
                              color: Colors.white70,
                              fontSize: 13,
                            ),
                          )
                        : null,
                    selected: voice.key == memory.voice,
                    selectedColor: Colors.white,
                    trailing: memory.voice == voice.key
                        ? const Icon(
                            CupertinoIcons.check_mark_circled_solid,
                            color: lilac,
                          )
                        : null,
                    onTap: () async {
                      try {
                        await memory.setVoice(voice.key);
                      } catch (_) {
                        if (context.mounted) toast(context, '음성을 저장하지 못했어요.');
                      }
                    },
                  ),
                ),
              ),
          ],
        ),
      ),
    ),
  );
}

class EditPreference extends StatefulWidget {
  const EditPreference(this.memory, {required this.summary, super.key});
  final AgentMemory memory;
  final bool summary;
  @override
  State<EditPreference> createState() => _EditPreferenceState();
}

class _EditPreferenceState extends State<EditPreference> {
  AgentMemory get memory => widget.memory;
  String get current => widget.summary ? memory.summary : memory.instructions;
  late String original = current;
  late final input = TextEditingController(text: original);
  @override
  void initState() {
    super.initState();
    memory.addListener(refresh);
  }

  void refresh() {
    if (input.text == original) {
      original = current;
      input.text = original;
    }
    setState(() {});
  }

  @override
  void dispose() {
    memory.removeListener(refresh);
    input.dispose();
    super.dispose();
  }

  Future<void> save() async {
    try {
      if (widget.summary) {
        await memory.setSummary(input.text);
      } else {
        await memory.setInstructions(input.text);
      }
      if (mounted) Navigator.pop(context);
    } catch (_) {
      if (mounted) toast(context, '저장하지 못했어요. 다시 시도해 주세요.');
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.summary ? '메모리 요약' : '에이전트 지침'),
      actions: [
        Padding(
          padding: const EdgeInsets.only(right: 12),
          child: Center(
            child: PlatformSurface(
              child: TextButton(
                onPressed: save,
                child: const Text(
                  '저장',
                  style: TextStyle(color: lilac, fontWeight: FontWeight.w700),
                ),
              ),
            ),
          ),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 40),
        children: [
          Text(
            widget.summary
                ? '햄치가 채팅과 완료된 작업, 통화 전사에서 중요한 내용을 요약해요. 직접 수정한 요약은 다음 대화와 통화부터 우선해요.'
                : '원하는 말투와 답변 방식을 적어 주세요. 다음 메시지와 새 통화부터 적용돼요.',
            style: const TextStyle(color: muted, height: 1.55),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: input,
            minLines: 6,
            maxLines: null,
            maxLength: widget.summary ? 1000 : 1200,
            style: const TextStyle(height: 1.55),
            decoration: InputDecoration(
              filled: true,
              fillColor: surface,
              border: OutlineInputBorder(
                borderSide: BorderSide.none,
                borderRadius: BorderRadius.circular(20),
              ),
              hintText: widget.summary
                  ? '예) 주말에는 산책을 좋아해요.'
                  : '예) 다정한 존댓말로 짧게 답해 줘.',
              contentPadding: const EdgeInsets.all(18),
            ),
          ),
          if (widget.summary) ...[
            if (memory.retryPending)
              const Text(
                '정리를 마치지 못했어요. 다음 대화 때 다시 시도할게요.',
                style: TextStyle(color: muted),
              ),
            const SizedBox(height: 20),
            const Text('주제별 기록', style: bold),
            const SizedBox(height: 8),
            const Text(
              '이 기기에서 자동으로 정리해요. 요약만 편집할 수 있어요.',
              style: TextStyle(color: muted, fontSize: 13, height: 1.5),
            ),
            for (final t in memory.threads)
              Container(
                decoration: pill(surface, 19),
                margin: const EdgeInsets.only(top: 14),
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      t['topic'],
                      style: const TextStyle(
                        color: lilac,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (t['decision'] != '')
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Text(
                          t['decision'],
                          style: const TextStyle(height: 1.5),
                        ),
                      ),
                    if (t['open'] != '')
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Text(
                          '다음 단계 · ${t['open']}',
                          style: const TextStyle(color: muted, height: 1.5),
                        ),
                      ),
                  ],
                ),
              ),
          ],
        ],
      ),
    ),
  );
}
