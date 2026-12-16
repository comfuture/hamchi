import 'package:flutter/material.dart';
import 'api.dart';
import 'style.dart';

const ideas = [
  (
    '🔭',
    '지식',
    '달은 왜 한쪽 면만 보일까요?',
    '위키백과에서 달의 동주기 자전을 찾아 쉽게 설명해 줘.',
    '달의 자전을 위키백과에서 찾아 세 문장으로 설명해 줘.',
  ),
  (
    '🗼',
    '여행',
    '도쿄에서 보내는 하루',
    '이동 시간을 줄인 산책 코스와 식사 계획을 짜요.',
    '도쿄 아사쿠사에서 시작하는 하루 도보 여행 코스를 짜 줘.',
  ),
  (
    '🧑🏻‍💻',
    '개발',
    '오픈소스 프로젝트 찾기',
    'GitHub에서 필요한 도구를 함께 찾아봐요.',
    'GitHub에서 Flutter를 검색하고 눈에 띄는 저장소를 알려 줘.',
  ),
  (
    '🧊',
    '생활',
    '냉장고 속 재료로 한 끼',
    '남은 재료에 어울리는 간단한 메뉴를 제안해요.',
    '냉장고에 남은 재료로 한 끼를 만들고 싶어. 어떤 재료가 있는지 물어봐 줘.',
  ),
  (
    '🌊',
    '여행',
    '강릉 바다 여행 준비하기',
    '바다와 커피가 있는 주말 일정을 만들어요.',
    '강릉역에서 시작하는 1박 2일 바다 여행을 계획해 줘.',
  ),
  (
    '📦',
    '개발',
    '패키지 알아보기',
    'npm에서 라이브러리를 찾아 용도를 확인해요.',
    'npm에서 zod를 검색해서 용도를 알려 줘.',
  ),
  (
    '🪐',
    '지식',
    '토성의 고리 속으로',
    '위키백과에서 행성 이야기를 찾아 읽어요.',
    '위키백과에서 토성의 고리를 검색해서 요약해 줘.',
  ),
  (
    '🍳',
    '생활',
    '일주일 점심 도시락',
    '재료를 돌려 쓰는 도시락 메뉴를 만들어요.',
    '재료 7가지로 월요일부터 금요일까지 도시락을 짜 줘.',
  ),
];

class Explore extends StatefulWidget {
  const Explore({super.key});
  @override
  State<Explore> createState() => _ExploreState();
}

class _ExploreState extends State<Explore> {
  String filter = '추천';
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(),
    body: ListView(
      padding: const EdgeInsets.symmetric(horizontal: 20),
      children: [
        const Text(
          '둘러보기',
          style: TextStyle(fontSize: 27, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 20),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            children: [
              for (final tag in ['추천', '여행', '생활', '지식', '개발'])
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(
                      '${{'추천': '⭐', '여행': '🧳', '생활': '🏡', '지식': '📚', '개발': '💻'}[tag]}  $tag',
                    ),
                    selected: filter == tag,
                    onSelected: (_) => setState(() => filter = tag),
                    selectedColor: bubble,
                    backgroundColor: bg,
                    shape: const StadiumBorder(),
                    side: BorderSide.none,
                    showCheckmark: false,
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 20),
        Text(
          filter == '추천' ? '햄치의 추천' : filter,
          style: const TextStyle(color: muted, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 4),
        for (final i in ideas.where(
          (e) => filter == '추천' || e.$2 == filter,
        )) ...[
          InkWell(
            onTap: () => Navigator.pop(context, i.$5),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 16),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(i.$1, style: const TextStyle(fontSize: 29)),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          i.$3,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 16,
                          ),
                        ),
                        const SizedBox(height: 5),
                        Text(
                          i.$4,
                          style: const TextStyle(
                            color: Color(0xffbebfc8),
                            height: 1.45,
                          ),
                        ),
                        const SizedBox(height: 14),
                        Row(
                          children: [
                            Text(
                              i.$2,
                              style: const TextStyle(
                                color: muted,
                                fontSize: 13,
                              ),
                            ),
                            const Spacer(),
                            Container(
                              decoration: pill(bubble, 11),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 6,
                              ),
                              child: const Text('시작', style: bold),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const Divider(height: 1, color: Colors.white12),
        ],
      ],
    ),
  );
}

const services = {
  'wiki': ('W', '위키백과', '한국어 백과사전 검색', Color(0xffeeeef2)),
  'github': ('⌘', 'GitHub', '공개 저장소 검색', Color(0xffc7bdff)),
  'npm': ('n', 'npm', '자바스크립트 패키지 검색', Color(0xffff8f83)),
};

class Connectors extends StatefulWidget {
  const Connectors(this.api, {super.key});
  final Api api;
  @override
  State<Connectors> createState() => _ConnectorsState();
}

class _ConnectorsState extends State<Connectors> {
  late final sites = widget.api.sites;
  String search = '';
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('커넥터')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        TextField(
          onChanged: (s) => setState(() => search = s.toLowerCase()),
          decoration: InputDecoration(
            prefixIcon: const Icon(Icons.search),
            hintText: '서비스 검색',
            filled: true,
            fillColor: surface,
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(25),
              borderSide: BorderSide.none,
            ),
          ),
        ),
        const SizedBox(height: 24),
        Text('연결됨  ${sites.length}', style: bold),
        const SizedBox(height: 10),
        const Text(
          '채팅에서 사용할 공개 검색 서비스를 선택하세요.',
          style: TextStyle(color: muted),
        ),
        const SizedBox(height: 20),
        for (final e in services.entries.where(
          (e) => ('${e.value.$2} ${e.value.$3}').toLowerCase().contains(search),
        ))
          SwitchListTile.adaptive(
            contentPadding: EdgeInsets.zero,
            secondary: Container(
              width: 43,
              height: 43,
              alignment: Alignment.center,
              decoration: pill(e.value.$4, 13),
              child: Text(
                e.value.$1,
                style: const TextStyle(
                  color: bg,
                  fontSize: 23,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            title: Text(e.value.$2, style: bold),
            subtitle: Text(e.value.$3, style: const TextStyle(color: muted)),
            activeTrackColor: purple,
            value: sites.contains(e.key),
            onChanged: (v) {
              setState(() {
                v ? sites.add(e.key) : sites.remove(e.key);
              });
              widget.api.prefs.setStringList('sites', sites.toList());
            },
          ),
      ],
    ),
  );
}
