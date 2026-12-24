import 'dart:async';
import 'package:flutter/material.dart';
import 'api.dart';
import 'connections.dart';
import 'style.dart';

/// Only a catalog is fetched. The text being composed stays on this device.
class MentionSuggestions extends StatefulWidget {
  const MentionSuggestions(this.api, this.input, this.focus, {super.key});
  final Api api;
  final TextEditingController input;
  final FocusNode focus;
  @override
  State<MentionSuggestions> createState() => _SuggestionsState();
}

typedef _Target = ({
  String name,
  String description,
  String key,
  bool skill,
  Json? setup,
});

class _SuggestionsState extends State<MentionSuggestions> {
  final entries = <_Target>[];
  DateTime? fetched;
  bool loading = false, offline = false, connecting = false;
  TextEditingValue? dismissed;
  Timer? timer;
  @override
  void initState() {
    super.initState();
    widget.input.addListener(update);
    widget.focus.addListener(update);
  }

  @override
  void dispose() {
    timer?.cancel();
    widget.input.removeListener(update);
    widget.focus.removeListener(update);
    super.dispose();
  }

  static final trigger = RegExp(
    r'(?:^|\s)([@/]?)([\p{L}\p{N}_-]*)$',
    unicode: true,
  );
  RegExpMatch? match() {
    final value = widget.input.value;
    if (!widget.focus.hasFocus ||
        value == dismissed ||
        !value.selection.isValid ||
        !value.selection.isCollapsed) {
      return null;
    }
    final m = trigger.firstMatch(
      value.text.substring(0, value.selection.start),
    );
    if (m == null || m[1]!.isEmpty && m[2]!.runes.length < 2) return null;
    return m;
  }

  void update() {
    timer?.cancel();
    if (!widget.focus.hasFocus && entries.isNotEmpty) {
      // A different page can change the available connections.
      fetched = null;
    }
    if (match() != null &&
        !loading &&
        (fetched == null ||
            DateTime.now().difference(fetched!).inMinutes >= 2)) {
      timer = Timer(const Duration(milliseconds: 160), load);
    }
    setState(() {});
  }

