# NEXORA — Enterprise Collaboration Platform

**Everything Connected, Work Together.**

NEXORA는 기업과 팀의 게시물, 메모, 전자결재, 채팅, 일정, 파일 및 조직 업무를 통합하는 협업 플랫폼입니다.

## Docker 없이 실행 (Node.js + MySQL)

Docker는 필수가 아닙니다. Node.js 22.x와 별도 MySQL 8.4 서버를 준비한 뒤 이 디렉터리에서 실행합니다.

1. MySQL에 애플리케이션 데이터베이스와 최소 권한 계정을 생성합니다.
2. 환경 파일을 복사하고 `.env`의 DB 연결 문자열 및 초기 관리자 비밀번호를 수정합니다.

```bash
cp .env.example .env
```

3. 의존성을 설치하고 Prisma Client를 생성합니다.

```bash
npm install
npm run db:generate
npm run db:push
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
- 서버 관리자 전용 운영 현황·로그·오류 조회, 수동·매일 새벽 2시 MySQL 백업 및 백업 다운로드
- Docker Compose, Nginx 역방향 프록시 설정 예시, GitHub Actions 빌드 검사

## 기술 스택

- Frontend: Next.js 15, React 19, TypeScript
- Backend: NestJS 11, Node.js 22, Socket.IO
- Database: MySQL 8.4, Prisma 6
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

첫 실행 시 API 컨테이너가 Prisma 스키마를 데이터베이스에 반영하고 기본 양식 및 환경변수로 지정한 최고 관리자·서버 관리자 계정을 생성합니다. 초기 관리자 계정은 `.env`에서 직접 설정해야 하며 기본 비밀번호는 제공하지 않습니다.

## 개발 실행

MySQL을 별도로 실행한 다음 API와 웹을 각각 실행합니다. Redis는 현재 필수 구성요소가 아닙니다.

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
| `DATABASE_URL` | MySQL 연결 문자열 |
| `MYSQL_ROOT_PASSWORD` | MySQL root 비밀번호 |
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


## SQL 연결 장애 시 JSON 오프라인 모드

- API 컨테이너는 MySQL의 healthy 상태를 시작 조건으로 기다리지 않습니다. MySQL이 없어도 API가 먼저 기동하며, PrismaService가 5초 간격으로 재연결을 시도합니다.
- `/api/health`는 `database: connected|disconnected`와 `offlineMode`를 반환합니다.
- 웹 클라이언트는 로그인한 사용자 ID별로 GET 응답을 브라우저 Local Storage에 JSON 캐시합니다. SQL/API를 사용할 수 없으면 이전에 조회한 캐시를 표시합니다.
- SQL 장애 중 JSON 본문을 사용하는 POST/PUT/PATCH/DELETE 요청은 사용자별 JSON Outbox에 순서대로 보관합니다. SQL 복구 후 로그인된 동일 사용자의 요청을 순차 재전송합니다.
- HTTP 400/404/409/422로 거부된 항목은 자동 재시도하지 않고 충돌 보관함으로 이동합니다. 상단의 '충돌 내보내기' 기능으로 JSON 파일을 내려받을 수 있습니다. 401/403/429/5xx 등은 큐를 중단하고 다음 연결 확인 때 재시도합니다.
- 마지막 로그인 사용자의 표시 정보로 오프라인 작업 화면을 열 수 있지만, 이는 오프라인 인증이 아닙니다. SQL이 복구되기 전까지 서버 권한 검증이 필요한 변경이 완료된 것으로 간주하지 않습니다.
- 오프라인 큐는 사용자별로 분리되어 다른 계정으로 로그인해도 이전 사용자의 요청이 전송되지 않습니다. 사용자별 캐시도 분리됩니다.
- 현재 오프라인 큐는 JSON 요청 본문만 지원합니다. 파일 업로드(FormData), 로그인·로그아웃·회원가입, 실시간 채팅(WebSocket)은 큐 대상이 아닙니다. 한 번도 조회하지 않은 데이터는 오프라인에서 표시할 수 없습니다.
- **저장 위치:** 읽기 캐시는 브라우저 Local Storage에 저장됩니다. SQL 장애 중 서버에 도달 가능한 경우, 메모·일정 생성 요청은 서버의 AES-256-GCM 암호화 JSON Outbox 파일에도 영속 저장됩니다. 서버 Outbox는 STORAGE_DIR/json-fallback/state.enc에 저장되며 임시 파일 기록 후 원자적으로 교체됩니다. 브라우저가 완전히 오프라인이면 브라우저 Outbox를 사용합니다.
- **암호화 키:** 서버 Outbox와 세션 캐시를 사용하려면 JSON_FALLBACK_ENCRYPTION_KEY에 64자리 16진수 키가 필요합니다. openssl rand -hex 32로 생성하십시오. 키가 없거나 형식이 틀리면 서버 JSON Outbox는 비활성화됩니다. 키를 잃으면 해당 JSON 파일은 복구할 수 없습니다.
- **허용 범위:** 서버 Outbox는 현재 POST /api/memos, POST /api/calendar만 보관합니다. 결재 승인, 회원·권한 변경, 파일 업로드, 채팅, 삭제 등 권한·순서·트랜잭션 영향이 큰 작업은 SQL 복구 전 차단합니다. 읽기 캐시는 브라우저별이며 완전한 서버 JSON DB 복제본은 아닙니다.
- **인증:** 서버는 정상 로그인 세션을 암호화 JSON 파일에 제한 시간과 함께 캐시합니다. SQL 장애 시 캐시된 세션으로 Outbox 등록만 허용하고, 그 외 업무 변경 API는 차단합니다. 서버 세션 캐시는 계정 잠금·정지·탈퇴 시 제거됩니다.
- **동기화:** SQL이 복구되면 서버 작업이 15초 주기로 순서대로 재생합니다. 각 작업은 Idempotency-Key로 중복 실행을 방지하며, 거부된 요청은 서버 JSON 충돌 목록에 보관됩니다. 작업 재생은 동일한 사용자 세션을 사용하므로 세션이 만료되었거나 취소된 작업은 충돌 처리됩니다.
- **운영 한계:** 파일 기반 Outbox는 단일 API 인스턴스 기준입니다. 여러 API 인스턴스에서 같은 파일을 공유하는 분산 잠금은 제공하지 않습니다. 운영 환경에서는 단일 API 인스턴스 또는 별도 공유 저장소·분산 잠금 구현이 필요합니다. 브라우저 캐시 및 Outbox도 암호화된 DB 대체재가 아니므로 결재·금전 등 고위험 업무의 완전한 오프라인 처리로 간주하면 안 됩니다.


## 계정 보안 및 개인정보 보존

- 비밀번호는 12자 이상이며, 로그인 실패 5회 누적 시 계정을 잠급니다. 잠금은 자동 해제되지 않습니다.
- 잠금 해제는 계정에 이미 등록된 이메일 또는 휴대전화로 OTP를 확인한 뒤 비밀번호를 재설정해야 합니다. OTP는 10분, 재설정 토큰은 15분 유효하며 각각 5회 시도 제한을 적용합니다.
- OTP 코드는 OTP_PEPPER 기반 HMAC으로 저장하며, OTP_PEPPER는 openssl rand -hex 32로 생성한 안정적인 비밀키여야 합니다. 키를 교체하거나 잃으면 발급된 인증 절차가 무효화되므로 백업·비밀정보 관리가 필요합니다. 이메일 발송은 SMTP, 문자 발송은 설정한 SMS HTTP 어댑터를 사용합니다. 발송 공급자를 설정하지 않으면 해당 본인인증 수단은 사용할 수 없습니다.
- 일반 계정 세션은 유휴 30분, 서버 관리자 세션은 유휴 15분, 절대 만료 12시간입니다.
- 탈퇴 즉시 세션을 폐기하고 로그인을 차단합니다. 가입 개인정보는 탈퇴 후 6개월 보관한 뒤 이메일·전화번호·아이디를 익명화합니다. 작성한 메모·결재·대화 등 업무 기록은 삭제하지 않으며 기존 작성자 표시를 유지합니다. 업무 기록을 한 건이라도 작성한 뒤에는 표시 이름 변경을 막아 작성 당시 이름이 유지되도록 합니다.
- 일반 감사 로그와 시스템 오류 로그는 6개월 보관합니다. 개인정보 처리시스템의 주요 개인정보 접근 로그는 1년 보관 후 정리합니다. 적용 법령·업종별 별도 보존 의무가 있으면 해당 기간을 우선 적용해야 합니다.
- 상세 운영 절차와 API 동작은 docs/SECURITY_AND_RECOVERY.md를 참고하십시오.
