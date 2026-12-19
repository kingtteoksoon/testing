# NEXORA — Enterprise Collaboration Platform

**Everything Connected, Work Together.**

NEXORA는 기업과 팀의 게시물, 메모, 전자결재, 채팅, 일정, 파일 및 조직 업무를 통합하는 협업 플랫폼입니다.

## Docker 없이 실행 (Node.js, MySQL 선택)

Docker는 필수가 아닙니다. Node.js 22.x만으로 실행할 수 있으며, MySQL 8.4가 연결되면 SQL 모드로 자동 전환·이전합니다. MySQL이 없거나 연결되지 않으면 암호화 JSON DB로 전체 API를 실행합니다.

1. MySQL을 사용할 경우 애플리케이션 데이터베이스와 최소 권한 계정을 생성합니다. JSON 모드만 사용할 경우 이 단계는 생략합니다.
2. 환경 파일을 복사하고 `.env`의 저장소 모드 및 초기 관리자 비밀번호를 설정합니다. 기본 `DATA_STORE=auto`입니다.

```bash
cp .env.example .env
```

3. 의존성을 설치합니다. MySQL 연결이 성공하면 API 시작 시 Prisma 스키마 확인과 JSON 데이터 이전이 자동 실행됩니다.

```bash
npm install
npm run db:generate
```

4. API와 웹을 실행합니다.

```bash
# API와 Web 동시 실행
npm run dev

# 또는 별도 터미널에서 개별 실행
npm run dev:api
npm run dev:web
```

- Web: `http://localhost:3000`
- API: `http://localhost:4000`
- Health: `http://localhost:4000/api/health`

`.nvmrc`와 package engines는 Node.js 22를 기준으로 합니다. 실제 운영에서는 자동 `db push` 대신 검토된 Prisma migration을 사용하십시오. Docker Compose와 Dockerfile은 선택 구성으로 유지됩니다.

## npm 명령

| 명령 | 설명 |
|---|---|
| `npm run dev` | API와 Web 동시 실행 |
| `npm run dev:api` / `npm run dev:web` | 개별 개발 서버 실행 |
| `npm run build` | API 및 Web 빌드 |
| `npm run db:generate` | Prisma Client 생성 |
| `npm run db:push` | 개발 DB에 스키마 반영 |
| `npm run db:migrate` | 개발 migration 생성 |
| `npm run db:deploy` | migration 배포 |
| `npm run db:seed` | 초기 데이터 생성 |

## 구현 기능

- 회원가입, 승인 대기, 승인·반려·정지·탈퇴 상태, 로그인·로그아웃, 해시된 비밀번호, 서버 세션 쿠키
- 최고 관리자·기업 관리자·부서장·팀장·일반 회원 역할과 별도 서버 관리자
- 부서·팀 CRUD, 구성원 배정, 팀별 기본 채팅방
- 메모 작성·수정·휴지통 이동, 수신자 전달·추가·재전달, 열람 상태, 의견 수정·삭제, 메모·의견 파일
- 순차 전자결재, 임시저장·상신·승인·반려·회수, 결재선·이력, 사용자 정의 양식
- 실시간 Socket.IO 채팅, 참여자 초대·제외, 메시지 및 파일 전송, 마지막 열람 시각
- 개인·팀·부서·기업 캘린더, 참여자 초대, 일정 시작 15분 전 알림
- 접근 권한을 적용한 메모·결재·사용자·조직 통합 검색 및 기간 필터
- 내부 알림, 모든 API 요청 활동 로그, WebSocket 메시지 로그, 오류 로그
- 서버 관리자 전용 운영 현황·로그·오류 조회, 저장소 모드별 수동·매일 새벽 2시 백업 및 백업 다운로드
- Docker Compose, Nginx 역방향 프록시 설정 예시, GitHub Actions 빌드 검사

## 기술 스택

- Frontend: Next.js 15, React 19, TypeScript
- Backend: NestJS 11, Node.js 22, Socket.IO
- Database: MySQL 8.4(선택), 암호화 JSON DB, Prisma 6
- Cache/infra extension: Redis 7 컨테이너 포함
- Deployment: Docker Compose, Nginx

