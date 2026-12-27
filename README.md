# 재즈 인형뽑기 · Jazz Claw

집게로 음과 코드를 뽑으며 재즈 화성을 배우는 모바일 웹앱입니다.

재즈 코드, 텐션, 가이드톤, 투파이브원의 네 단계에 총 25개 미션이
있습니다. 23개 핵심 미션을 완료하면 다음 단계가 열리고, 청음 미션
2개는 선택해 연습할 수 있습니다.

현재 투파이브원 미션은 C·F·B♭장조와 C단조를 다룹니다. 진행 상황과
소리 설정은 사용 중인 브라우저에 저장됩니다. 별도의 계정이나 서버는
필요하지 않습니다.

## 실행과 빌드

Node.js 22 이상이 필요합니다. 설치할 JavaScript 의존성은 없습니다.

```sh
npm run build
npm run preview
```

브라우저에서 http://localhost:4173/ 을 엽니다. `dist/` 디렉터리가 정적
배포 결과입니다. `vercel.json`은 이 결과를 Vercel에서 사용할 수 있도록
설정합니다.

## 조작

- 방향 버튼을 누르고 있는 동안 집게가 움직입니다. 잡기 버튼을 누르면
  집게가 내려갑니다.
- 방향키 또는 W·A·S·D와 스페이스바로 조작할 수 있습니다.
- 기계를 조작하기 어려울 때는 '목록에서 토큰 선택'을 사용할 수 있습니다.
- 소리 켜기 버튼을 누르면 음과 화음의 비교 재생을 이용할 수 있습니다.

집게가 물리적으로 놓친 경우는 음악 문제의 오답으로 기록되지 않습니다.

## 검증

```sh
npm test
npm run build
python3 tests/browser-regression.py
python3 tests/browser-physical.py
```

브라우저 검증에는 Python Playwright와 실행 가능한 Chromium이 필요합니다.
시스템 Chromium 경로는 `CHROMIUM_EXECUTABLE` 환경변수로 지정할 수
있습니다.

## 원본

이 앱은
[레슨디자이너 앱스토어 랜딩 페이지 PR #2](https://github.com/kimyounggaur/lesson_designer_app_store_landing_page/pull/2)의
게임 소스와 집게 엔진을 독립 저장소에서 실행할 수 있도록 정리한
것입니다. 원본 기준 커밋은
[`f3ec6cc`](https://github.com/kimyounggaur/lesson_designer_app_store_landing_page/commit/f3ec6cc2298c277f9daf3a4a56aa630a217167e8)입니다.
앱스토어 랜딩 페이지는 원본 저장소에서 관리합니다.
