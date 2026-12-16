part of 'browser.dart';

/// Transient UI only. Never insert values or form drafts into chat or memory.
class CredentialCard extends StatefulWidget {
  const CredentialCard(this.remote, {super.key});
  final Remote remote;
  @override
  State<CredentialCard> createState() => _CredentialCardState();
}

class _CredentialCardState extends State<CredentialCard> {
  final username = TextEditingController(), secret = TextEditingController();
  String? saved;
  bool invalid = false;
  @override
  void dispose() {
    username.dispose();
    secret.dispose();
    super.dispose();
  }

  void clear() {
    FocusScope.of(context).unfocus();
    username.clear();
    secret.clear();
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.remote;
    final p = r.credential;
    if (p == null || r.ended) return const SizedBox.shrink();
    final login = p['kind'] == 'login';
    final token = p['kind'] == 'token';
    final action = p['submit'] == true ? (token ? '연결 요청' : '로그인 요청') : '입력';
    final choices = p['choices'] as List;
    void apply() {
      if (saved == null &&
          (secret.text.isEmpty || (login && username.text.trim().isEmpty))) {
        setState(() => invalid = true);
        return;
      }
      final data = <String, dynamic>{
        if (saved != null)
          'saved': saved
        else ...{
          if (login) 'username': username.text.trim(),
          'secret': secret.text,
        },
      };
      clear();
      setState(() => invalid = false);
      r.answer(p, data);
    }

    Widget field(
      String name,
      TextEditingController controller, {
      bool hidden = false,
    }) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: TextField(
        controller: controller,
        enabled: !r.applying,
        obscureText: hidden,
        keyboardType: hidden
            ? TextInputType.visiblePassword
            : TextInputType.emailAddress,
        maxLength: hidden ? 8192 : 320,
        enableSuggestions: false,
        autocorrect: false,
        enableIMEPersonalizedLearning: false,
        smartQuotesType: SmartQuotesType.disabled,
        smartDashesType: SmartDashesType.disabled,
        textInputAction: hidden ? TextInputAction.done : TextInputAction.next,
        decoration: InputDecoration(
          filled: true,
          fillColor: bg,
          counterText: '',
          hintText: name,
          prefixIcon: Icon(
            hidden ? Icons.key_rounded : Icons.person_outline_rounded,
            size: 20,
            color: muted,
          ),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: BorderSide.none,
          ),
        ),
      ),
    );

    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(16),
      decoration: pill(
        surface,
        21,
      ).copyWith(border: Border.all(color: const Color(0xff423b5e))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.lock_outline_rounded, color: lilac, size: 20),
              const SizedBox(width: 7),
              Expanded(
                child: Text(token ? '키 · 토큰 보안 입력' : '로그인 보안 입력', style: bold),
              ),
              const Text(
                'Cloud Vault',
                style: TextStyle(fontSize: 12, color: lilac),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            p['origin'],
            textDirection: TextDirection.ltr,
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 5),
          const Text(
            '주소를 확인해 주세요. 입력값은 채팅에 남지 않으며 이 사이트에서만 사용해요.',
            style: TextStyle(fontSize: 13, height: 1.45, color: muted),
          ),
          const SizedBox(height: 14),
          if (choices.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(
                spacing: 6,
                children: [
                  for (final choice in [null, ...choices])
                    ChoiceChip(
                      label: Text(
                        choice?['label'] ?? '새로 입력',
                        overflow: TextOverflow.ellipsis,
                      ),
                      selected: saved == choice?['id'],
                      onSelected: r.applying
                          ? null
                          : (_) {
                              clear();
                              setState(() {
                                saved = choice?['id'];
                                invalid = false;
                              });
                            },
                    ),
                ],
              ),
            ),
          if (saved == null) ...[
            if (login) field('아이디 또는 이메일', username),
            field(token ? 'API 키 또는 토큰' : '비밀번호', secret, hidden: true),
          ],
          if (invalid || r.outcome.isNotEmpty)
            Text(
              invalid ? '입력칸을 모두 채워 주세요.' : r.outcome,
              style: const TextStyle(fontSize: 13, color: lilac),
            ),
          Row(
            children: [
              TextButton(
                onPressed: r.applying
                    ? null
                    : () {
                        clear();
                        r.answer(p, {'op': 'dismissCredential'});
                      },
                child: const Text('취소'),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: FilledButton(
                  onPressed: r.applying ? null : apply,
                  style: FilledButton.styleFrom(
                    backgroundColor: purple,
                    foregroundColor: Colors.white,
                  ),
                  child: Text(
                    r.applying
                        ? '처리 중…'
                        : saved == null
                        ? '금고에 저장 후 $action'
                        : '저장한 값으로 $action',
                    textAlign: TextAlign.center,
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class BrowserHistory extends StatelessWidget {
  const BrowserHistory(this.tabs, {super.key});
  final BrowserTabs tabs;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: tabs,
    builder: (_, _) {
      final r = tabs.active;
      if (r == null) return const SizedBox.shrink();
      return ListenableBuilder(
        listenable: r,
        builder: (_, _) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            BrowserActivity(r, key: ObjectKey(r)),
            if (r.credential != null)
              CredentialCard(r, key: ValueKey(r.credential!['id']))
            else if (r.outcome.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  r.outcome,
                  style: const TextStyle(color: lilac, fontSize: 13),
                ),
              ),
          ],
        ),
      );
    },
  );
}