## 실행 방법

1. 프로젝트 루트로 이동합니다.
2. 환경 파일을 복사하고 반드시 비밀번호를 변경합니다.

```bash
cp .env.example .env
```

3. `.env`에서 다음 값을 서로 다른 강력한 값으로 변경합니다.
   - `MYSQL_ROOT_PASSWORD`
   - `MYSQL_PASSWORD`
   - `BOOTSTRAP_ADMIN_PASSWORD` (최소 14자)
   - `BOOTSTRAP_SERVER_ADMIN_PASSWORD` (최소 14자)
4. 컨테이너를 실행합니다.

```bash
docker compose up --build -d
```

5. 웹은 `http://localhost:3000`, Nginx 진입점은 `http://localhost`, API 상태 확인은 `http://localhost:4000/api/health`에서 확인합니다. 운영 배포에서는 방화벽에서 Nginx 진입 포트만 외부에 공개하는 구성을 권장합니다.

첫 실행 시 API가 저장소를 선택하고 기본 양식 및 환경변수로 지정한 최고 관리자·서버 관리자 계정을 생성합니다. 기본 `auto` 모드에서는 MySQL 연결 성공 시 JSON→SQL 이전을 검증한 후 JSON 원본을 삭제합니다. 초기 관리자 계정은 `.env`에서 직접 설정해야 하며 기본 비밀번호는 제공하지 않습니다.

## 개발 실행

MySQL 모드를 사용할 경우 MySQL을 먼저 실행합니다. JSON 모드는 MySQL 없이 API를 실행할 수 있습니다. Redis는 현재 필수 구성요소가 아닙니다.

```bash
# 프로젝트 루트
docker compose up -d mysql redis

# 터미널 1
cd apps/api
npm install
npm run prisma:generate
npm run db:push
npm run prisma:seed
npm run start:dev

# 터미널 2
cd apps/web
npm install
npm run dev
```

개발 환경에서 API는 `http://localhost:4000`, 웹은 `http://localhost:3000`을 사용합니다. 개발 환경에서 API 실행 전에 프로젝트 루트의 `prisma/schema.prisma`가 존재해야 합니다.

## 주요 환경 변수

| 변수 | 설명 |
|---|---|
| `DATA_STORE` | `auto`(기본값), `json`, `mysql` 저장소 선택 |\n| `DATABASE_URL` | MySQL 연결 문자열(선택) |
| `MYSQL_ROOT_PASSWORD` | MySQL root 비밀번호(MySQL 모드에서 사용) |
| `MYSQL_PASSWORD` | 애플리케이션 DB 계정 비밀번호 |
| `BOOTSTRAP_ADMIN_*` | 최초 최고 관리자 계정 |
| `BOOTSTRAP_SERVER_ADMIN_*` | 최초 서버 관리자 계정 |
| `WEB_ORIGIN` | API가 허용할 웹 출처 |
| `NEXT_PUBLIC_API_URL` | 브라우저에서 접근할 API 주소 |
| `STORAGE_DIR` | 업로드 파일 및 백업 저장 경로 |

운영 환경에서는 `NEXT_PUBLIC_API_URL`과 `WEB_ORIGIN`을 실제 HTTPS 도메인에 맞춰 설정하고, TLS 인증서를 Nginx 또는 앞단 로드밸런서에 적용해야 합니다. 현재 Nginx 설정은 HTTP 리버스 프록시 템플릿이며 인증서 발급·HTTPS 서버 블록은 배포 도메인에 맞춰 추가해야 합니다. DB 포트와 Redis 포트는 기본 Compose 설정에서 로컬 호스트에만 바인딩됩니다.

## 저장 및 운영 정책

