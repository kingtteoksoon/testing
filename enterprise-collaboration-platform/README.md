# Enterprise Collaboration Platform

기업 및 팀 구성원을 위한 웹 기반 협업 플랫폼입니다. Next.js 웹 클라이언트, NestJS API, MySQL 데이터베이스로 구성됩니다.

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

MySQL과 Redis를 먼저 실행한 다음 API와 웹을 각각 실행합니다.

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

- API 프로세스는 MySQL 연결 실패만으로 종료되지 않으며, 5초 간격으로 재연결을 시도합니다.
- `/api/health` 응답의 `database` 필드로 MySQL 연결 상태를 확인합니다.
- 웹 클라이언트는 성공적으로 조회한 GET 응답을 브라우저 Local Storage에 JSON으로 캐시합니다. SQL을 사용할 수 없으면 해당 캐시를 조회합니다.
- SQL 장애 중 발생한 JSON 기반 POST/PUT/PATCH/DELETE 요청은 브라우저 Local Storage의 JSON Outbox에 순서대로 보관하고, SQL 연결 복구를 감지하면 원래 API 요청을 순차 재전송합니다.
- 마지막 로그인 사용자의 표시 정보는 브라우저에 보관하여 오프라인 상태에서도 작업 화면을 열 수 있습니다. 이는 오프라인 인증이 아니며, 서버가 다시 연결되기 전까지 서버 권한 검증이 필요한 작업은 완료된 것으로 간주하지 않습니다.
- 현재 오프라인 Outbox는 JSON 요청 본문만 지원합니다. 파일 업로드(FormData), 로그인·로그아웃·회원가입, 실시간 채팅(WebSocket)은 오프라인 작업 큐 대상이 아닙니다. 캐시되지 않은 데이터도 오프라인에서 조회할 수 없습니다.
- 브라우저 저장소를 삭제하거나 다른 브라우저·기기를 사용하면 해당 기기의 미동기화 JSON 데이터가 사라질 수 있습니다. 운영 전 IndexedDB 기반 저장소, 내보내기/복구, 서버 측 멱등성 키, 충돌 해결 UI를 추가해야 합니다.
- 브라우저 Local Storage는 같은 브라우저 프로필에 저장되는 기기별 저장소이며 서버 파일 시스템의 JSON 파일은 아닙니다. 따라서 여러 사용자가 공유하는 중앙 JSON 저장소로 취급하면 안 됩니다.
