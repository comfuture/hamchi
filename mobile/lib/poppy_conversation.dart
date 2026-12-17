part of 'jobs.dart';

const _notice = '햄치도 이 대화를 볼 수 있어요. 대화에 참여해도 주문이나 결제가 승인되지는 않아요.';

class _PoppyConversation extends StatelessWidget {
  const _PoppyConversation(
    this.info, {
    required this.sending,
    required this.send,
    this.retry,
  });
  final Json info;
  final bool sending;
  final ValueChanged<Json> send;
  final VoidCallback? retry;

  Widget entry(BuildContext context, Json item) {
    final author = item['author'];
    final mine = author == 'user' || author == 'agent';
    final label = switch (author) {
      'user' => '나',
      'agent' => '햄치',
      'human' => '기업 상담원',
      _ => '기업 AI',
    };
    return message(
      context,
      item['text'],
      mine,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.bold,
              color: mine ? Colors.white : lilac,
            ),
          ),
          const SizedBox(height: 4),
          SelectableText(
            item['text'],
            style: const TextStyle(color: Colors.white, height: 1.45),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final direct = info['direct'] == true;
    final ended = info['ended'] == true;
    final human = info['responder'] != 'agent';
    final handoff = switch (info['handoff']) {
      'none' => null,
      'accepted' => '상담원 연결됨',
      'unavailable' => '지금은 상담원 연결이 어려워요.',
      _ => '상담원 연결 대기 중',
    };
    final transcript = (info['messages'] as List? ?? []).cast<Json>();
    return Scaffold(
      appBar: AppBar(title: Text(direct ? '직접 대화' : '기업과의 대화')),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              decoration: pill(surface, 18),
              margin: const EdgeInsets.fromLTRB(18, 8, 18, 4),
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(info['domain'], style: bold),
                  const SizedBox(height: 4),
                  if (ended)
                    const Text('대화가 종료됐어요.', style: TextStyle(color: muted))
                  else ...[
                    Text(
                      human ? '현재 응답 · 기업 상담원' : '현재 응답 · 기업 AI',
                      style: const TextStyle(color: lilac),
                    ),
                    if (handoff != null) Text(handoff),
                  ],
                  if (direct) ...[
                    const SizedBox(height: 8),
                    const Text(
                      _notice,
                      style: TextStyle(
                        color: muted,
                        height: 1.45,
                        fontSize: 13,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            Expanded(
              child: Align(
                alignment: Alignment.topCenter,
                child: ListView.builder(
                  padding: const EdgeInsets.fromLTRB(18, 4, 18, 20),
                  shrinkWrap: true,
                  reverse: true,
                  itemCount: transcript.length + 1,
                  itemBuilder: (context, index) {
                    if (index > 0) {
                      return entry(
                        context,
                        transcript[transcript.length - index],
                      );
                    }
                    if (retry != null) {
                      return TextButton(
                        onPressed: retry,
                        child: const Text('기록을 다시 불러오기'),
                      );
                    }
                    return _ConversationActions(
                      info,
                      sending: sending,
                      send: send,
                    );
                  },
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ConversationActions extends StatelessWidget {
  const _ConversationActions(
    this.info, {
    required this.sending,
    required this.send,
  });
  final Json info;
  final bool sending;
  final ValueChanged<Json> send;

  void act(String mode, {String? topic, String? text}) => send({
    'op': 'conversation',
    'mode': mode,
    'topic': ?topic,
    'text': ?text,
  });

  Future<void> ask(BuildContext context, List<String> topics) async {
    final topic = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const ListTile(title: Text('햄치가 대신 물어볼 내용을 선택하세요.', style: bold)),
            for (final item in topics)
              ListTile(
                title: Text(item),
                onTap: () => Navigator.pop(context, item),
              ),
          ],
        ),
      ),
    );
    if (context.mounted && topic != null) act('ask', topic: topic);
  }

  Future<void> close(BuildContext context, bool direct) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(direct ? '직접 대화를 종료할까요?' : '기업과의 대화를 종료할까요?'),
        content: Text(
          direct
              ? '이 직접 대화만 종료해요. 이후 기존 대화로 돌아갈 수 있어요.'
              : '종료하면 이 대화에 이어서 물어볼 수 없어요. 작업 기록은 남아요.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('취소'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('종료'),
          ),
        ],
      ),
    );
    if (context.mounted && confirmed == true) act('close');
  }

  Future<void> compose(BuildContext context, String mode) async {
    final text = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _UserMessage(info['domain'], mode: mode),
    );
    if (!context.mounted || text == null) return;
    if (mode == 'ask') {
      act(mode, topic: text.trim());
    } else {
      act(mode, text: text);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (sending) return const LinearProgressIndicator();
    final direct = info['direct'] == true;
    final ended = info['ended'] == true;
    final freeform = info['freeform'] == true;
    final topics = (info['topics'] as List? ?? []).cast<String>();
    // Older Workers only advertised topics. Never infer participation rights.
    final actions =
        info['actions'] as List? ??
        (direct || info['messages'] != null
            ? const []
            : topics.isEmpty
            ? ['refresh']
            : ['ask', 'close']);
    final reason = info['invitation'];
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!direct && !ended && reason is String)
            Container(
              decoration: pill(surface, 18),
              padding: const EdgeInsets.all(16),
              margin: const EdgeInsets.only(bottom: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('기업이 직접 대화를 요청했어요.', style: bold),
                  const SizedBox(height: 8),
                  if (reason.isNotEmpty) Text(reason),
                  const SizedBox(height: 8),
                  const Text(
                    _notice,
                    style: TextStyle(color: muted, height: 1.45, fontSize: 13),
                  ),
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 10,
                    children: [
                      if (actions.contains('accept'))
                        FilledButton(
                          onPressed: () => act('accept'),
                          child: const Text('초대 수락'),
                        ),
                      if (actions.contains('decline'))
                        OutlinedButton(
                          onPressed: () => act('decline'),
                          child: const Text('초대 거절'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              if (!ended) ...[
                if (actions.contains('speak'))
                  FilledButton(
                    onPressed: () => compose(context, 'speak'),
                    child: const Text('내 말 보내기'),
                  ),
                if (!direct &&
                    actions.contains('ask') &&
                    (freeform || topics.isNotEmpty))
                  OutlinedButton(
                    onPressed: () => freeform
                        ? compose(context, 'ask')
                        : ask(context, topics),
                    child: const Text('이어서 묻기'),
                  ),
                if (!direct && actions.contains('direct'))
                  OutlinedButton(
                    onPressed: () => compose(context, 'direct'),
                    child: const Text('직접 대화 시작'),
                  ),
                if (actions.contains('handoff'))
                  OutlinedButton(
                    onPressed: () => act('handoff'),
                    child: const Text('상담원 연결 요청'),
                  ),
                if (actions.contains('cancel-handoff'))
                  OutlinedButton(
                    onPressed: () => act('cancel-handoff'),
                    child: const Text('상담원 요청 취소'),
                  ),
              ],
              if (actions.contains('refresh'))
                TextButton(
                  onPressed: () => act('refresh'),
                  child: Text(direct && ended ? '기존 대화로 돌아가기' : '기업 답변 다시 확인'),
                ),
              if (!ended && actions.contains('close'))
                TextButton(
                  onPressed: () => close(context, direct),
                  child: Text(direct ? '직접 대화 종료' : '대화 종료'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _UserMessage extends StatefulWidget {
  const _UserMessage(this.domain, {required this.mode});
  final String domain;
  final String mode;
  bool get startDirect => mode == 'direct';
  bool get asking => mode == 'ask';

  @override
  State<_UserMessage> createState() => _UserMessageState();
}

class _UserMessageState extends State<_UserMessage> {
  String draft = '';
  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        20,
        24,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 16,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(widget.domain, style: bold),
          const SizedBox(height: 8),
          Text(
            widget.asking
                ? '햄치가 기업에 맞게 질문하고 필요한 내용을 더 물어봐요. 공개 정보만 문의해 주세요.'
                : widget.startDirect
                ? '입력한 내용을 새 직접 대화로 그대로 보내요. 기업은 기존 대화도 볼 수 있어요.'
                : '입력한 내용을 이 대화에만 그대로 보내요.',
          ),
          const SizedBox(height: 8),
          if (!widget.asking)
            const Text(
              _notice,
              style: TextStyle(color: muted, height: 1.45, fontSize: 13),
            ),
          const SizedBox(height: 16),
          TextField(
            autofocus: true,
            minLines: 2,
            maxLines: 5,
            autocorrect: false,
            enableSuggestions: false,
            smartQuotesType: SmartQuotesType.disabled,
            smartDashesType: SmartDashesType.disabled,
            decoration: InputDecoration(
              border: const OutlineInputBorder(),
              hintText: widget.asking ? '햄치가 대신 물어볼 내용' : '기업에 보낼 내용',
              counterText: '${draft.length} / 2000',
              errorText: draft.length > 2000 ? '2,000자 이내로 입력해 주세요.' : null,
            ),
            onChanged: (value) => setState(() => draft = value),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: draft.trim().isEmpty || draft.length > 2000
                ? null
                : () => Navigator.pop(context, draft),
            child: Text(
              widget.asking
                  ? '햄치에게 맡기기'
                  : widget.startDirect
                  ? '보내고 직접 대화 시작'
                  : '그대로 보내기',
            ),
          ),
        ],
      ),
    ),
  );
}
