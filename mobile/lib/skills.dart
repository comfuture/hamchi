import 'package:flutter/material.dart';
import 'api.dart';
import 'style.dart';

const _hint = TextStyle(color: muted, height: 1.5, fontSize: 13);
const _example = '''---
name: my-skill
description: 이 스킬을 언제 사용하고 무엇을 할지 적어 주세요.
---

## 절차
1. 목표를 확인하세요.
2. 결과를 검증하세요.''';

String skillActionLabel(Json action) => switch (action['op']) {
  'draft' => '초안 작성',
  'improve' => '개선안 작성',
  'search' => '스킬 찾기',
  'preview' => '설치 검토',
  _ => '스킬 관리',
};

class SkillsPage extends StatefulWidget {
  const SkillsPage(this.api, {this.action, super.key});
  final Api api;
  final Json? action;
  @override
  State<SkillsPage> createState() => _SkillsState();
}

class _SkillsState extends State<SkillsPage> {
  final search = TextEditingController();
  List<Json> installed = [], results = [];
  bool busy = false, searched = false;
  String? error;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) run(widget.action ?? {'op': 'list'});
    });
  }

  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  Future<Json> call(Json data) => widget.api.post('/skills', data);

  Future<void> run(Json action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    final op = action['op'];
    try {
      switch (op) {
        case 'search':
          search.text = action['query'] ?? '';
          searched = true;
          results = [];
          final data = await call(action);
          results = (data['items'] as List).cast<Json>();
        case 'list':
          searched = false;
          search.clear();
        default:
          final item = switch (op) {
            'new' => <String, dynamic>{'document': _example},
            'manage' => await call({...action, 'op': 'get'}),
            'improve' => await call({...action, 'op': 'draft'}),
            _ => await call(action),
          };
          if (!mounted) return;
          final selected = await Navigator.push<String>(
            context,
            MaterialPageRoute(builder: (_) => _Review(widget.api, item)),
          );
          if (!mounted) return;
          if (selected != null && selected.isNotEmpty) {
            Navigator.pop(context, selected);
            return;
          }
          if (selected == '') {
            searched = false;
            search.clear();
          }
      }
      if (!searched) {
        installed = ((await call({'op': 'list'}))['items'] as List)
            .cast<Json>();
      }
    } catch (_) {
      error = switch (op) {
        'preview' => '원문을 읽을 수 없어요. 공개 GitHub의 SKILL.md 주소와 파일 형식을 확인해 주세요.',
        'search' => '검색어와 연결을 확인해 주세요. GitHub의 SKILL.md 주소도 사용할 수 있어요.',
        'draft' || 'improve' => '초안을 작성하지 못했어요. 민감한 정보 없이 요청해 주세요.',
        _ => '스킬을 불러오지 못했어요. 목록을 다시 확인해 주세요.',
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> compose() async {
    final request = await _prompt(context, false);
    if (mounted && request != null) {
      await run({'op': 'draft', 'request': request});
    }
  }

  void discover() {
    final raw = search.text.trim();
    if (raw.isEmpty) {
      run({'op': 'list'});
      return;
    }
    run(
      raw.startsWith('https://')
          ? {'op': 'preview', 'source': raw}
          : {'op': 'search', 'query': raw},
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('스킬'),
      actions: [
        TextButton.icon(
          onPressed: busy ? null : () => run({'op': 'new'}),
          icon: const Icon(Icons.add),
          label: const Text('직접 작성'),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 30),
        children: [
          TextField(
            controller: search,
            enabled: !busy,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => discover(),
            decoration: InputDecoration(
              hintText: '검색어 또는 GitHub SKILL.md 주소',
              hintStyle: const TextStyle(fontSize: 14),
              filled: true,
              fillColor: surface,
              border: OutlineInputBorder(
                borderSide: BorderSide.none,
                borderRadius: BorderRadius.circular(18),
              ),
              suffixIcon: IconButton(
                onPressed: busy ? null : discover,
                icon: const Icon(Icons.search),
                tooltip: '외부 검색',
              ),
            ),
          ),
          const SizedBox(height: 8),
          const Text('검색어는 skills.sh에 전송돼요. 공개 키워드만 입력하세요.', style: _hint),
          const SizedBox(height: 20),
          Container(
            decoration: pill(surface, 20),
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(Icons.auto_awesome, color: lilac, size: 20),
                    SizedBox(width: 8),
                    Text('햄치와 스킬 만들기', style: bold),
                  ],
                ),
                const SizedBox(height: 10),
                const Text(
                  '자주 하는 작업을 알려 주세요. 채팅과 장기 작업에 쓸 절차를 함께 만들 수 있어요.',
                  style: _hint,
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: busy ? null : compose,
                  child: const Text('AI로 초안 작성'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 22),
          if (busy)
            const LinearProgressIndicator()
          else ...[
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.orangeAccent)),
            Row(
              children: [
                Expanded(
                  child: Text(
                    searched
                        ? '검색 결과  ${results.length}'
                        : '내 스킬  ${installed.length}',
                    style: bold,
                  ),
                ),
                IconButton(
                  onPressed: () => run({'op': 'list'}),
                  icon: Icon(searched ? Icons.close : Icons.refresh),
                  tooltip: '내 스킬 보기',
                ),
              ],
            ),
            if (searched) ...[
              if (results.isEmpty)
                const Text('다른 영어 키워드로 검색해 보세요.', style: _hint),
              for (final item in results)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(item['name']),
                  subtitle: Text(item['repo']),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => run({
                    'op': 'preview',
                    'repo': item['repo'],
                    'name': item['name'],
                  }),
                ),
            ] else ...[
              if (installed.isEmpty)
                const Text(
                  '스킬을 저장하면 여기에서 자동 적용과 커넥터 표시를 설정할 수 있어요.',
                  style: _hint,
                ),
              for (final item in installed)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(item['name'], style: bold),
                  subtitle: Text(
                    "${_modes(item)} · ${item['description']}",
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: _hint,
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => run({'op': 'manage', 'name': item['name']}),
                ),
            ],
          ],
        ],
      ),
    ),
  );
}

