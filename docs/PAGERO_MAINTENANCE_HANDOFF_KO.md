# PageRo 유지보수 / 배포 규칙

- 상태: 현재 운영 보호 기준
- 갱신일: 2026-10-16 KST
- 저장소: `pc9839a-lgtm/inlet`
- 운영 도메인: `https://pagero.kr/`

이 문서는 **운영 메인을 깨지 않고 저장소를 유지보수하는 규칙**만 관리한다.

현재 기능 상태와 작업 순서는 `PAGERO_INTERNAL_OPTIMIZATION_MASTER_KO.md`를 따른다.

현재 기준 요약:
- E0~E4 및 P6 설정 UX는 완료 영역이다.
- P5 개인 도메인 current-main 코드 재구성은 #352~#354로 완료됐다.
- P5 production D1 migration·provider 환경 및 canonical router 운영 반영은 완료됐다. 남은 것은 별도 외부 테스트 도메인을 이용한 DNS/SSL attach/verify/detach live smoke이며, 사용자가 준비·승인할 때만 실행한다.
- B3 production 신규 사용자 smoke는 사용자 요청으로 현재 스킵한다.
- P9 접근성 코드·회귀 검증은 완료됐다. P7 실제 PG 연동/청구 활성화는 사용자 결정 전 홀드이며, 진행할 검증·리스크는 `PAGERO_INTERNAL_OPTIMIZATION_MASTER_KO.md`의 '실제 미해결 항목' 표만 따른다.
- 오래된 개인 도메인 draft #233~#235는 대체 PR이 병합되어 2026-10-02 closed 상태다.
- 완료 영역을 "고도화" 명목으로 반복 패치하지 않는다. 실제 current-main 버그가 재현될 때만 다시 연다.
- ED-R01~R10 수정 코드는 current main에 반영됐다. 별도 열려 있는 #411~#414를 중복 병합하거나 신규 개발 대상으로 재등록하지 않는다. 실제 Cloudflare staging 다중 탭 장시간 검증은 미완료다.
- #417~#422의 배포·백업·관리자 인증 관련 코드 병합과 Cloudflare 설정/운영 배포/복원 실행 증빙은 구분한다. 운영 배포 여부가 확인되지 않으면 완료로 표시하지 않는다.

## 1. 운영 메인 보호

사용자가 운영 메인 변경을 명시하지 않는 한 `https://pagero.kr/`의 디자인/문구/구조를 바꾸지 않는다.

운영 루트 source of truth:

- `functions/index.js`
- root marker: `.pagero-exact-home`
- frozen asset: `/c63-assets/index-pagero-main-fix-20260615.js`
- life bridge: `/c63-life-bridge.js`, `/c63-life-bridge.css`

보호 대상:

- `functions/index.js`
- `index.html`
- `src/main.jsx`
- `src/App.jsx`의 root/public routing
- public-home component/style
- `public/c63-assets/**`
- `public/c63-life-bridge.*`
- `server/index.mjs`의 root/static routing

내부 편집기 cleanup 때문에 위 파일을 바꾸지 않는다.

## 2. 실제 앱 경로를 먼저 확인

파일 이름으로 current source를 추정하지 않는다.

편집기 current path:

`WorkspaceEditorScreen → WorkspaceLeftPanel → WorkspaceActivePanel → EditPanel → EditPanelLayout`

실제 import/route에서 사용하지 않는 과거 component는 백업용으로 남기지 않는다.

Git history가 백업이다.

## 3. 유지보수 우선 규칙

새 기능을 추가하기 전 아래를 먼저 본다.

1. 같은 기능의 중복 component가 있는가
2. import 0건 dead file이 있는가
3. 동일 selector를 여러 CSS가 소유하는가
4. 동일 정책을 여러 문서가 설명하는가
5. open PR이 current main과 너무 벌어졌는가
6. 테스트가 실제 current path를 검증하는가

문제가 있으면 새 기능보다 먼저 정리한다.

## 4. 문서 규칙

문서 인덱스:

`docs/README.md`

금지:

- 완료된 PR 전용 문서를 영구 보관
- dated hotfix 문서를 source-of-truth로 보관
- `final/fix/hotfix/v2/v3` 병렬 기준 문서 누적
- 동일 기능의 current 문서 2개 이상
- 문서에 오래된 branch/SHA를 현재 기준처럼 유지

