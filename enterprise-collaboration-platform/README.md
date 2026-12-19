# NEXORA

**Everything Connected, Work Together.**

NEXORA는 기업과 팀의 게시물, 메모, 전자결재, 채팅, 일정, 파일 및 조직 업무를 통합하는 협업 플랫폼입니다.

## 프로젝트 구성

- `apps/web`: Next.js 15 / React 19 웹 클라이언트
- `apps/api`: NestJS 11 REST API 및 Socket.IO
- `prisma`: Prisma 6 데이터 모델과 초기 데이터
- Database: MySQL 8.4
- Runtime: Node.js 22 LTS / npm workspaces

## 요구 환경

- Node.js 22.x 및 npm 10 이상
- MySQL 8.4 서버(로컬 또는 별도 호스트)
- 메일·문자 본인인증 연동은 공급자 설정 후 사용

Docker는 필수가 아닙니다. 아래 절차는 Docker 없이 로컬 Node.js와 MySQL을 직접 사용하는 방법입니다.

## Docker 없이 실행

1. MySQL 8.4를 설치하고 실행합니다.
2. MySQL에 애플리케이션용 데이터베이스와 최소 권한 계정을 생성합니다.
3. 이 디렉터리에서 환경 파일을 준비합니다.

```bash
cp .env.example .env
```

4. `.env`에서 `DATABASE_URL`, 관리자 초기 계정 비밀번호, `WEB_ORIGIN`, `NEXT_PUBLIC_API_URL`을 실제 개발 환경에 맞게 수정합니다. 예시 비밀번호를 그대로 사용하지 마십시오.
5. 의존성을 설치하고 Prisma Client를 생성합니다.

```bash
npm install
npm run db:generate
```

6. 데이터베이스 스키마를 반영합니다.

```bash
npm run db:push
```

7. API와 웹을 실행합니다. 하나의 터미널에서 통합 실행하거나, 각각 별도 터미널에서 실행할 수 있습니다.

```bash
# API + Web 동시 실행
npm run dev

# 또는 개별 실행
npm run dev:api
npm run dev:web
```

- Web: http://localhost:3000
- API: http://localhost:4000
- Health: http://localhost:4000/api/health

API는 MySQL 연결이 복구될 때까지 재연결을 시도합니다. 최초 연결 시 현재 코드가 Prisma 스키마 반영 및 초기 시드를 실행합니다. 운영 환경에서는 자동 `db push` 대신 검토된 migration 배포 절차를 사용해야 합니다.

## 주요 명령

| 명령 | 설명 |
|---|---|
| `npm run dev` | API와 Web 개발 서버 동시 실행 |
| `npm run dev:api` | NestJS 개발 서버 |
| `npm run dev:web` | Next.js 개발 서버 |
| `npm run build` | API 및 Web 프로덕션 빌드 |
| `npm run db:generate` | Prisma Client 생성 |
| `npm run db:push` | 개발 DB에 스키마 반영 |
| `npm run db:migrate` | 개발 migration 생성 |
| `npm run db:deploy` | migration 배포 |
| `npm run db:seed` | 초기 데이터 생성 |

## 보안 및 운영 주의

- `.env`와 실제 비밀번호·세션 비밀정보를 Git에 커밋하지 마십시오.
- 운영 배포 전 HTTPS, Secure 쿠키, 프록시 신뢰 범위, CORS 허용 출처를 실제 도메인에 맞춰 설정해야 합니다.
- 백업 복구, 권한 우회, 파일 업로드, 세션 만료 및 개인정보 보존 정책을 실제 환경에서 검증해야 합니다.
- 현재 JSON 오프라인 기능은 브라우저 Local Storage 기반 캐시/Outbox입니다. 서버 측 JSON 저장소나 다중 기기 간 오프라인 동기화로 간주하면 안 됩니다.
- Docker Compose 및 Dockerfile은 선택적 개발·배포 구성으로 유지됩니다.

## 상세 문서

기능 범위와 구현 상태는 [애플리케이션 README](./README.md) 및 [개발 상태](./docs/DEVELOPMENT_STATUS.md)를 참고하십시오.