- 비밀번호는 salt가 포함된 scrypt 해시로 저장합니다.
- 세션 토큰은 원문 대신 SHA-256 해시를 DB에 저장하며 브라우저에는 HttpOnly 쿠키로 전달합니다.
- 파일은 DB가 아닌 서버 저장소에 저장하고 메타데이터만 DB에 기록합니다. 현재 업로드 제한은 파일당 25MB이며 대표 실행 파일 형식은 차단합니다.
- 로그는 일반 서비스 테이블과 분리된 로그 테이블에 기록하며 서버 관리자 역할만 로그 조회 API를 호출할 수 있습니다. API 요청 로그에는 비밀번호 필드를 제외한 요청 정보, 사용자, IP, 시간, 상태가 기록됩니다.
- 백업은 `STORAGE_DIR/backups`에 SQL 파일로 저장합니다. 백업 실행에는 API 컨테이너의 `mysqldump`가 사용됩니다. 서버 관리자만 백업을 내려받거나 복구할 수 있으며, 복구는 현재 데이터베이스를 백업 시점으로 덮어쓰는 파괴적 작업이므로 운영 전 별도 백업과 복구 리허설이 필요합니다.

## 검증

GitHub Actions에서 다음을 자동 검사합니다.
- Prisma schema validation 및 client generation
- NestJS TypeScript build
- Next.js production build

## 운영 전 추가 확인

이 저장소는 기능 구현을 시작할 수 있는 통합 애플리케이션 기반입니다. 실제 회사 데이터에 적용하기 전에는 별도 HTTPS/TLS 설정, 백업 복구 리허설, 악성코드 백신 연동, 개인정보·보존 정책, 부하·침투 테스트, 관리자 계정 초기화 및 비밀정보 관리 절차를 운영 환경에 맞춰 완료해야 합니다. 현재 파일 검사 기능은 위험 확장자와 대표 실행 파일 시그니처를 차단하는 기초 검사이며 완전한 악성코드 백신 검사는 아닙니다. Redis 컨테이너는 준비되어 있지만 현재 세션·채팅 경로는 Redis를 사용하지 않습니다.


## 저장소 선택과 자동 데이터 이전

NEXORA API는 서버 시작 시 저장소를 한 번 선택합니다. 기본값은 `DATA_STORE=auto`입니다.

| 설정 | 동작 |
|---|---|
| `auto` | MySQL 연결 시도. 성공하면 JSON 데이터 확인·SQL 동기화·검증 후 JSON 원본을 삭제하고 MySQL로 시작. 실패하면 암호화 JSON DB로 시작. |
| `json` | MySQL을 사용하지 않고 암호화 JSON DB로 시작. |
| `mysql` | MySQL 연결·스키마 초기화·데이터 이전에 실패하면 서버 시작을 중단. |

### 자동 시작 흐름

```text
API 시작
  └─ MySQL 연결 시도
       ├─ 성공
       │    ├─ 스키마 확인
       │    ├─ JSON 데이터와 MySQL 데이터 충돌 검사
       │    ├─ JSON → SQL 동기화(트랜잭션)
       │    ├─ 레코드 수·첨부 파일 무결성 검증
       │    ├─ SQL primary marker 기록
       │    ├─ 검증 성공 후 활성 JSON DB 삭제
       │    └─ MySQL 모드로 API 시작
       └─ 실패
            └─ 기존 JSON DB만으로 API 시작
```

- JSON 데이터가 SQL에 반영되고 검증되기 전에는 원본을 삭제하지 않습니다.
- 기존 SQL 데이터와 JSON 데이터가 함께 있으면 기본키·고유키 기준으로 동일 레코드는 건너뛰고, 값이 다른 충돌은 자동 덮어쓰기하지 않습니다. 충돌 시 JSON 원본을 보존하고 JSON 모드로 시작합니다.
- 첨부 파일은 `STORAGE_DIR`의 파일시스템에 그대로 두고, 이전 전 파일 존재·크기와 메타데이터를 검증합니다.
- JSON DB는 AES-256-GCM 암호화 파일 `STORAGE_DIR/json-database/database.enc`에 저장됩니다. 키는 `JSON_FALLBACK_ENCRYPTION_KEY`를 사용하며, 값이 없으면 `database.key` 파일을 생성합니다. 키 파일 또는 환경변수 키를 데이터와 별도로 안전하게 백업해야 합니다.
- JSON 모드에서는 회원·세션·권한·조직·메모·결재·채팅·일정·알림·검색·감사 로그·파일 메타데이터 등 API 데이터 작업이 JSON 저장소에 직접 기록됩니다. 제한된 세션 캐시나 Outbox만을 의미하지 않습니다.
- JSON 파일이 손상되었거나 암호화 키가 맞지 않으면 빈 DB로 덮어쓰지 않고 시작을 중단합니다.