장애 재발 방지 지식은 가능한 한:

1. 자동 QA
2. 코드 invariant
3. 현재 운영 문서

순서로 남긴다.

문서 inventory는 `docs/README.md`가 단일 기준이다. 문서를 추가·삭제하면 inventory를 같이 갱신하고 `npm run docs:qa`를 통과시킨다.

## 5. 코드 정리 규칙

삭제 가능 조건:

- import/route 사용 0건 확인
- current runtime path 아님
- 테스트 fixture가 직접 의존하지 않음
- 보호 production-home 파일 아님

삭제 시:

- component와 전용 CSS를 함께 제거
- backup copy를 repository에 남기지 않음
- 대응 QA가 있으면 dead path 재유입을 막는 계약 추가 고려

삭제하면 안 되는 이유로 “혹시 필요할 수도 있음”을 사용하지 않는다.

필요하면 Git history에서 복구한다.

## 6. CSS 유지보수

한 레이아웃의 owner를 명확히 한다.

금지:

- 동일 화면을 여러 `*-final.css`, `*-fix.css`로 덮기
- 이유 없는 `!important` 누적
- 공용 control을 특정 화면 때문에 전역 override
- 사용처 검색 없이 legacy selector 삭제

편집기 shell current imports는 `WorkspaceEditorScreen.jsx`에서 확인한다.

새 CSS 파일을 추가하기 전에 기존 owner 파일에 들어갈 수 있는지 먼저 판단한다.

## 7. 작업 분리

PR 하나는 한 종류만 다룬다.

예:

- maintenance cleanup
- save/revision
- editor shell
- settings UX
- domain
- billing

cleanup PR에 제품 기능 변경을 섞지 않는다.

UI PR에 D1/API schema 변경을 섞지 않는다.

## 8. 작업 전 체크

1. `AGENTS.md`
2. `docs/README.md`
3. 이 문서
4. `PAGERO_INTERNAL_OPTIMIZATION_MASTER_KO.md`
5. current main HEAD
6. open PageRo PR
7. 실제 import/route
8. 보호 파일 diff

## 9. QA

기본 release gate:

```bash
npm run docs:qa
npm run qa:all
npm run build
npm run deployment:qa
npm run browser:landing:qa
npm run browser:editor:qa
npm run browser:forms:qa
npm run browser:templates-mobile:qa
```

cleanup에서도 전체 QA를 통과해야 한다.

dead file 삭제 후 build가 통과하지 않으면 실제 사용처를 놓친 것이다.

## 10. 배포

운영 CORS 기준:

- `INLET_ALLOWED_ORIGINS`에 production origin `https://pagero.kr`를 포함한다.
- session/API 보안 설정을 문서나 프론트 코드의 임의 fallback으로 대체하지 않는다.


운영 배포는 사용자의 명시적 승인 후에만 수행한다.

현재 적용할 배포 운영 계약:

**현재 완료/잔여 구분 (2026-10-16):** PR #429로 다른 GitHub Actions의 자동 `inlet` 배포·레거시 main 자동 쓰기 코드 경로를 퇴역했고, 이후 `main`에 병합되어 QA가 통과했다. 다시 같은 배포 스크립트를 패치하지 않는다. **남은 운영 설정:** GitHub ruleset의 main 대상(현재 비어 있음), Production 승인 설정, Cloudflare Git 자동배포 상태, 실제 제공 중인 배포 SHA. 이들은 별도 관리/검증 대상이며 이번 코드 병합이 해결했다는 뜻이 아니다.

