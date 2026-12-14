# Enterprise Collaboration Platform

기업·팀 통합 협업 플랫폼 초기 개발 프로젝트입니다.

## 구성
- `apps/web`: Next.js 기반 대시보드 목업
- `apps/api`: NestJS API 서버 기본 구조
- `prisma/schema.prisma`: MySQL 데이터 모델 초안
- `docker-compose.yml`: MySQL 및 Redis 개발 환경
- `docs/`: 제작 계획서 및 개발 상태

## 기술 구성(초기안)
Next.js, React, TypeScript, NestJS, MySQL, Prisma, Redis, Docker.

## 상태
현재 단계는 프로젝트 골격과 정적 대시보드 목업입니다. 로그인/세션, 권한 검증, 메모 전달, 전자결재, 실시간 채팅, 일정, 파일 업로드, 감사 로그 API는 아직 구현되지 않았습니다. 운영 배포 전 인증·인가와 보안 검증이 필요합니다.

## 실행
루트에서 `docker compose up -d`로 MySQL과 Redis를 실행합니다. 웹은 `apps/web`, API는 `apps/api` 디렉터리에서 의존성을 설치한 뒤 실행합니다.
