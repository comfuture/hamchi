part of 'connections.dart';

class _CompanyForm extends StatefulWidget {
  const _CompanyForm(this.api, {this.saved, this.onBusy});
  final Api api;
  final Json? saved;
  final ValueChanged<bool>? onBusy;

  @override
  State<_CompanyForm> createState() => _CompanyFormState();
}

class _CompanyFormState extends State<_CompanyForm> {
  late final domain = TextEditingController(text: widget.saved?['source']);
  Json? result;
  String? error;
  bool busy = false;

  @override
  void dispose() {
    domain.dispose();
    super.dispose();
  }

  Future<void> request({bool save = false}) async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    final source = domain.text.trim();
    if (!source.contains('.') || RegExp(r'[\s/:@?#%\\]').hasMatch(source)) {
      setState(() => error = '주소 전체 대신 example.com처럼 도메인만 입력해 주세요.');
      return;
    }
    final id = result?['id'] ?? widget.saved?['id'];
    widget.onBusy?.call(true);
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final response = await widget.api.post('/connections', {
        'op': save ? 'poppy-save' : 'poppy-preview',
        'source': source,
        'id': ?id,
        if (save) 'confirmation': result!['confirmation'],
      });
      if (!mounted) return;
      if (response['status'] == 'saved') {
        Navigator.pop(context, true);
        return;
      }
      result = response;
      error = switch (response['status']) {
        'preview' || 'changed' || 'current' => null,
        'invalid' => '도메인이나 기업 정보를 검증할 수 없어요. 공식 도메인을 확인해 주세요.',
        'unsupported' =>
          widget.saved == null
              ? '이 도메인에는 햄치가 지원하는 Poppy 채널이 없어요. 다른 도메인을 입력해 주세요.'
              : '현재 지원하는 Poppy 채널이 없어요. 기존 정보는 그대로 보관해요.',
        'stale' => '저장한 정보가 변경되었어요. 목록을 다시 열어 주세요.',
        'disconnect-required' => '계정 관리에서 로그인 취소 또는 연결 해제를 먼저 완료해 주세요.',
        _ => '지금은 기업 정보를 불러올 수 없어요. 잠시 후 다시 시도해 주세요.',
      };
    } catch (_) {
      result = null;
      error = '기업 정보를 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.';
    } finally {
      if (mounted) {
        setState(() => busy = false);
        widget.onBusy?.call(false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final company = result?['company'] as Json? ?? widget.saved;
    final status = result?['status'];
    final confirm = status == 'changed' || status == 'preview';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 18),
        TextField(
          controller: domain,
          autocorrect: false,
          enableSuggestions: false,
          keyboardType: TextInputType.url,
          readOnly: busy || widget.saved != null,
          onChanged: (_) => setState(() {
            result = null;
            error = null;
          }),
          onSubmitted: (_) => request(),
          decoration: InputDecoration(
            labelText: '기업 도메인',
            hintText: 'example.com',
            filled: true,
            fillColor: surface,
            border: OutlineInputBorder(
              borderSide: BorderSide.none,
              borderRadius: BorderRadius.circular(16),
            ),
          ),
        ),
        const SizedBox(height: 14),
        if (error != null)
          Text(
            error!,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          )
        else if (status == 'changed')
          const Text(
            '기업 정보나 연결 주소가 바뀌었어요. 새 정보를 확인한 뒤 저장해 주세요.',
            style: TextStyle(color: lilac),
          )
        else if (status == 'current')
          const Text('저장한 정보와 같아요.', style: TextStyle(color: lilac))
        else if (company == null)
          const Text(
            '기업이 공개한 Poppy 채널과 로그인 방식을 확인해요.',
            style: TextStyle(color: muted),
          ),
        if (company != null) ...[
          if (result?['previous'] case final Json previous)
            Text(
              '이전 기업 식별자 · ${previous['identifier']}',
              style: const TextStyle(color: muted),
            ),
          _CompanyDetails(company),
          if (widget.saved == null)
            const Text(
              '로그인 없이 기업 정보만 저장해요. 이용할 수 있는 채널은 채팅에서 @를 입력하면 볼 수 있어요.',
              style: TextStyle(color: muted, height: 1.5),
            ),
        ],
        const SizedBox(height: 20),
        FilledButton(
          onPressed: busy
              ? null
              : status == 'current' ||
                    status == 'stale' ||
                    status == 'disconnect-required'
              ? () => Navigator.pop(context, true)
              : () => request(save: confirm),
          child: Text(
            busy
                ? (confirm ? '저장 중…' : '확인 중…')
                : switch (status) {
                    'changed' => '변경된 정보 저장',
                    'preview' => '기업 정보 저장',
                    'current' || 'stale' || 'disconnect-required' => '목록으로',
                    _ => widget.saved != null ? '다시 확인' : '기업 정보 확인',
                  },
          ),
        ),
        if (confirm)
          TextButton(
            onPressed: busy ? null : () => Navigator.pop(context, false),
            child: const Text('취소'),
          ),
      ],
    );
  }
}

class _CompanyDetails extends StatelessWidget {
  const _CompanyDetails(this.company);
  final Json company;

  @override
  Widget build(BuildContext context) {
    const channels = {
      'conversation': '기업 에이전트 대화',
      'web': '웹 브라우저',
      'mcp': 'MCP',
      'openapi': 'OpenAPI',
    };
    final methods = [
      if (company['direct'] == true) '직접 로그인',
      if (company['device'] == true) '기기 로그인',
    ];
    Widget detail(String label, String text) => Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: const TextStyle(color: muted, fontSize: 13)),
          const SizedBox(height: 3),
          Text(text),
        ],
      ),
    );
    return Container(
      decoration: pill(surface, 18),
      padding: const EdgeInsets.all(18),
      margin: const EdgeInsets.symmetric(vertical: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            company['domain'],
            style: const TextStyle(color: lilac, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 4),
          Text(company['name'], style: Theme.of(context).textTheme.titleLarge),
          if (company['identifier'] != "https://${company['domain']}")
            detail('기업 식별자', company['identifier']),
          detail(
            '기업이 제공하는 채널',
            (company['channels'] as List).map((c) => channels[c]).join(' · '),
          ),
          detail('로그인 방식', methods.isEmpty ? '지원하지 않음' : methods.join(' · ')),
          if ((company['hosts'] as List).isNotEmpty)
            detail('연결 대상', (company['hosts'] as List).join(', ')),
        ],
      ),
    );
  }
}
