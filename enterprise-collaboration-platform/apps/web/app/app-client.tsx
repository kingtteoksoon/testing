"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
type Row = Record<string, any>;
const date = (v: any) => v ? new Date(v).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" }) : "-";
const errText = (e: any) => e?.message ?? "요청을 처리하지 못했습니다.";

export default function AppClient() {
  const [user,setUser]=useState<Row|null>(null), [authMode,setAuthMode]=useState<"login"|"register">("login");
  const [form,setForm]=useState<Row>({}), [section,setSection]=useState("대시보드");
  const [data,setData]=useState<Row[]>([]), [selected,setSelected]=useState<Row|null>(null);
  const [detail,setDetail]=useState<Row|null>(null), [query,setQuery]=useState("");
  const [result,setResult]=useState<Row|null>(null), [notice,setNotice]=useState("");
  const [activeRoom,setActiveRoom]=useState<string>(""), [messages,setMessages]=useState<Row[]>([]);
  const [socket,setSocket]=useState<Socket|null>(null), [busy,setBusy]=useState(false);
  const roles: string[] = user?.roles ?? [];
  const canAdmin = roles.some(x=>["SUPER_ADMIN","COMPANY_ADMIN"].includes(x));
  const canServer = roles.includes("SERVER_ADMIN");
  const setField=(k:string,v:any)=>setForm((s:Row)=>({...s,[k]:v}));
  const api=useCallback(async (path:string, init:RequestInit={})=>{
    const res=await fetch(API+path,{...init,credentials:"include",headers:{...(init.body instanceof FormData?{}:{"Content-Type":"application/json"}),...(init.headers??{})}});
    const body=await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(body.message ?? "서버 요청 오류");
    return body;
  },[]);
  const flash=(s:string)=>{setNotice(s); window.setTimeout(()=>setNotice(""),3500);};
  const loadUser=useCallback(async()=>{try{setUser(await api("/api/auth/me"));}catch{setUser(null);}},[api]);
  useEffect(()=>{loadUser();},[loadUser]);
  const load=useCallback(async()=>{
    setBusy(true); setSelected(null); setDetail(null); setResult(null);
    try {
      const map:Record<string,string>={"메모":"/api/memos","전자결재":"/api/approvals","채팅":"/api/chats","캘린더":"/api/calendar","조직도":"/api/organization","알림":"/api/notifications","회원 관리":"/api/users"};
      if(map[section]) setData(await api(map[section]));
      else if(section==="서버 관리" && canServer){const [m,l]=await Promise.all([api("/api/admin/metrics"),api("/api/admin/audit-logs")]);setResult(m);setData(l);}
      else setData([]);
    } catch(e){flash(errText(e));} finally{setBusy(false);}
  },[api,section,canServer]);
  useEffect(()=>{if(user) load();},[user,section,load]);
  useEffect(()=>{
    if(!user || !activeRoom) return;
    const s=io(API+"/chat",{withCredentials:true,transports:["websocket","polling"]});
    setSocket(s);
    s.on("connect",()=>s.emit("room:join",{roomId:activeRoom}));
    s.on("message:new",(m:Row)=>setMessages(old=>old.some(x=>String(x.id)===String(m.id))?old:[...old,m]));
    return ()=>{s.disconnect();setSocket(null);};
  },[user,activeRoom]);
  const auth=async(e:any)=>{
    e.preventDefault(); setBusy(true);
    try{
      if(authMode==="register"){
        await api("/api/auth/register",{method:"POST",body:JSON.stringify(form)});
        flash("가입 신청이 완료되었습니다. 관리자 승인 후 로그인할 수 있습니다."); setAuthMode("login");
      }else{
        await api("/api/auth/login",{method:"POST",body:JSON.stringify(form)}); await loadUser(); flash("로그인되었습니다.");
      }
    }catch(e){flash(errText(e));}finally{setBusy(false);}
  };
  const logout=async()=>{await api("/api/auth/logout",{method:"POST"});setUser(null);setSection("대시보드");};
  const action=async(path:string,method="POST",body?:any)=>{
    try{await api(path,{method,body:body===undefined?undefined:JSON.stringify(body)});flash("처리되었습니다.");await load();return true;}
    catch(e){flash(errText(e));return false;}
  };
  const openMemo=async(id:string)=>{try{setDetail(await api("/api/memos/"+id));}catch(e){flash(errText(e));}};
  const openChat=async(id:string)=>{setActiveRoom(id);try{setMessages(await api("/api/chats/"+id+"/messages"));}catch(e){flash(errText(e));}};
  const submitForm=async(path:string,body:Row,after?:()=>void)=>{
    const ok=await action(path,"POST",body);if(ok){setForm({});after?.();}
  };
  const nav=["대시보드","메모","전자결재","채팅","캘린더","조직도","통합 검색","알림",...(canAdmin?["회원 관리","조직 관리"]:[]),...(canServer?["서버 관리"]:[])];

  if(!user) return <main className="authShell"><section className="authCard"><div className="brandMark">EC</div><p className="eyebrow">ENTERPRISE WORKSPACE</p><h1>협업을 하나의 흐름으로</h1><p className="muted">업무 전달부터 결재, 일정, 대화까지 한곳에서 관리합니다.</p>
    <div className="tabs"><button className={authMode==="login"?"chosen":""} onClick={()=>setAuthMode("login")}>로그인</button><button className={authMode==="register"?"chosen":""} onClick={()=>setAuthMode("register")}>회원가입</button></div>
    <form onSubmit={auth} className="stack"><label>아이디<input required value={form.username??""} onChange={e=>setField("username",e.target.value)} /></label>
      {authMode==="register"&&<><label>이름<input required value={form.displayName??""} onChange={e=>setField("displayName",e.target.value)} /></label><label>이메일<input type="email" value={form.email??""} onChange={e=>setField("email",e.target.value)} /></label></>}
      <label>비밀번호<input required type="password" value={form.password??""} onChange={e=>setField("password",e.target.value)} /></label>
      {authMode==="register"&&<small className="muted">비밀번호는 10자 이상이어야 합니다. 가입 후 관리자 승인이 필요합니다.</small>}
      <button className="primary wide" disabled={busy}>{busy?"처리 중...":authMode==="login"?"로그인":"가입 신청"}</button>
    </form><small className="muted">승인 대기 계정은 승인 완료 전까지 서비스를 이용할 수 없습니다.</small></section>{notice&&<div className="toast">{notice}</div>}</main>;

  return <main className="shell">
    <aside className="sidebar"><div className="logo"><span>EC</span><div><b>EC PLATFORM</b><small>WORKSPACE</small></div></div>
      <div className="workspaceTag">내 회사 <span>⌄</span></div><small className="navCaption">WORKSPACE</small>
      <nav>{nav.map(n=><button key={n} className={section===n?"navActive":""} onClick={()=>{setSection(n);setForm({});setActiveRoom("");}}><i>{({"대시보드":"▦","메모":"▤","전자결재":"✓","채팅":"◌","캘린더":"▦","조직도":"⌘","통합 검색":"⌕","알림":"♢","회원 관리":"♙","조직 관리":"▥","서버 관리":"⚙"} as any)[n]}</i>{n}</button>)}</nav>
      <div className="sideUser"><div className="avatar">{user.displayName?.slice(0,1)}</div><div><b>{user.displayName}</b><small>{roles.join(" · ")}</small></div><button onClick={logout}>↗</button></div>
    </aside>
    <section className="mainArea"><header className="topbar"><div><span className="crumb">워크스페이스</span><b> / {section}</b></div><div className="topRight"><form onSubmit={e=>{e.preventDefault();setSection("통합 검색");}}><input placeholder="전체 검색" value={query} onChange={e=>setQuery(e.target.value)}/><button>⌕</button></form><button className="iconButton" onClick={()=>setSection("알림")}>♢</button><div className="avatar smallAvatar">{user.displayName?.slice(0,1)}</div></div></header>
      <div className="content">
        {section==="대시보드"&&<Dashboard api={api} setSection={setSection} flash={flash}/>}
        {section==="메모"&&<><div className="heading"><div><p className="eyebrow">WORK COMMUNICATION</p><h1>업무 메모</h1><p>업무 내용을 작성하고 필요한 구성원에게 전달합니다.</p></div></div>
          <div className="twoCol"><section className="panel"><h3>새 메모 작성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/memos",{title:form.title,content:form.content,recipientIds:(form.recipientIds??"").split(",").map((x:string)=>x.trim()).filter(Boolean)});}}>
            <label>제목<input required value={form.title??""} onChange={e=>setField("title",e.target.value)}/></label><label>내용<textarea required rows={5} value={form.content??""} onChange={e=>setField("content",e.target.value)}/></label><label>수신자 사용자 ID<input placeholder="예: 2, 5 (쉼표 구분)" value={form.recipientIds??""} onChange={e=>setField("recipientIds",e.target.value)}/></label><button className="primary">메모 전달</button></form></section>
            <section className="panel"><div className="panelHead"><h3>메모 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(m=><button className="listRow" key={m.id} onClick={()=>openMemo(String(m.id))}><span><b>{m.title}</b><small>{m.author?.displayName??"작성자"} · {date(m.createdAt)}</small></span><span className="arrow">→</span></button>)}{!data.length&&<Empty/>}</section></div>
          {detail&&<section className="panel detailPanel"><div className="panelHead"><div><p className="eyebrow">MEMO DETAIL</p><h2>{detail.title}</h2></div><button className="subtle" onClick={()=>setDetail(null)}>닫기</button></div><p className="muted">작성자 {detail.author?.displayName} · {date(detail.createdAt)}</p><p className="memoBody">{detail.content}</p>
            <div className="panelHead"><h3>수신자</h3><span className="muted">{detail.recipients?.length??0}명</span></div><div className="chips">{detail.recipients?.map((r:Row)=><span key={r.id}>{r.user?.displayName} {r.readAt?"· 열람":"· 미열람"}</span>)}</div>
            <form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/recipients","POST",{userIds:(form.addRecipients??"").split(",").map((x:string)=>x.trim()).filter(Boolean)}).then(()=>openMemo(String(detail.id)));}}><input placeholder="수신자 ID 추가" value={form.addRecipients??""} onChange={e=>setField("addRecipients",e.target.value)}/><button className="secondary">수신자 추가</button></form>
            <form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/forward","POST",{userId:form.forwardTo}).then(()=>openMemo(String(detail.id)));}}><input placeholder="재전달할 사용자 ID" value={form.forwardTo??""} onChange={e=>setField("forwardTo",e.target.value)}/><button className="secondary">재전달</button></form>
            <h3>첨부 파일</h3><input type="file" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;const fd=new FormData();fd.append("file",f);try{await api("/api/memos/"+detail.id+"/files",{method:"POST",body:fd});await openMemo(String(detail.id));flash("파일이 업로드되었습니다.");}catch(x){flash(errText(x));}}}/><div className="chips">{detail.files?.map((f:Row)=><a key={f.id} href={API+"/api/files/"+f.id} target="_blank" rel="noreferrer">{f.originalName} ({Math.round(Number(f.size)/1024)} KB)</a>)}</div>
            <h3>의견</h3>{detail.opinions?.map((o:Row)=><div className="opinion" key={o.id}><b>{o.author?.displayName}</b><small>{date(o.createdAt)}</small><p>{o.content}</p></div>)}<form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/opinions","POST",{content:form.opinion}).then(()=>{setForm({});openMemo(String(detail.id));});}}><input placeholder="의견 작성" value={form.opinion??""} onChange={e=>setField("opinion",e.target.value)}/><button className="primary">등록</button></form>
            <button className="danger" onClick={()=>action("/api/memos/"+detail.id,"DELETE").then(()=>setDetail(null))}>메모 삭제</button>
          </section>}</>}
        {section==="전자결재"&&<><div className="heading"><div><p className="eyebrow">APPROVAL WORKFLOW</p><h1>전자결재</h1><p>결재선을 지정하고 순서에 따라 승인 또는 반려합니다.</p></div></div><div className="twoCol"><section className="panel"><h3>결재 문서 작성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/approvals",{title:form.title,content:form.content,approverIds:(form.approverIds??"").split(",").map((x:string)=>x.trim()).filter(Boolean)});}}><label>문서 제목<input required value={form.title??""} onChange={e=>setField("title",e.target.value)}/></label><label>내용<textarea rows={5} required value={form.content??""} onChange={e=>setField("content",e.target.value)}/></label><label>결재자 ID (순서대로 쉼표 구분)<input required placeholder="예: 3, 7, 9" value={form.approverIds??""} onChange={e=>setField("approverIds",e.target.value)}/></label><button className="primary">임시 저장</button></form></section><section className="panel"><div className="panelHead"><h3>문서 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(d=><article className="approvalRow" key={d.id}><div><b>{d.title}</b><small>{d.author?.displayName} · {date(d.createdAt)}</small><span className="status">{d.status}</span><small>결재선: {d.lines?.map((l:Row)=>l.approver?.displayName+" "+(l.action??"대기")).join(" → ")}</small></div><div className="actions">{d.authorId===user.id&&d.status==="DRAFT"&&<button className="secondary" onClick={()=>action("/api/approvals/"+d.id+"/submit").then(load)}>상신</button>}{d.lines?.some((l:Row)=>l.approverId===user.id&&!l.action)&&["PENDING","IN_PROGRESS"].includes(d.status)&&<><button className="secondary" onClick={()=>action("/api/approvals/"+d.id+"/act","POST",{action:"APPROVE"}).then(load)}>승인</button><button className="danger" onClick={()=>action("/api/approvals/"+d.id+"/act","POST",{action:"REJECT"}).then(load)}>반려</button></>}</div></article>)}{!data.length&&<Empty/>}</section></div></>}
        {section==="채팅"&&<><div className="heading"><div><p className="eyebrow">REALTIME MESSAGING</p><h1>팀 채팅</h1><p>실시간 메시지를 주고받습니다.</p></div></div><div className="chatLayout"><section className="panel roomList"><div className="panelHead"><h3>채팅방</h3><button className="subtle" onClick={load}>↻</button></div><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/chats",{name:form.roomName,userIds:(form.roomUsers??"").split(",").map((x:string)=>x.trim()).filter(Boolean)},load);}}><input placeholder="채팅방 이름" value={form.roomName??""} onChange={e=>setField("roomName",e.target.value)}/><input placeholder="초대할 사용자 ID" value={form.roomUsers??""} onChange={e=>setField("roomUsers",e.target.value)}/><button className="secondary">채팅방 생성</button></form>{data.map(r=><button key={r.id} className={"listRow "+(activeRoom===String(r.id)?"selected":"")} onClick={()=>openChat(String(r.id))}><b>{r.name??"그룹 채팅 "+r.id}</b><small>{r.members?.map((m:Row)=>m.user?.displayName).join(", ")}</small></button>)}</section><section className="panel chatWindow"><div className="panelHead"><h3>{data.find(r=>String(r.id)===activeRoom)?.name??"대화를 선택하세요"}</h3><span className="liveDot">● 실시간 연결</span></div><div className="messages">{messages.map(m=><div className={"message "+(String(m.senderId)===String(user.id)?"mine":"")} key={m.id}><b>{m.sender?.displayName??"사용자"}</b><p>{m.content}</p><small>{date(m.createdAt)}</small></div>)}</div><form className="inlineForm" onSubmit={e=>{e.preventDefault();if(!activeRoom||!form.message)return;if(socket?.connected){socket.emit("message:send",{roomId:activeRoom,content:form.message},(r:any)=>{if(!r?.ok)flash(r?.message??"전송 실패");});}else{action("/api/chats/"+activeRoom+"/messages","POST",{content:form.message}).then(async()=>setMessages(await api("/api/chats/"+activeRoom+"/messages")));}setField("message","");}}><input disabled={!activeRoom} placeholder="메시지를 입력하세요" value={form.message??""} onChange={e=>setField("message",e.target.value)}/><button className="primary" disabled={!activeRoom}>전송</button></form></section></div></>}
        {section==="캘린더"&&<><div className="heading"><div><p className="eyebrow">SCHEDULE</p><h1>캘린더</h1><p>개인·팀·부서·기업 일정을 관리합니다.</p></div></div><section className="panel"><h3>일정 등록</h3><form className="inlineForm wrap" onSubmit={e=>{e.preventDefault();submitForm("/api/calendar",{title:form.title,description:form.description,scope:form.scope??"PERSONAL",startsAt:form.startsAt,endsAt:form.endsAt,location:form.location});}}><input required placeholder="일정 제목" value={form.title??""} onChange={e=>setField("title",e.target.value)}/><select value={form.scope??"PERSONAL"} onChange={e=>setField("scope",e.target.value)}><option value="PERSONAL">개인</option><option value="TEAM">팀</option><option value="DEPARTMENT">부서</option><option value="COMPANY">기업</option></select><input required type="datetime-local" value={form.startsAt??""} onChange={e=>setField("startsAt",e.target.value)}/><input required type="datetime-local" value={form.endsAt??""} onChange={e=>setField("endsAt",e.target.value)}/><input placeholder="장소" value={form.location??""} onChange={e=>setField("location",e.target.value)}/><button className="primary">등록</button></form></section><section className="panel"><h3>일정 목록</h3>{data.map(ev=><div className="listRow" key={ev.id}><span><b>{ev.title}</b><small>{date(ev.startsAt)} – {date(ev.endsAt)} · {ev.scope} · {ev.location??"장소 미정"}</small></span><button className="danger" onClick={()=>action("/api/calendar/"+ev.id,"DELETE")}>삭제</button></div>)}{!data.length&&<Empty/>}</section></>}
        {section==="조직도"&&<><div className="heading"><div><p className="eyebrow">ORGANIZATION</p><h1>조직도</h1><p>부서, 팀, 구성원 정보를 확인합니다.</p></div></div>{data.map(d=><section className="panel" key={d.id}><h2>{d.name}</h2><p className="muted">{d.description}</p><div className="orgGrid">{d.users?.map((u:Row)=><span className="person" key={u.id}>{u.displayName} <small>{u.status}</small></span>)}</div>{d.teams?.map((t:Row)=><div className="teamBlock" key={t.id}><h3>{t.name}</h3><div className="orgGrid">{t.users?.map((u:Row)=><span className="person" key={u.id}>{u.displayName}</span>)}</div></div>)}</section>)}</>}
        {section==="통합 검색"&&<><div className="heading"><div><p className="eyebrow">GLOBAL SEARCH</p><h1>통합 검색</h1><p>접근 가능한 메모, 결재 문서, 구성원을 검색합니다.</p></div></div><form className="searchForm" onSubmit={async e=>{e.preventDefault();try{setResult(await api("/api/search?q="+encodeURIComponent(query)));}catch(x){flash(errText(x));}}}><input placeholder="검색어 입력" value={query} onChange={e=>setQuery(e.target.value)}/><button className="primary">검색</button></form>{result&&<div className="threeCol">{(["memos","approvals","users"] as const).map(k=><section className="panel" key={k}><h3>{{memos:"메모",approvals:"전자결재",users:"구성원"}[k]}</h3>{result[k]?.map((x:Row)=><div className="listRow" key={x.id}><b>{x.title??x.displayName}</b><small>{x.status??x.username??date(x.createdAt)}</small></div>)}</section>)}</div>}</>}
        {section==="알림"&&<><div className="heading"><div><p className="eyebrow">NOTIFICATIONS</p><h1>알림</h1><p>메모 수신, 결재 및 시스템 알림입니다.</p></div><button className="secondary" onClick={()=>action("/api/notifications/read-all","PUT")}>모두 읽음</button></div><section className="panel">{data.map(n=><div className={"listRow "+(!n.readAt?"unread":"")} key={n.id}><span><b>{n.title}</b><small>{n.body} · {date(n.createdAt)}</small></span>{!n.readAt&&<button className="secondary" onClick={()=>action("/api/notifications/"+n.id+"/read","PUT")}>읽음</button>}</div>)}{!data.length&&<Empty/>}</section></>}
        {section==="회원 관리"&&<><div className="heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>회원 관리</h1><p>가입 승인 및 계정 상태를 관리합니다.</p></div></div><section className="panel"><div className="panelHead"><h3>회원 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(u=><div className="listRow" key={u.id}><span><b>{u.displayName} ({u.username})</b><small>{u.email??"이메일 없음"} · {u.status} · ID {u.id}</small></span><div className="actions">{u.status==="PENDING"&&<><button className="secondary" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"APPROVED"})}>승인</button><button className="danger" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"REJECTED"})}>반려</button></>}{u.status==="APPROVED"&&<button className="danger" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"SUSPENDED"})}>정지</button>}</div></div>)}</section></>}
        {section==="조직 관리"&&<><div className="heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>조직 관리</h1><p>부서 및 팀을 생성합니다.</p></div></div><div className="twoCol"><section className="panel"><h3>부서 생성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/departments",{name:form.name,description:form.description});}}><label>부서명<input value={form.name??""} onChange={e=>setField("name",e.target.value)}/></label><label>설명<textarea value={form.description??""} onChange={e=>setField("description",e.target.value)}/></label><button className="primary">부서 생성</button></form></section><section className="panel"><h3>팀 생성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/teams",{name:form.teamName,departmentId:form.departmentId});}}><label>팀명<input value={form.teamName??""} onChange={e=>setField("teamName",e.target.value)}/></label><label>부서 ID<input value={form.departmentId??""} onChange={e=>setField("departmentId",e.target.value)}/></label><button className="primary">팀 생성</button></form></section></div></>}
        {section==="서버 관리"&&canServer&&<><div className="heading"><div><p className="eyebrow">SERVER OPERATIONS</p><h1>서버 관리자</h1><p>서비스 계정과 분리된 운영 정보 및 전체 활동 로그입니다.</p></div></div><div className="statsGrid">{Object.entries(result??{}).map(([k,v])=><article className="statCard" key={k}><small>{k}</small><b>{String(v)}</b></article>)}</div><section className="panel"><h3>활동 로그 (최근 500건)</h3>{data.map(l=><div className="listRow" key={l.id}><span><b>{l.action}</b><small>{l.actor?.displayName??"시스템"} · {l.targetType} #{l.targetId} · {date(l.createdAt)} · {l.ipAddress}</small></span></div>)}</section></>}
        {busy&&<div className="loading">불러오는 중...</div>}
      </div>
    </section>
    {notice&&<div className="toast">{notice}</div>}
  </main>;
}

function Empty(){return <div className="empty">표시할 데이터가 없습니다.</div>;}
function Dashboard({api,setSection,flash}:{api:(p:string,i?:RequestInit)=>Promise<any>,setSection:(s:string)=>void,flash:(s:string)=>void}){
 const [me,setMe]=useState<Row|null>(null),[memos,setMemos]=useState<Row[]>([]),[approvals,setApprovals]=useState<Row[]>([]),[events,setEvents]=useState<Row[]>([]),[notices,setNotices]=useState<Row[]>([]);
 useEffect(()=>{Promise.all([api("/api/auth/me"),api("/api/memos"),api("/api/approvals"),api("/api/calendar"),api("/api/notifications")]).then(([u,m,a,e,n])=>{setMe(u);setMemos(m);setApprovals(a);setEvents(e);setNotices(n);}).catch(e=>flash(errText(e)));},[api,flash]);
 const unread=memos.filter(m=>m.recipients?.some((r:Row)=>String(r.userId)===String(me?.id)&&!r.readAt)).length;
 const pending=approvals.filter(d=>d.lines?.some((l:Row)=>String(l.approverId)===String(me?.id)&&!l.action)).length;
 return <><div className="heading"><div><p className="eyebrow">WORKSPACE OVERVIEW</p><h1>{me?.displayName}님, 업무 현황입니다.</h1><p>오늘 처리해야 할 업무와 최근 소식을 확인하세요.</p></div><button className="primary" onClick={()=>setSection("메모")}>＋ 새 메모</button></div>
  <div className="statsGrid"><article className="statCard"><small>읽지 않은 메모</small><b>{unread}</b><button onClick={()=>setSection("메모")}>메모 확인 →</button></article><article className="statCard"><small>내 결재 대기</small><b>{pending}</b><button onClick={()=>setSection("전자결재")}>결재함 →</button></article><article className="statCard"><small>다가오는 일정</small><b>{events.length}</b><button onClick={()=>setSection("캘린더")}>캘린더 →</button></article><article className="statCard"><small>읽지 않은 알림</small><b>{notices.filter(n=>!n.readAt).length}</b><button onClick={()=>setSection("알림")}>알림 확인 →</button></article></div>
  <div className="twoCol"><section className="panel"><div className="panelHead"><h3>최근 메모</h3><button className="subtle" onClick={()=>setSection("메모")}>전체 보기</button></div>{memos.slice(0,5).map(m=><div className="listRow" key={m.id}><span><b>{m.title}</b><small>{m.author?.displayName} · {date(m.createdAt)}</small></span></div>)}{!memos.length&&<Empty/>}</section><section className="panel"><div className="panelHead"><h3>결재 진행 현황</h3><button className="subtle" onClick={()=>setSection("전자결재")}>전체 보기</button></div>{approvals.slice(0,5).map(d=><div className="listRow" key={d.id}><span><b>{d.title}</b><small>{d.status} · {date(d.createdAt)}</small></span></div>)}{!approvals.length&&<Empty/>}</section><section className="panel"><div className="panelHead"><h3>다가오는 일정</h3><button className="subtle" onClick={()=>setSection("캘린더")}>캘린더</button></div>{events.slice(0,5).map(e=><div className="listRow" key={e.id}><span><b>{e.title}</b><small>{date(e.startsAt)} · {e.scope}</small></span></div>)}{!events.length&&<Empty/>}</section><section className="panel"><div className="panelHead"><h3>최근 알림</h3><button className="subtle" onClick={()=>setSection("알림")}>전체 보기</button></div>{notices.slice(0,5).map(n=><div className="listRow" key={n.id}><span><b>{n.title}</b><small>{date(n.createdAt)}</small></span></div>)}{!notices.length&&<Empty/>}</section></div></>;
}