**중요한 장애 복구 조건:** MySQL로 이전을 완료하면 활성 JSON DB를 삭제합니다. 이후 MySQL이 다시 연결되지 않는 경우 빈 JSON DB로 잘못 시작하지 않도록 서버 시작을 중단합니다. 이는 이미 MySQL에만 존재하는 최신 데이터를 빈 JSON DB로 대체하는 데이터 손실을 방지하기 위한 동작입니다. MySQL을 복구한 뒤 API를 재시작하십시오. 현재 실행 중인 프로세스는 저장소를 자동 전환하지 않습니다.

### JSON 백업과 복구

- JSON 모드 백업은 DB 파일, 암호화 키 파일(자동 생성된 경우), 메모·채팅 첨부 파일을 `STORAGE_DIR/backups`의 아카이브로 보관합니다. 아카이브 자체는 암호화되지 않으므로 권한이 제한된 별도 암호화 백업 저장소에 보관해야 합니다. JSON 백업은 JSON 모드에서만 API 복구할 수 있으며, SQL primary 이전 후에는 MySQL 백업을 사용하십시오.
- MySQL 모드 백업은 `mysqldump` SQL 파일을 생성합니다.
- 백업 생성·다운로드·복구는 서버 관리자만 수행할 수 있습니다.
- `STORAGE_DIR`은 컨테이너 재생성 후에도 유지되는 영속 볼륨이어야 합니다. 백업 아카이브와 암호화 키는 별도 위치에도 보관하고 복구를 정기적으로 검증하십시오.

### 확인 방법

- `GET /api/health`: `database`는 `json`, `mysql`, `disconnected` 중 하나를 반환합니다.
- `GET /health`: 현재 저장소 모드와 시작 시 오류 정보를 반환합니다.

## 계정 보안 및 개인정보 보존

- 비밀번호 최소 12자, 로그인 실패 5회 누적 시 계정 잠금. 잠금은 자동 해제되지 않습니다.
- 등록된 이메일 또는 휴대전화 OTP를 확인한 후에만 비밀번호를 재설정할 수 있습니다. OTP 10분, 최대 5회 입력, 재설정 토큰 15분·1회 사용.
- OTP 해시는 OTP_PEPPER 환경 비밀키 기반 HMAC으로 저장합니다. OTP_PEPPER는 openssl rand -hex 32로 생성하고 운영 중 안정적으로 보관해야 합니다.
- 이메일은 SMTP_HOST/SMTP_USER/SMTP_PASSWORD/SMTP_FROM, 문자는 SMS_PROVIDER_URL/SMS_API_TOKEN/SMS_SENDER 설정이 필요합니다.
- 일반 세션 유휴 30분, 서버 관리자 유휴 15분, 절대 만료 12시간.
- 탈퇴 즉시 로그인과 세션을 폐기합니다. 가입 개인정보는 6개월 보관 후 이메일·전화번호·아이디를 익명화합니다.
- 업무 기록은 삭제하지 않습니다. 콘텐츠를 한 건이라도 작성한 사용자는 작성자 표시 보존을 위해 표시 이름 변경이 제한되며, 탈퇴 후에도 기존 표시를 유지합니다.
- 일반 감사·오류 로그는 6개월, 주요 개인정보 접근 로그는 1년 보관합니다. 법령·업종상 더 긴 보존 의무가 있으면 그 기간을 우선합니다.

자세한 설정과 수동 검증 절차는 [보안·복구 정책](./docs/SECURITY_AND_RECOVERY.md) 및 [보안 테스트 계획](./docs/SECURITY_TEST_PLAN.md)을 참고하십시오.
