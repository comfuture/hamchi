import 'package:flutter/material.dart';

import 'style.dart';

const ideas = [
  (
    '🔭',
    '지식',
    '달은 왜 한쪽 면만 보일까요?',
    '여러 출처를 찾아 달의 자전을 쉽게 설명해요.',
    '달의 자전을 웹에서 검색하고 출처와 함께 세 문장으로 설명해 줘.',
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

const taskIdeas = [
  (
    '🚄',
    '여행',
    '부산까지 기차와 비행기, 뭐가 나을까요?',
    '서울역에서 해운대까지 환승과 대기 시간을 포함해 총비용과 시간을 비교해요.',
    '서울역에서 부산 해운대역까지 KTX와 국내선 항공편을 이용하는 두 경로를 비교해 줘. 각 구간의 운임과 소요 시간을 공식 자료에서 찾고, 공항 대기 시간을 따로 표시해 줘. 1인 편도 총비용과 시간을 Python으로 합산하고 출처와 가정을 알려 줘.',
  ),
  (
    '📊',
    '생활',
    '우리 집 전기요금 줄이기',
    '누진 구간을 확인하고 한 달에 50kWh를 아끼면 얼마나 절약되는지 계산해요.',
    '한전의 최신 주택용 저압 전기요금표에서 여름철 누진 구간과 기본요금을 확인해 줘. 월 400kWh와 350kWh의 기본요금과 전력량요금을 Python으로 각각 계산해 절약액을 비교하고, 제외한 항목과 출처를 알려 줘.',
  ),
  (
    '🌏',
    '지식',
    '지난 일주일, 지진이 잦았던 곳',
    '미국 지질조사국의 공개 데이터를 내려받아 지진 발생 지역과 최대 규모를 집계해요.',
    '미국 지질조사국의 최근 7일 규모 4.5 이상 지진 CSV를 https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.csv 에서 Python으로 읽어 줘. 전체 건수와 날짜별 건수를 검산하고 지진이 많은 지역 세 곳과 최대 규모 지진의 위치, 집계 시각, 출처를 정리해 줘.',
  ),
  (
    '🧰',
    '개발',
    'Python 패키지 두 개 비교하기',
    'PyPI에서 requests와 httpx의 버전, Python 지원 범위와 의존성을 대조해요.',
    'Python으로 PyPI의 requests와 httpx 공개 JSON을 각각 읽어 최신 안정 버전, 출시일, 지원 Python 버전과 필수 의존성을 비교해 줘. 선택 의존성은 제외하고 동기 및 비동기 HTTP 작업에 어느 쪽이 알맞은지 공식 문서 링크와 함께 정리해 줘.',
  ),
];

// Keep the original order of quick ideas used by the home shortcuts.
final _suggestions = [
  for (final (index, idea) in ideas.indexed) ...[
    (idea, false),
    if (index < taskIdeas.length) (taskIdeas[index], true),
  ],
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
              for (final tag in ['추천', '작업', '여행', '생활', '지식', '개발'])
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(
                      '${{'추천': '⭐', '작업': '⚡', '여행': '🧳', '생활': '🏡', '지식': '📚', '개발': '💻'}[tag]}  $tag',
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
        Text(switch (filter) {
          '추천' => '햄치의 추천',
          '작업' => '백그라운드에서 햄치에게 맡기기',
          _ => filter,
        }, style: const TextStyle(color: muted, fontWeight: FontWeight.bold)),
        const SizedBox(height: 4),
        for (final (i, task) in _suggestions)
          if (filter == '추천' || filter == i.$2 || (filter == '작업' && task)) ...[
            InkWell(
              onTap: () =>
                  Navigator.pop(context, task ? '백그라운드 작업으로 ${i.$5}' : i.$5),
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
                              if (task) ...[
                                const SizedBox(width: 10),
                                const Icon(
                                  Icons.bolt_rounded,
                                  size: 15,
                                  color: lilac,
                                ),
                                const Expanded(
                                  child: Text(
                                    '백그라운드 작업',
                                    style: TextStyle(
                                      color: lilac,
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              ],
                              if (!task) const Spacer(),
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