- `main` push와 QA 성공은 **자동 운영 배포를 트리거하지 않는다**.
- GitHub Actions `Deploy Cloudflare Pages`를 `main`에서 **수동 실행**한다.
- `expected_sha`에 **현재 main 전체 40자리 SHA**, `approval_phrase`에 `I_APPROVE_PAGERO_PRODUCTION_DEPLOY`를 입력한다.
- workflow는 실행 시작과 실제 업로드 직전에 현재 `main` 일치를 재검증하고, **동일 SHA의 main push QA 성공**이 없으면 실패한다.
- AdSense 셸 분리 수정은 같은 workflow의 `release_scope=adsense_only`로만 수동 배포한다. 실제 Cloudflare canonical production SHA부터 승인된 main SHA까지의 diff와 마지막 main 변경을 검사하며, AdSense 관련 변경이 감지되면 자동/standard 배포를 쓰기 작업 전에 차단한다.
- adsense_only는 승인된 AdSense 파일과 배포 gate/QA 문서만 추가·수정할 수 있다. 범위 밖 파일, 이력 불일치, 운영 SHA 미확인·변동은 실패 처리한다. 이미 설정된 세션·도메인 provider 바인딩을 조회만 하며 secret 생성·갱신, D1 저장 왕복, CallTag 외부 CRUD·Google Play 구독 복구는 실행하지 않는다. 기존 정확한 SHA/빌드/Cloudflare Git 자동배포 검사/환경 메타데이터/공개 브라우저·readiness·asset 검사 및 동시 실행 방지는 유지한다.
- standard는 기존 배포 동작을 그대로 유지하고, AdSense 관련 파일이 실제 운영 diff 또는 승인 SHA의 첫 부모 diff에 있으면 standard로 실행할 수 없다. 다른 서비스 변경이 섞인 diff는 adsense_only에서도 막히므로 별도 검토 후 분리해야 한다.
- GitHub `production` environment required reviewers를 저장소 설정에서 지정해야 사람의 독립적인 승인 절차도 강제된다. 이 설정은 코드만으로 확인할 수 없다.
- 기존 운영 배포는 이 문서/코드 PR 병합만으로 재실행하지 않는다.
- Cloudflare Pages가 Git 연동 상태라면 자동 Production 배포가 GitHub Actions와 별개로 실행될 수 있다.
- 운영 배포 전에 `scripts/pagero-cloudflare-git-autodeploy-guard.mjs`를 Cloudflare 토큰으로 GET 검사한다. `source.config.production_deployments_enabled=true` 또는 설정 미확인 상태면 배포를 차단한다.
- Git 자동 Production 배포 비활성화는 GitHub Actions `PageRo Cloudflare Auto-deploy Safety`의 `mode=disable`과 `I_APPROVE_DISABLE_PAGERO_CLOUDFLARE_AUTODEPLOY` 수동 승인을 요구한다. 변경 후 Cloudflare 프로젝트 설정을 GET 재조회해 `false` 확인. Pages Preview 배포 설정/도메인/브랜치는 변경하지 않는다.
- Cloudflare 자체 Git 설정의 실제 운영 상태는 workflow 수동 실행 전까지 **미확인**이다. `main` 병합만으로 검사나 설정 변경이 실행됐다고 간주하지 않는다.
- 계정/토큰이 부족하면 실패로 처리하며 브라우저의 Cloudflare 대시보드 Workers & Pages → inlet → Build → Branch control에서 자동 Production 배포 설정을 직접 확인할 수 있다.

금지:

- main force push
- 검증 전 merge
- production D1 write를 UI 작업과 함께 실행
- 보호 root diff가 있는 상태로 내부 기능 배포
- reset/clean으로 운영 트리 복원

배포 전:

- tested SHA 기록
- preview/exact deployment 확인
- `pagero.kr/api/readiness`
- 필요한 경우 production save roundtrip
- production home marker 유지

## 11. SEO / 정적 운영 파일

공개 운영 규칙:

- `robots.txt`: text/plain
- `sitemap.xml`: XML
- 내부 app/login/admin 경로: noindex
- SPA fallback이 robots/sitemap을 HTML로 덮지 않음

SEO 작업 때문에 production home 구조를 변경하지 않는다.

## 12. 중단 조건

다음은 별도 승인 대상이다.

- production deploy
- production D1 write
- custom domain 실제 provider attach/detach
- 실제 결제 provider 활성화
- 실사용자 데이터 삭제
- production home redesign

## 13. 완료 보고

```text
작업 브랜치:
시작 main SHA:
목적:
삭제/변경 파일:
실제 runtime 변경:
보호 root 변경:
QA:
browser QA:
main 병합:
production deploy:
D1 write:
남은 문제:
```

`implemented`, `QA passed`, `merged`, `deployed`, `production verified`를 섞어 쓰지 않는다.
