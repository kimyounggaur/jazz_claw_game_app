# 재즈 인형뽑기 · Jazz Claw

집게로 음과 코드를 뽑으며 재즈 화성을 배우는 모바일 웹앱입니다.

재즈 코드, 텐션, 가이드톤, 투파이브원의 네 단계에 총 25개 미션이
있습니다. 23개 핵심 미션을 완료하면 다음 단계가 열리고, 청음 미션
2개는 선택해 연습할 수 있습니다.

현재 투파이브원 미션은 C·F·B♭장조와 C단조를 다룹니다. 진행 상황과
소리 설정은 사용 중인 브라우저에 저장됩니다. 별도의 계정이나 서버는
필요하지 않습니다. 다만 운영 Vercel 배포는 기존 로그인 보호를 유지합니다.

## 실행과 빌드

Node.js 22 이상이 필요합니다. 설치할 JavaScript 의존성은 없습니다. Three.js 0.180.0 및 GLTFLoader/meshopt 디코더를 자체 호스팅합니다 (`vendor/three/LICENSE`).

```sh
npm run build
npm run preview
```

브라우저에서 http://localhost:4173/ 을 엽니다. `dist/` 디렉터리가 정적
배포 결과입니다. `vercel.json`은 이 결과를 Vercel에서 사용할 수 있도록
설정합니다.

## 3D 리마스터 (v2.0)

- 실제 제작한 금색 기계, 집게·케이블·레일·배출구 및 4종 봉제 인형 GLB를 WebGL에서 표시합니다.
- 기계와 인형을 모바일용 메시·텍스처 최적화 버전으로 변환했습니다. 38개 음·코드 토큰은 모델 4종과 학습 데이터에 따른 색상/라벨로 재사용합니다.
- 시작 화면에는 WebP 미리보기만 전송하며, 플레이 진입 후 3D 런타임과 필요한 모델을 지연 로드합니다.
- 3D 화면이 지원되지 않거나 모델 로딩·렌더링이 실패하면 기존 2D 화면으로 돌아갑니다. 2D/3D 전환 버튼 및 `?view=2d`도 사용할 수 있습니다.
- 원본 집게 물리 엔진, 음악 문제·판정·학습 기록을 그대로 사용합니다. 3D 모델은 물리/정답 로직을 수정하지 않습니다.

모바일용 모델 통계는 `assets/3d/stats.json`에 있습니다. 원본 GLB와 meshoptimizer 모듈 디렉터리가 준비되어 있다면 `node scripts/optimize-assets.mjs <원본 GLB 디렉터리> <meshoptimizer 모듈 디렉터리>`로 모바일 파생물을 다시 만들 수 있습니다(Node.js 및 Python Pillow 필요). 배포 및 일반 빌드에는 이 변환 과정이 필요하지 않습니다.

## 조작

- 방향 버튼을 누르고 있는 동안 집게가 움직입니다. 잡기 버튼을 누르면
  집게가 내려갑니다.
- 방향키 또는 W·A·S·D와 스페이스바로 조작할 수 있습니다.
- 기계를 조작하기 어려울 때는 '목록에서 인형 선택'을 사용할 수 있습니다.
- 소리 켜기 버튼을 누르면 음과 화음의 비교 재생을 이용할 수 있습니다.

집게가 물리적으로 놓친 경우는 음악 문제의 오답으로 기록되지 않습니다.

## 검증

```sh
npm test
npm run build
python3 tests/browser-regression.py
python3 tests/browser-physical.py
python3 tests/browser-3d.py
```

브라우저 검증에는 Python Playwright와 실행 가능한 Chromium이 필요합니다.
시스템 Chromium 경로는 `CHROMIUM_EXECUTABLE` 환경변수로 지정할 수
있습니다. 3D 브라우저 검증은 소프트웨어 WebGL로 수행할 수 있으며 실제 기기 프레임률을 보장하지 않습니다.

## 원본

이 앱은
[레슨디자이너 앱스토어 랜딩 페이지 PR #2](https://github.com/kimyounggaur/lesson_designer_app_store_landing_page/pull/2)의
게임 소스와 집게 엔진을 독립 저장소에서 실행할 수 있도록 정리한
것입니다. 원본 기준 커밋은
[`f3ec6cc`](https://github.com/kimyounggaur/lesson_designer_app_store_landing_page/commit/f3ec6cc2298c277f9daf3a4a56aa630a217167e8)입니다.
앱스토어 랜딩 페이지는 원본 저장소에서 관리합니다.