String _modes(Json row) {
  final flags = [
    if (row['enabled'] == 1) '자동 적용',
    if (row['connector'] == 1) '커넥터',
  ];
  return flags.isEmpty ? '꺼짐' : flags.join(' · ');
}

Future<String?> _prompt(BuildContext context, bool improve) async {
  var request = improve ? '최근 작업 결과를 검토하고 실패에 대비한 절차와 검증 기준을 개선해 주세요.' : '';
  return showDialog<String>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(improve ? '개선 방향' : '어떤 작업을 맡길까요?'),
      content: SingleChildScrollView(
        child: TextFormField(
          initialValue: request,
          onChanged: (v) => request = v.trim(),
          maxLines: 5,
          maxLength: 2000,
          decoration: const InputDecoration(
            hintText: '예) 여행지를 비교할 때마다 이동 시간과 예상 비용을 표로 정리해 주세요.',
            helperText: '인증 정보는 입력하지 마세요.',
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c), child: const Text('취소')),
        FilledButton(
          onPressed: () {
            if (request.isNotEmpty) Navigator.pop(c, request);
          },
          child: const Text('작성'),
        ),
      ],
    ),
  );
}

class _Review extends StatefulWidget {
  const _Review(this.api, this.data);
  final Api api;
  final Json data;
  @override
  State<_Review> createState() => _ReviewState();
}

class _ReviewState extends State<_Review> {
  late Json row = widget.data;
  late final document = TextEditingController(text: row['document']);
  late bool enabled = row['enabled'] != 0, connector = row['connector'] == 1;
  bool busy = false;
  int? previous;
  String? error;
  bool get existing => (row['revision'] ?? 0) > 0;
  bool get managing => row['history'] != null;
  @override
  void dispose() {
    document.dispose();
    super.dispose();
  }

  Future<void> request(Json params) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    final op = params['op'];
    try {
      final data = await widget.api.post('/skills', {
        if (existing) 'name': row['name'],
        if (existing) 'revision': row['revision'],
        ...params,
      });
      if (!mounted) return;
      switch (op) {
        case 'toggle':
          enabled = params['enabled'];
          connector = params['connector'];
        case 'draft':
          row = data;
          previous = null;
          document.text = data['document'];
        case 'get':
          row = data;
          previous = params['revision'] == row['revision']
              ? null
              : params['revision'];
          document.text = data['document'];
        default:
          Navigator.pop(context, '');
      }
    } catch (_) {
      error = op == 'save'
          ? '이름 중복, SKILL.md 형식과 버전을 확인하세요. 인증값은 저장할 수 없어요.'
          : '변경하지 못했어요. 목록에서 최신 버전을 확인해 주세요.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> improve() async {
    final text = await _prompt(context, true);
    if (mounted && text != null) {
      await request({'op': 'draft', 'request': text});
    }
  }