  Future<void> load() async {
    if (loading || !mounted) return;
    setState(() {
      loading = true;
      offline = false;
    });
    try {
      final targets = await _loadTargets(widget.api);
      if (!mounted) return;
      entries
        ..clear()
        ..addAll(targets);
    } catch (_) {
      offline = true;
      entries.clear();
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          fetched = DateTime.now();
        });
      }
    }
  }

  Future<void> select(
    _Target target,
    RegExpMatch m, {
    bool setup = false,
  }) async {
    final value = widget.input.value;
    final start = m.end - m[2]!.length - m[1]!.length;
    if (setup && target.setup != null) {
      if (connecting) return;
      connecting = true;
      final bool ok;
      try {
        widget.focus.unfocus();
        ok = await showProviderForm(context, widget.api, target.setup!);
      } finally {
        connecting = false;
      }
      if (!mounted) return;
      widget.focus.requestFocus();
      if (!ok || value.text != widget.input.text) return;
      fetched = null;
    }
    final left = value.text.substring(0, start);
    final right = value.text
        .substring(m.end)
        .replaceFirst(RegExp(r'^[\p{L}\p{N}_-]*', unicode: true), '');
    final mark = target.skill && m[1] == '/' && left.isEmpty ? '/' : '@';
    final prefix = '$left$mark${target.name} ';
    widget.input.value = TextEditingValue(
      text: prefix + right.replaceFirst(RegExp(r'^ +'), ''),
      selection: TextSelection.collapsed(offset: prefix.length),
    );
    widget.focus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final m = match();
    if (m == null) return const SizedBox.shrink();
    final query = m[2]!.toLowerCase();
    final explicit = m[1]!.isNotEmpty;
    final filtered = entries
        .where(
          (e) =>
              (m[1] != '/' || e.skill) &&
              (explicit
                  ? e.key.contains(query)
                  : e.key.split(' ').any((part) => part.startsWith(query))),
        )
        .toList();
    if (!explicit && filtered.isEmpty) return const SizedBox.shrink();
    final size = MediaQuery.sizeOf(context);
    final height =
        (size.height - MediaQuery.viewInsetsOf(context).bottom) * .29;
    return TextFieldTapRegion(
      child: Container(
        margin: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        decoration: pill(surface, 18),
        clipBehavior: Clip.antiAlias,
        constraints: BoxConstraints(
          maxHeight: height.clamp(66, 210).toDouble(),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              height: 36,
              child: Row(
                children: [
                  const SizedBox(width: 16),
                  Expanded(
                    child: Text(
                      m[1] == '/' ? '스킬' : '커넥터와 스킬',
                      style: const TextStyle(fontSize: 13, color: muted),
                    ),
                  ),
                  IconButton(
                    tooltip: '추천 닫기',
                    iconSize: 17,
                    onPressed: () =>
                        setState(() => dismissed = widget.input.value),
                    icon: const Icon(Icons.close, color: muted),
                  ),
                ],
              ),
            ),
            Flexible(
              child: filtered.isEmpty
                  ? Center(
                      heightFactor: 1,
                      child: loading || fetched == null
                          ? const LinearProgressIndicator()
                          : offline
                          ? TextButton(
                              onPressed: load,
                              child: const Text('다시 불러오기'),
                            )
                          : Padding(
                              padding: const EdgeInsets.only(bottom: 10),
                              child: Text(
                                m[1] == '/' && query.isEmpty
                                    ? '사용 가능한 스킬이 없어요.'
                                    : '일치하는 항목이 없어요.',
                                style: const TextStyle(
                                  color: muted,
                                  fontSize: 13,
                                ),
                              ),
                            ),
                    )
                  : ListView.builder(
                      key: ValueKey(query),
                      shrinkWrap: true,
                      padding: EdgeInsets.zero,
                      itemCount: filtered.length,
                      itemBuilder: (context, index) {
                        final entry = filtered[index];
                        return InkWell(
                          onTap: () => select(entry, m),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 16,
                              vertical: 11,
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  entry.skill ? Icons.auto_awesome : Icons.link,
                                  color: lilac,
                                  size: 20,
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    entry.name,
                                    style: bold,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                if (entry.setup != null)
                                  InkWell(
                                    onTap: () => select(entry, m, setup: true),
                                    child: const Padding(
                                      padding: EdgeInsets.symmetric(
                                        horizontal: 6,
                                        vertical: 5,
                                      ),
                                      child: Row(
                                        children: [
                                          Icon(
                                            Icons.add,
                                            size: 16,
                                            color: lilac,
                                          ),
                                          Text(
                                            "연결",
                                            style: TextStyle(
                                              color: lilac,
                                              fontSize: 13,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  )
                                else ...[
                                  Text(
                                    entry.description,
                                    style: const TextStyle(
                                      color: muted,
                                      fontSize: 12,
                                    ),
                                  ),
                                  const SizedBox(width: 5),
                                  const Icon(
                                    Icons.north_west,
                                    size: 16,
                                    color: muted,
                                  ),
                                ],
                              ],
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

Future<List<_Target>> _loadTargets(Api api) async {
  final entries = <_Target>[];
  final result = await api.post('/connections', {'op': 'suggest'});

  final providers = {
    for (final p in (result['providers'] as List).cast<Json>()) p['id']: p,
  };
  final connected = <String>{};

  for (final s in result['skills']) {
    final name = s['name'] as String;
    entries.add((
      name: name,
      key: name.toLowerCase(),
      skill: true,
      description: '스킬',
      setup: null,
    ));
  }
  for (final row in (result['companies'] as List? ?? const [])) {
    final mention = row['mention'] as String;
    entries.add((
      name: mention,
      key: "$mention ${row['label']} ${row['domain']}".toLowerCase(),
      description: switch (row['channel']) {
        'conversation' => '기업 대화',
        'web' => '기업 웹 조회',
        'openapi' => '기업 OpenAPI 조회',
        _ => '기업 조회',
      },
      skill: false,
      setup: null,
    ));
  }
  for (final row in result['items']) {
    final p = providers[row['provider']];
    final name = (row['mention'] ?? p?['label'] ?? row['label']) as String;
    if (p != null) connected.add(p['id']);
    entries.add((
      name: name,
      key:
          "$name ${row['provider'] ?? ''} ${p?['mcp'] != null ? p!['detail'] : ''}"
              .toLowerCase(),
      description: "연결됨 · ${labels[row['kind']]}",
      skill: false,
      setup: null,
    ));
  }
  for (final p in providers.values) {
    if (connected.contains(p['id']) ||
        (p['methods'] as List).isEmpty &&
            p['endpoint'] == null &&
            p['mcp'] == null) {
      continue;
    }
    entries.add((
      name: p['label'] as String,
      key: "${p['label']} ${p['id']} ${p['mcp'] != null ? p['detail'] : ''}"
          .toLowerCase(),
      description: '커넥터 연결',
      skill: false,
      setup: p,
    ));
  }
  return entries;
}

Future<String?> pickConnector(BuildContext context, Api api) =>
    showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      backgroundColor: surface,
      builder: (_) => _ConnectorPicker(api),
    );

class _ConnectorPicker extends StatefulWidget {
  const _ConnectorPicker(this.api);
  final Api api;
  @override
  State<_ConnectorPicker> createState() => _ConnectorPickerState();
}

class _ConnectorPickerState extends State<_ConnectorPicker> {
  Future<List<_Target>>? catalog;
  void reload() => setState(() => catalog = null);

  Future<void> select(_Target target) async {
    if (target.setup case final Json provider) {
      if (!await showProviderForm(context, widget.api, provider)) return;
    }
    if (mounted) Navigator.pop(context, target.name);
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        ListTile(
          title: const Text('커넥터 추가', style: bold),
          trailing: TextButton(
            onPressed: () async {
              if (await addConnection(context, widget.api) && mounted) reload();
            },
            child: const Text('직접 추가'),
          ),
        ),
        Flexible(
          child: FutureBuilder(
            future: catalog ??= _loadTargets(widget.api),
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const LinearProgressIndicator();
              }
              if (snapshot.hasError) {
                return TextButton(
                  onPressed: reload,
                  child: const Text('다시 불러오기'),
                );
              }
              final connectors = snapshot.requireData
                  .where((e) => !e.skill)
                  .toList();
              if (connectors.isEmpty) {
                return const ListTile(title: Text('사용 가능한 커넥터가 없어요.'));
              }
              return ListView.builder(
                shrinkWrap: true,
                itemCount: connectors.length,
                itemBuilder: (context, index) {
                  final target = connectors[index];
                  return ListTile(
                    leading: Icon(
                      target.setup == null ? Icons.link : Icons.add,
                      color: lilac,
                    ),
                    title: Text(target.name),
                    subtitle: Text(target.description),
                    onTap: () => select(target),
                  );
                },
              );
            },
          ),
        ),
      ],
    ),
  );
}
