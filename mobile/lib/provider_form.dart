part of 'connections.dart';

String _searchStatus(Json result) {
  final searches = result['searches'] as List?;
  if (searches == null) return '서비스가 정상 응답했어요.';
  return searches.isEmpty
      ? '연결됐어요. 지금은 Trip.com 검색이 일시 중단된 상태예요.'
      : '연결됐어요. ${searches.join(' · ')} 검색을 사용할 수 있어요.';
}

Future<bool> showProviderForm(
  BuildContext context,
  Api api,
  Json provider,
) async {
  if (provider['mcp'] != null) {
    try {
      final result = await api.post('/connections', {
        'op': 'save',
        'provider': provider['id'],
        'kind': 'mcp',
      });
      if (context.mounted) toast(context, _searchStatus(result));
      return true;
    } catch (_) {
      if (context.mounted) toast(context, '서비스에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
      return false;
    }
  }
  final result = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    backgroundColor: surface,
    builder: (_) => _ProviderForm(api, provider),
  );
  if (result == true && context.mounted) toast(context, '커넥터에 저장했어요.');
  return result == true;
}

class _ProviderForm extends StatefulWidget {
  const _ProviderForm(this.api, this.provider);
  final Api api;
  final Json provider;
  @override
  State<_ProviderForm> createState() => _ProviderFormState();
}

class _ProviderFormState extends State<_ProviderForm> {
  Json get provider => widget.provider;
  late final methods = <Json>[
    ...((provider['methods'] as List?) ?? []).cast<Json>(),
    if (provider['endpoint'] != null) {'id': 'token', 'label': '액세스 토큰'},
  ];
  final user = TextEditingController(), password = TextEditingController();
  int selected = 0;
  bool saving = false;
  String? error;
  Json get method => methods[selected];
  bool get token => method['id'] == 'token';
  bool get needsPassword => method['password'] == true;
  @override
  void dispose() {
    user.dispose();
    password.dispose();
    super.dispose();
  }

  void change(int i) {
    if (selected == i || saving) return;
    FocusScope.of(context).unfocus();
    user.clear();
    password.clear();
    setState(() {
      selected = i;
      error = null;
    });
  }

  Future<void> save() async {
    if (saving || methods.isEmpty) return;
    final account = user.text.trim();
    final format = method['format'];
    if (!token &&
        (account.isEmpty ||
            format == 'email' &&
                !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(account) ||
            format == 'tel' &&
                !RegExp(
                  r'^\+?\d{7,15}$',
                ).hasMatch(account.replaceAll(RegExp(r'[ -]'), '')) ||
            format == 'number' &&
                !RegExp(
                  r'^\d{4,24}$',
                ).hasMatch(account.replaceAll(RegExp(r'[ -]'), '')))) {
      setState(() => error = "${method['label']} 입력 내용을 확인해 주세요.");
      return;
    }
    if ((token || needsPassword) && password.text.trim().isEmpty) {
      setState(() => error = token ? '토큰을 입력해 주세요.' : '비밀번호를 입력해 주세요.');
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.api.post('/connections', {
        'op': 'save',
        'provider': provider['id'],
        if (token) ...{
          'kind': 'api',
          'label': provider['label'],
          'endpoint': provider['endpoint'],
          'verify': true,
          'secret': password.text.trim(),
        } else ...{
          'kind': 'login',
          'method': method['id'],
          'username': account,
          if (needsPassword) 'secret': password.text,
        },
      });
      if (mounted) {
        user.clear();
        password.clear();
        Navigator.pop(context, true);
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          saving = false;
          error = token
              ? '토큰과 서비스 권한을 확인해 주세요.'
              : '저장하지 못했어요. 입력값과 연결을 확인해 주세요.';
        });
      }
    }
  }

  Widget field(bool hidden) {
    final label = hidden
        ? (token ? 'Bearer 토큰' : '비밀번호')
        : method['label'] as String;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: TextField(
        key: ValueKey("${method['id']}-$hidden"),
        controller: hidden ? password : user,
        enabled: !saving,
        keyboardType: hidden
            ? TextInputType.visiblePassword
            : switch (method['format']) {
                'email' => TextInputType.emailAddress,
                'tel' => TextInputType.phone,
                'number' => TextInputType.number,
                _ => TextInputType.text,
              },
        textInputAction: hidden || !needsPassword
            ? TextInputAction.done
            : TextInputAction.next,
        obscureText: hidden,
        enableSuggestions: false,
        autocorrect: false,
        enableIMEPersonalizedLearning: false,
        smartDashesType: SmartDashesType.disabled,
        smartQuotesType: SmartQuotesType.disabled,
        maxLength: hidden ? 8192 : 320,
        decoration: InputDecoration(
          counterText: '',
          hintText: label,
          prefixIcon: Icon(
            hidden ? Icons.key_rounded : Icons.person_outline_rounded,
            color: muted,
            size: 20,
          ),
          filled: true,
          fillColor: bg,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: BorderSide.none,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final host = Uri.parse(
      methods.isNotEmpty && token
          ? provider['endpoint']
          : provider['login'] ?? provider['web'],
    ).host;
    const caption = TextStyle(fontSize: 13, color: muted, height: 1.5);
    return AnimatedPadding(
      duration: const Duration(milliseconds: 160),
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(22, 0, 22, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.lock_outline_rounded,
                    color: lilac,
                    size: 22,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      "${provider['label']} 연결",
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 20,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(host, style: caption),
              const SizedBox(height: 14),
              if (methods.isEmpty)
                Text(
                  provider['note'] ?? '현재 저장할 수 있는 로그인 방식이 없어요.',
                  style: caption,
                )
              else ...[
                if (methods.length > 1)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      children: [
                        for (final (i, m) in methods.indexed)
                          ChoiceChip(
                            showCheckmark: false,
                            label: Text(m['label']),
                            selected: i == selected,
                            onSelected: saving ? null : (_) => change(i),
                          ),
                      ],
                    ),
                  ),
                if (!token) field(false),
                if (token || needsPassword) field(true),
                if (token) ...[
                  Text(
                    "${provider['token']} 토큰을 $host에 보내 확인한 뒤 금고에 저장해요.",
                    style: caption,
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      onPressed: () async {
                        try {
                          if (await launchUrl(
                            Uri.parse(provider['help']),
                            mode: LaunchMode.externalApplication,
                          )) {
                            return;
                          }
                        } catch (_) {}
                        if (context.mounted) toast(context, '발급 안내를 열 수 없어요.');
                      },
                      icon: const Icon(Icons.open_in_new, size: 16),
                      label: const Text('발급 안내'),
                    ),
                  ),
                ] else ...[
                  if (provider['note'] != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 5),
                      child: Text(provider['note'], style: caption),
                    ),
                  Text(
                    needsPassword
                        ? '채팅에 남지 않아요. 같은 방식으로 저장하면 기존 정보를 교체해요. 로그인과 추가 인증은 사이트에서 진행해 주세요.'
                        : "${method['label']}만 저장해요. 일회용 인증번호는 사이트에서 직접 입력해 주세요.",
                    style: caption,
                  ),
                ],
                if (error != null)
                  Text(
                    error!,
                    style: const TextStyle(color: Colors.orangeAccent),
                  ),
                const SizedBox(height: 16),
                FilledButton.icon(
                  onPressed: saving ? null : save,
                  icon: const Icon(Icons.shield_outlined, size: 18),
                  label: Text(
                    saving
                        ? '저장 중…'
                        : token
                        ? '확인 후 연결'
                        : 'Cloud Vault에 저장',
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