  Future<void> remove() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text("${row['name']} 삭제"),
        content: const Text('이전 버전과 실행 통계도 함께 삭제할까요?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('취소'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('삭제'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) await request({'op': 'delete'});
  }

  void toggle(bool auto, bool pin) {
    if (existing) {
      request({'op': 'toggle', 'enabled': auto, 'connector': pin});
    } else {
      setState(() {
        enabled = auto;
        connector = pin;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final stats = row['stats'];
    return Scaffold(
      appBar: AppBar(
        title: Text(
          managing
              ? '스킬 관리'
              : existing
              ? '개선안 검토'
              : '스킬 검토',
        ),
        actions: [
          if (managing)
            IconButton(
              onPressed: busy ? null : remove,
              icon: const Icon(Icons.delete_outline),
              tooltip: '스킬 삭제',
            ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 36),
          children: [
            if (row['name'] != null)
              Text(
                "${row['name']}${existing ? '  v${row['revision']}' : ''}",
                style: Theme.of(context).textTheme.titleLarge,
              ),
            if (row['source'] != null)
              SelectableText(row['source'], style: _hint),
            if (row['changes'] != null)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text(
                  row['changes'],
                  style: const TextStyle(color: lilac),
                ),
              ),
            if (stats != null) ...[
              const SizedBox(height: 12),
              Text(
                "작업 ${stats['runs']}회 · 실패 ${stats['failures']}회\n도구 ${stats['tools']}회 · 오류 ${stats['errors']}회",
                style: _hint,
              ),
            ],
            if (managing || !existing) ...[
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('자동 적용'),
                subtitle: const Text('관련된 채팅과 작업에 사용', style: _hint),
                value: enabled,
                onChanged: busy ? null : (v) => toggle(v, connector),
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('커넥터로 표시'),
                subtitle: const Text('커넥터 목록에서 @이름으로 호출', style: _hint),
                value: connector,
                onChanged: busy ? null : (v) => toggle(enabled, v),
              ),
            ],
            if (managing) ...[
              if (enabled || connector)
                OutlinedButton(
                  onPressed: busy
                      ? null
                      : () => Navigator.pop(context, row['name']),
                  child: const Text('채팅에서 사용'),
                ),
              ValueListenableBuilder(
                valueListenable: document,
                builder: (context, value, child) {
                  final locked = busy || value.text != row['document'];
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      FilledButton.tonalIcon(
                        onPressed: locked || previous != null ? null : improve,
                        icon: const Icon(Icons.auto_awesome),
                        label: const Text('실행 기록으로 개선안 작성'),
                      ),
                      if ((row['history'] as List).isNotEmpty)
                        DropdownButton<int>(
                          isExpanded: true,
                          value: previous ?? row['revision'],
                          items: [
                            for (final r in [row, ...row['history']])
                              DropdownMenuItem<int>(
                                value: r['revision'],
                                child: Text(
                                  "v${r['revision']}${r == row ? ' · 현재 버전' : ' · 이전 버전'}",
                                ),
                              ),
                          ],
                          onChanged: locked
                              ? null
                              : (v) => request({'op': 'get', 'revision': v}),
                        ),
                    ],
                  );
                },
              ),
            ],
            const SizedBox(height: 18),
            const Text('SKILL.md', style: bold),
            const SizedBox(height: 6),
            const Text(
              '지침을 확인하고 저장해 주세요. 인증 정보는 넣지 마세요. 첨부 파일과 스크립트는 설치되지 않아요.',
              style: _hint,
            ),
            const SizedBox(height: 12),
            TextField(
              controller: document,
              readOnly: busy,
              autocorrect: false,
              enableSuggestions: false,
              minLines: 10,
              maxLines: null,
              style: const TextStyle(height: 1.5, fontSize: 14),
              decoration: const InputDecoration(
                filled: true,
                fillColor: surface,
                border: OutlineInputBorder(),
              ),
            ),
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.orangeAccent)),
            const SizedBox(height: 16),
            if (busy)
              const LinearProgressIndicator()
            else
              FilledButton(
                onPressed: () => request({
                  'op': 'save',
                  'document': document.text,
                  'source': ?row['source'],
                  if (!existing) ...{
                    'enabled': enabled,
                    'connector': connector,
                  },
                }),
                child: Text(
                  previous != null
                      ? '이 버전으로 복원'
                      : existing
                      ? '새 버전 저장'
                      : row['source'] != null
                      ? '검토한 스킬 설치'
                      : '스킬 저장',
                ),
              ),
          ],
        ),
      ),
    );
  }
}
