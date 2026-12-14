const cards = [["읽지 않은 메모","12"],["결재 대기","3"],["오늘의 일정","5"],["참여 중인 채팅","8"]];
const menu = ["대시보드","메모","전자결재","채팅","캘린더","조직도","파일","설정"];
export default function Home() {
  return <main className="layout">
    <aside><h2>EC PLATFORM</h2><p className="workspace">WORKSPACE　/　내 회사</p>
      <nav>{menu.map((m,i)=><a className={i===0?"active":""} href="#" key={m}>{m}</a>)}</nav>
      <p className="user">김　사용자 · 일반 회원</p>
    </aside>
    <section className="main"><header><span>워크스페이스 / 대시보드</span><span>검색　　알림　　김</span></header>
      <div className="page"><div className="welcome"><div><small>WORKSPACE OVERVIEW</small><h1>업무 현황</h1><p>오늘 처리해야 할 업무와 주요 소식을 확인하세요.</p></div><button>＋ 새 메모 작성</button></div>
        <div className="stats">{cards.map(([a,b])=><article key={a}><span>{a}</span><strong>{b}</strong><small>현재 워크스페이스 기준</small></article>)}</div>
        <div className="grid"><article><h3>최근 메모</h3><p>신규 프로젝트 킥오프 일정 공유 <small>기획팀 · 10:24</small></p><p>이번 주 디자인 검토 요청 <small>디자인팀 · 어제</small></p><p>서버 점검 작업 안내 <small>개발팀 · 어제</small></p></article>
        <article><h3>결재 현황</h3><p>장비 구매 요청서 <small>결재 대기</small></p><p>외근 신청서 <small>결재 대기</small></p><p>업무 협조 요청서 <small>결재 대기</small></p></article>
        <article><h3>다가오는 일정</h3><p>15일　주간 팀 회의 <small>10:00 - 11:00</small></p><p>16일　프로젝트 중간 리뷰 <small>14:00 - 15:30</small></p></article>
        <article><h3>안내</h3><p>플랫폼 개발 초기 화면입니다.</p><small>실제 데이터와 기능은 백엔드 연동 이후 제공됩니다.</small></article></div>
        <footer>Enterprise Collaboration Platform <span>초기 개발 화면 · 데이터 미연동</span></footer>
      </div></section></main>;
}
