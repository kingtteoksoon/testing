"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const JSON_CACHE_PREFIX = "ecp:json:v1:";
const OFFLINE_QUEUE_KEY = "ecp:json:v1:outbox";
const OFFLINE_CONFLICT_KEY = "ecp:json:v1:conflicts";
const OFFLINE_USER_KEY = "ecp:json:v1:last-user";
const AUTH_PATH = (path:string) => path.startsWith("/api/auth/");
let offlineSyncInProgress = false;
type Row = Record<string, any>;
const date = (v: any) => v ? new Date(v).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" }) : "-";
const errText = (e: any) => e?.message ?? "요청을 처리하지 못했습니다.";

export default function AppClient() {
  const [user,setUser]=useState<Row|null>(null), [authMode,setAuthMode]=useState<"login"|"register"|"recover">("login");
  const [form,setForm]=useState<Row>({}), [section,setSection]=useState("대시보드"), [memoBox,setMemoBox]=useState("all"), [approvalFilter,setApprovalFilter]=useState("ALL");
  const [recoveryStep,setRecoveryStep]=useState<"request"|"verify"|"reset">("request");
  const [recoveryChallengeId,setRecoveryChallengeId]=useState("");
  const [recoveryResetToken,setRecoveryResetToken]=useState("");
  const [data,setData]=useState<Row[]>([]), [selected,setSelected]=useState<Row|null>(null);
  const [detail,setDetail]=useState<Row|null>(null), [query,setQuery]=useState("");
  const [result,setResult]=useState<Row|null>(null), [notice,setNotice]=useState("");
  const [storageMode,setStorageMode]=useState<"sql"|"json"|"syncing">("sql"), [queuedCount,setQueuedCount]=useState(0), [conflictCount,setConflictCount]=useState(0);
  const [activeRoom,setActiveRoom]=useState<string>(""), [messages,setMessages]=useState<Row[]>([]), [roomReaders,setRoomReaders]=useState<Row[]>([]);
  const [socket,setSocket]=useState<Socket|null>(null), [busy,setBusy]=useState(false), [calendarMode,setCalendarMode]=useState<"month"|"week">("month"), [calendarCursor,setCalendarCursor]=useState(new Date().toISOString().slice(0,10));
  const calendarGrid = useMemo(()=>{
    const focus=new Date(calendarCursor+"T12:00:00");
    let start:Date;
    if(calendarMode==="month"){const first=new Date(focus.getFullYear(),focus.getMonth(),1);start=new Date(first);start.setDate(first.getDate()-((first.getDay()+6)%7));}
    else {start=new Date(focus);start.setDate(focus.getDate()-((focus.getDay()+6)%7));}
    const count=calendarMode==="month"?42:7;
    return Array.from({length:count},(_,i)=>{const d=new Date(start);d.setDate(start.getDate()+i);return d;});
  },[calendarCursor,calendarMode]);
  const roles: string[] = user?.roles ?? [];
  const canAdmin = roles.some(x=>["SUPER_ADMIN","COMPANY_ADMIN"].includes(x));
  const canServer = roles.includes("SERVER_ADMIN");
  const canDept = roles.includes("DEPARTMENT_HEAD");
  const canTeam = roles.includes("TEAM_LEADER");
  const isServerOnly = canServer && !roles.some(r=>["SUPER_ADMIN","COMPANY_ADMIN","DEPARTMENT_HEAD","TEAM_LEADER","MEMBER"].includes(r));
  const setField=(k:string,v:any)=>setForm((s:Row)=>({...s,[k]:v}));
  const api=useCallback(async (path:string, init:RequestInit={})=>{
    const method=(init.method??"GET").toUpperCase();
    const isRead=method==="GET" || method==="HEAD";
    const isJsonWrite=!isRead && !(init.body instanceof FormData) && !AUTH_PATH(path);
    const identity=(()=>{try{return JSON.parse(localStorage.getItem(OFFLINE_USER_KEY)??"null");}catch{return null;}})();
    const cacheKey=JSON_CACHE_PREFIX+"cache:"+(identity?.id??"anonymous")+":"+path;
    const queueKey=OFFLINE_QUEUE_KEY+":"+(identity?.id??"anonymous");
    const conflictKey=OFFLINE_CONFLICT_KEY+":"+(identity?.id??"anonymous");
    const readQueue=():Row[]=>{try{return JSON.parse(localStorage.getItem(queueKey)??"[]");}catch{return[];}};
    const saveQueue=(items:Row[])=>{localStorage.setItem(queueKey,JSON.stringify(items));setQueuedCount(items.length);};
    const request=(url:string, options:RequestInit={})=>fetch(url,{...options,credentials:"include",headers:{...(options.body instanceof FormData?{}:{"Content-Type":"application/json"}),...(options.headers??{})}});
    const syncQueue=async()=>{
      if(offlineSyncInProgress)return;
      offlineSyncInProgress=true;
      try{
      const items=readQueue();
      if(!identity?.id){setStorageMode("sql");return;}
      if(!items.length){setStorageMode("sql");return;}
      setStorageMode("syncing");
      for(let index=0;index<items.length;index++){
        const item=items[index];
        try{
          const response=await request(API+item.path,{method:item.method,body:item.body,headers:{"Idempotency-Key":item.id}});
          if(response.status===403||response.status===400||response.status===404||response.status===409||response.status===422||response.status>=500){
            const body=await response.json().catch(()=>({}));
            let conflicts:Row[]=[];try{conflicts=JSON.parse(localStorage.getItem(conflictKey)??"[]");}catch{}
            conflicts.push({...item,status:response.status,error:body.message??"동기화 충돌",failedAt:new Date().toISOString()});
            localStorage.setItem(conflictKey,JSON.stringify(conflicts));setConflictCount(conflicts.length);
            items.shift();saveQueue(items);index--;continue;
          }
          if(!response.ok)throw new Error("sync paused");
          items.shift();saveQueue(items);index--;
        }catch{setStorageMode("json");return;}
      }
      setStorageMode("sql");
      } finally { offlineSyncInProgress=false; }
    };
    try{
      const res=await request(API+path,init);
      const body=await res.json().catch(()=>({}));
      if(!res.ok){
        if(isJsonWrite && res.status>=500){
          const health=await request(API+"/api/health").then(r=>r.json()).catch(()=>null);
          if(health?.database==="disconnected")throw new TypeError("database offline");
        }
        throw new Error(body.message ?? "서버 요청 오류");
      }
      if(isRead)localStorage.setItem(cacheKey,JSON.stringify(body));
      if(path==="/api/health"){
        if(body.serverOutbox){setQueuedCount(body.serverOutbox.pending??0);setConflictCount(body.serverOutbox.conflicts??0);}
        if(body.database==="connected"){setStorageMode("sql");await syncQueue();}else{setStorageMode("json");}
      }
      return body;
    }catch(error:any){
      if(isRead){
        const cached=localStorage.getItem(cacheKey);
        if(cached!==null){setStorageMode("json");return JSON.parse(cached);}
      }
      if(isJsonWrite && (error instanceof TypeError || /database offline/i.test(error?.message??""))){
        if(!identity?.id)throw new Error("오프라인 저장은 로그인 사용자의 데이터에만 허용됩니다.");
        const id=typeof crypto!=="undefined"&&"randomUUID" in crypto?crypto.randomUUID():String(Date.now())+"-"+Math.random().toString(36).slice(2);
        const payload=typeof init.body==="string"?JSON.parse(init.body):{};
        try{
          const serverResponse=await request(API+"/api/offline/outbox",{method:"POST",body:JSON.stringify({path,method,body:payload,idempotencyKey:id})});
          const serverBody=await serverResponse.json().catch(()=>({}));
          if(serverResponse.ok && serverBody.queued){
            setStorageMode("json");
            setQueuedCount(current=>current+1);
            return serverBody;
          }
        }catch{/* Keep a browser-side queue if the API host itself is unreachable. */}
        const items=readQueue();
        items.push({id,userId:String(identity.id),path,method,body:JSON.stringify(payload),createdAt:new Date().toISOString()});
        saveQueue(items);setStorageMode("json");
        return {queued:true,offlineId:id,message:"JSON 오프라인 저장소에 보관했습니다. SQL 연결 복구 후 동기화됩니다."};
      }
      throw error;
    }
  },[]);
  const flash=(s:string)=>{setNotice(s); window.setTimeout(()=>setNotice(""),3500);};
  const loadUser=useCallback(async()=>{try{const u=await api("/api/auth/me");setUser(u);localStorage.setItem(OFFLINE_USER_KEY,JSON.stringify(u));if(u.roles?.includes("SERVER_ADMIN")&&!u.roles.some((r:string)=>["SUPER_ADMIN","COMPANY_ADMIN","DEPARTMENT_HEAD","TEAM_LEADER","MEMBER"].includes(r)))setSection("서버 관리");}catch{try{const cached=localStorage.getItem(OFFLINE_USER_KEY);if(cached){setUser(JSON.parse(cached));setStorageMode("json");}else setUser(null);}catch{setUser(null);}}},[api]);
  useEffect(()=>{loadUser();},[loadUser]);
  useEffect(()=>{
    try{const identity=JSON.parse(localStorage.getItem(OFFLINE_USER_KEY)??"null");const queueKey=OFFLINE_QUEUE_KEY+":"+(identity?.id??"anonymous");const conflictKey=OFFLINE_CONFLICT_KEY+":"+(identity?.id??"anonymous");const pending=JSON.parse(localStorage.getItem(queueKey)??"[]");setQueuedCount(Array.isArray(pending)?pending.length:0);const conflicts=JSON.parse(localStorage.getItem(conflictKey)??"[]");setConflictCount(Array.isArray(conflicts)?conflicts.length:0);}catch{setQueuedCount(0);setConflictCount(0);}
    const timer=window.setInterval(()=>{void api("/api/health").catch(()=>setStorageMode("json"));},10000);
    void api("/api/health").catch(()=>setStorageMode("json"));
    return ()=>window.clearInterval(timer);
  },[api,user?.id]);
  const load=useCallback(async()=>{
    setBusy(true); setSelected(null); setDetail(null); setResult(null);
    try {
      const map:Record<string,string>={"채팅":"/api/chats","캘린더":"/api/calendar","조직도":"/api/organization","조직 관리":"/api/organization","파일":"/api/files","알림":"/api/notifications","회원 관리":"/api/users"};
      if(section==="메모") setData(await api(memoBox==="trash"?"/api/memos/trash":"/api/memos?box="+memoBox));
      else if(section==="전자결재"){const [docs,templates]=await Promise.all([api("/api/approvals"),api("/api/approval-templates")]);setData(docs);setResult({templates});}
      else if(map[section]) setData(await api(map[section]));
      else if(section==="서버 관리" && canServer){const [m,l,b,e,j]=await Promise.all([api("/api/admin/metrics"),api("/api/admin/audit-logs"),api("/api/admin/backups"),api("/api/admin/errors"),api("/api/admin/json-outbox").catch(()=>({enabled:false,pending:[],conflicts:[]}))]);setResult({...m,backups:b,errors:e,jsonOutbox:j});setData(l);}
      else if(section==="시스템 설정" && canAdmin) setData(await api("/api/admin/settings"));
      else setData([]);
    } catch(e){flash(errText(e));} finally{setBusy(false);}
  },[api,section,canServer,memoBox]);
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
  const requestRecovery=async(e:any)=>{
    e.preventDefault();setBusy(true);
    try{
      const response=await api("/api/auth/recovery/request",{method:"POST",body:JSON.stringify({username:form.username,channel:form.recoveryChannel??"EMAIL"})});
      if(response.challengeId){setRecoveryChallengeId(String(response.challengeId));setRecoveryStep("verify");flash(response.message);}
      else flash(response.message??"등록된 연락처를 확인할 수 없습니다.");
    }catch(e){flash(errText(e));}finally{setBusy(false);}
  };
  const verifyRecovery=async(e:any)=>{
    e.preventDefault();setBusy(true);
    try{
      const response=await api("/api/auth/recovery/verify",{method:"POST",body:JSON.stringify({challengeId:recoveryChallengeId,code:form.recoveryCode})});
      setRecoveryResetToken(response.resetToken);setRecoveryStep("reset");flash("본인인증이 완료되었습니다.");
    }catch(e){flash(errText(e));}finally{setBusy(false);}
  };
  const completeRecovery=async(e:any)=>{
    e.preventDefault();setBusy(true);
    try{
      await api("/api/auth/recovery/reset",{method:"POST",body:JSON.stringify({resetToken:recoveryResetToken,password:form.newPassword})});
      setForm({});setRecoveryStep("request");setRecoveryChallengeId("");setRecoveryResetToken("");setAuthMode("login");flash("비밀번호가 변경되었습니다. 새 비밀번호로 로그인하십시오.");
    }catch(e){flash(errText(e));}finally{setBusy(false);}
  };
  const withdrawAccount=async(e:any)=>{
    e.preventDefault();
    if(!confirm("탈퇴 후 6개월간 계정 개인정보가 보관되며, 작성한 게시물과 업무 기록은 기존 작성자 표시로 유지됩니다. 탈퇴하시겠습니까?"))return;
    setBusy(true);
    try{
      await api("/api/auth/account",{method:"DELETE",body:JSON.stringify({password:form.withdrawPassword})});
      localStorage.removeItem(OFFLINE_USER_KEY);setUser(null);setForm({});setAuthMode("login");flash("계정 탈퇴가 처리되었습니다.");
    }catch(e){flash(errText(e));}finally{setBusy(false);}
  };
  const logout=async()=>{await api("/api/auth/logout",{method:"POST"});localStorage.removeItem(OFFLINE_USER_KEY);setUser(null);setSection("대시보드");};
  const action=async(path:string,method="POST",body?:any)=>{
    try{const response=await api(path,{method,body:body===undefined?undefined:JSON.stringify(body)});if(response?.queued){flash("JSON 오프라인 저장소에 보관했습니다. SQL 복구 후 동기화됩니다.");return true;}flash("처리되었습니다.");await load();return true;}
    catch(e){flash(errText(e));return false;}
  };
  const openMemo=async(id:string)=>{try{setDetail(await api("/api/memos/"+id));}catch(e){flash(errText(e));}};
  const openChat=async(id:string)=>{setActiveRoom(id);try{const [m,r]=await Promise.all([api("/api/chats/"+id+"/messages"),api("/api/chats/"+id+"/readers")]);setMessages(m);setRoomReaders(r);}catch(e){flash(errText(e));}};
  const submitForm=async(path:string,body:Row,after?:()=>void)=>{
    const ok=await action(path,"POST",body);if(ok){setForm({});after?.();}
  };
  const nav=isServerOnly?["서버 관리"]:["대시보드","메모","전자결재","채팅","캘린더","조직도","파일","통합 검색","알림","내 프로필",...(canAdmin?["회원 관리","시스템 설정"]:[]),...((canAdmin||canDept||canTeam)?["조직 관리"]:[])];

  if(!user) return <main className="authShell"><section className="authCard"><div className="brandMark">NX</div><p className="eyebrow">NEXORA WORKSPACE</p><h1>협업을 하나의 흐름으로</h1><p className="muted">업무 전달부터 결재, 일정, 대화까지 한곳에서 관리합니다.</p>
    {authMode!=="recover"&&<div className="tabs"><button className={authMode==="login"?"chosen":""} onClick={()=>setAuthMode("login")}>로그인</button><button className={authMode==="register"?"chosen":""} onClick={()=>setAuthMode("register")}>회원가입</button></div>}
    {authMode==="recover" ? <>
      {recoveryStep==="request"&&<form onSubmit={requestRecovery} className="stack"><h3>비밀번호 재설정</h3><label>아이디<input required value={form.username??""} onChange={e=>setField("username",e.target.value)}/></label><label>본인인증 수단<select value={form.recoveryChannel??"EMAIL"} onChange={e=>setField("recoveryChannel",e.target.value)}><option value="EMAIL">가입 이메일</option><option value="PHONE">가입 휴대전화</option></select></label><button className="primary wide" disabled={busy}>인증번호 발송</button></form>}
      {recoveryStep==="verify"&&<form onSubmit={verifyRecovery} className="stack"><h3>인증번호 확인</h3><label>6자리 인증번호<input required inputMode="numeric" maxLength={6} value={form.recoveryCode??""} onChange={e=>setField("recoveryCode",e.target.value)}/></label><button className="primary wide" disabled={busy}>본인인증</button></form>}
      {recoveryStep==="reset"&&<form onSubmit={completeRecovery} className="stack"><h3>새 비밀번호 설정</h3><label>새 비밀번호<input required type="password" minLength={12} value={form.newPassword??""} onChange={e=>setField("newPassword",e.target.value)}/></label><small className="muted">비밀번호는 12자 이상이어야 합니다.</small><button className="primary wide" disabled={busy}>비밀번호 변경</button></form>}
      <button className="subtle" onClick={()=>{setAuthMode("login");setRecoveryStep("request");setForm({});}}>로그인으로 돌아가기</button>
    </> : <form onSubmit={auth} className="stack"><label>아이디<input required value={form.username??""} onChange={e=>setField("username",e.target.value)} /></label>
      {authMode==="register"&&<><label>이름<input required value={form.displayName??""} onChange={e=>setField("displayName",e.target.value)} /></label><label>이메일<input type="email" value={form.email??""} onChange={e=>setField("email",e.target.value)} /></label><label>휴대전화<input value={form.phone??""} onChange={e=>setField("phone",e.target.value)} /></label></>}
      <label>비밀번호<input required type="password" value={form.password??""} onChange={e=>setField("password",e.target.value)} /></label>
      {authMode==="register"&&<small className="muted">비밀번호는 12자 이상이어야 합니다. 가입 후 관리자 승인이 필요합니다.</small>}
      <button className="primary wide" disabled={busy}>{busy?"처리 중...":authMode==="login"?"로그인":"가입 신청"}</button>
      {authMode==="login"&&<button type="button" className="subtle" onClick={()=>{setAuthMode("recover");setRecoveryStep("request");setForm({username:form.username??""});}}>비밀번호를 잊으셨습니까?</button>}
    </form>}
    <small className="muted">승인 대기 계정은 승인 완료 전까지 서비스를 이용할 수 없습니다. 계정 잠금은 자동 해제되지 않으며 등록된 연락처 본인인증 후 비밀번호를 재설정해야 합니다.</small></section>{notice&&<div className="toast">{notice}</div>}</main>;

  return <main className="shell">
    <aside className="sidebar"><div className="logo"><span>NX</span><div><b>NEXORA</b><small>WORKSPACE</small></div></div>
      <div className="workspaceTag">내 회사 <span>⌄</span></div><small className="navCaption">WORKSPACE</small>
      <nav>{nav.map(n=><button key={n} className={section===n?"navActive":""} onClick={()=>{setSection(n);setForm({});setActiveRoom("");}}><i>{({"대시보드":"▦","메모":"▤","전자결재":"✓","채팅":"◌","캘린더":"▦","조직도":"⌘","통합 검색":"⌕","알림":"♢","회원 관리":"♙","조직 관리":"▥","서버 관리":"⚙"} as any)[n]}</i>{n}</button>)}</nav>
      <div className="sideUser"><div className="avatar">{user.displayName?.slice(0,1)}</div><div><b>{user.displayName}</b><small>{roles.join(" · ")}</small></div><button onClick={logout}>↗</button></div>
    </aside>
    <section className="mainArea"><header className="topbar"><div><span className="crumb">워크스페이스</span><b> / {section}</b></div><div className="topRight"><span className={"syncPill "+(storageMode==="sql"?"syncSql":storageMode==="syncing"?"syncing":"syncJson")}>{storageMode==="sql"?"SQL 연결":storageMode==="syncing"?"동기화 중":"JSON 오프라인"}{queuedCount>0?" · 대기 "+queuedCount:""}{conflictCount>0?" · 충돌 "+conflictCount:""}</span>{queuedCount>0&&<button className="subtle" onClick={()=>{const blob=new Blob([localStorage.getItem(OFFLINE_QUEUE_KEY+":"+user?.id)??"[]"],{type:"application/json"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="ecp-offline-outbox.json";a.click();URL.revokeObjectURL(url);}}>대기 작업 내보내기</button>}{conflictCount>0&&<button className="subtle" onClick={()=>{const blob=new Blob([localStorage.getItem(OFFLINE_CONFLICT_KEY+":"+user?.id)??"[]"],{type:"application/json"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="ecp-offline-conflicts.json";a.click();URL.revokeObjectURL(url);}}>충돌 내보내기</button>}<form onSubmit={e=>{e.preventDefault();setSection("통합 검색");}}><input placeholder="전체 검색" value={query} onChange={e=>setQuery(e.target.value)}/><button>⌕</button></form><button className="iconButton" onClick={()=>setSection("알림")}>♢</button><div className="avatar smallAvatar">{user.displayName?.slice(0,1)}</div></div></header>
      <div className="content">
        {section==="대시보드"&&<Dashboard api={api} setSection={setSection} flash={flash}/>}
        {section==="메모"&&<><div className="heading"><div><p className="eyebrow">WORK COMMUNICATION</p><h1>업무 메모</h1><p>업무 내용을 작성하고 필요한 구성원에게 전달합니다.</p></div></div>
          <div className="tabs memoTabs">{[["all","전체"],["received","받은 메모"],["sent","보낸 메모"],["department","부서 메모"],["trash","휴지통"]].map(([k,v])=><button key={k} className={memoBox===k?"chosen":""} onClick={()=>setMemoBox(k)}>{v}</button>)}</div><div className="twoCol"><section className="panel"><h3>새 메모 작성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/memos",{title:form.title,content:form.content,recipientIds:(form.recipientIds??"").split(",").map((x:string)=>x.trim()).filter(Boolean)});}}>
            <label>제목<input required value={form.title??""} onChange={e=>setField("title",e.target.value)}/></label><label>내용<textarea required rows={5} value={form.content??""} onChange={e=>setField("content",e.target.value)}/></label><label>수신자 사용자 ID<input placeholder="예: 2, 5 (쉼표 구분)" value={form.recipientIds??""} onChange={e=>setField("recipientIds",e.target.value)}/></label><button className="primary">메모 전달</button></form></section>
            <section className="panel"><div className="panelHead"><h3>메모 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(m=>memoBox==="trash"?<div className="listRow" key={m.id}><span><b>{m.title}</b><small>{m.author?.displayName??"작성자"} · 삭제 {date(m.deletedAt)}</small></span><button className="secondary" onClick={()=>action("/api/memos/"+m.id+"/restore").then(load)}>복원</button></div>:<button className="listRow" key={m.id} onClick={()=>openMemo(String(m.id))}><span><b>{m.title}</b><small>{m.author?.displayName??"작성자"} · {date(m.createdAt)}</small></span><span className="arrow">→</span></button>)}{!data.length&&<Empty/>}</section></div>
          {detail&&<section className="panel detailPanel"><div className="panelHead"><div><p className="eyebrow">MEMO DETAIL</p><h2>{detail.title}</h2></div><div className="actions">{detail.authorId===user.id&&<button className="secondary" onClick={()=>{const title=prompt("메모 제목",detail.title);const content=prompt("메모 내용",detail.content);if(title!==null&&content!==null)action("/api/memos/"+detail.id,"PUT",{title,content}).then(()=>openMemo(String(detail.id)));}}>수정</button>}<button className="subtle" onClick={()=>setDetail(null)}>닫기</button></div></div><p className="muted">작성자 {detail.author?.displayName} · {date(detail.createdAt)}</p><p className="memoBody">{detail.content}</p>
            <div className="panelHead"><h3>수신자</h3><span className="muted">{detail.recipients?.length??0}명</span></div><div className="chips">{detail.recipients?.map((r:Row)=><span key={r.id}>{r.user?.displayName} {r.readAt?"· 열람":"· 미열람"}</span>)}</div><small className="muted">전달 이력: {detail.forwards?.map((x:Row)=>(x.fromUser?.displayName??x.fromUserId)+" → "+(x.toUser?.displayName??x.toUserId)+" · "+date(x.createdAt)).join(" / ")||"없음"}</small>
            <form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/recipients","POST",{userIds:(form.addRecipients??"").split(",").map((x:string)=>x.trim()).filter(Boolean)}).then(()=>openMemo(String(detail.id)));}}><input placeholder="수신자 ID 추가" value={form.addRecipients??""} onChange={e=>setField("addRecipients",e.target.value)}/><button className="secondary">수신자 추가</button></form>
            <form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/forward","POST",{userId:form.forwardTo}).then(()=>openMemo(String(detail.id)));}}><input placeholder="재전달할 사용자 ID" value={form.forwardTo??""} onChange={e=>setField("forwardTo",e.target.value)}/><button className="secondary">재전달</button></form>
            <h3>첨부 파일</h3><input type="file" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;const fd=new FormData();fd.append("file",f);try{await api("/api/memos/"+detail.id+"/files",{method:"POST",body:fd});await openMemo(String(detail.id));flash("파일이 업로드되었습니다.");}catch(x){flash(errText(x));}}}/><div className="chips">{detail.files?.map((f:Row)=><a key={f.id} href={API+"/api/files/"+f.id} target="_blank" rel="noreferrer">{f.originalName} ({Math.round(Number(f.size)/1024)} KB)</a>)}</div>
            <h3>의견</h3>{detail.opinions?.map((o:Row)=><div className="opinion" key={o.id}><b>{o.author?.displayName}</b><small>{date(o.createdAt)}</small><p>{o.content}</p>{o.authorId===user.id&&<div className="actions"><button className="subtle" onClick={()=>action("/api/opinions/"+o.id,"PUT",{content:prompt("의견 수정",o.content)??o.content}).then(()=>openMemo(String(detail.id)))}>수정</button><button className="danger" onClick={()=>action("/api/opinions/"+o.id,"DELETE").then(()=>openMemo(String(detail.id)))}>삭제</button></div>}<div className="chips">{o.files?.map((file:Row)=><a key={file.id} href={API+"/api/files/"+file.id} target="_blank" rel="noreferrer">{file.originalName}</a>)}</div><input type="file" onChange={async e=>{const file=e.target.files?.[0];if(!file)return;const fd=new FormData();fd.append("file",file);try{await api("/api/opinions/"+o.id+"/files",{method:"POST",body:fd});await openMemo(String(detail.id));flash("의견 파일이 업로드되었습니다.");}catch(x){flash(errText(x));}}}/></div>)}<form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/memos/"+detail.id+"/opinions","POST",{content:form.opinion}).then(()=>{setForm({});openMemo(String(detail.id));});}}><input placeholder="의견 작성" value={form.opinion??""} onChange={e=>setField("opinion",e.target.value)}/><button className="primary">등록</button></form>
            <button className="danger" onClick={()=>action("/api/memos/"+detail.id,"DELETE").then(()=>setDetail(null))}>메모 삭제</button>
          </section>}</>}
        {section==="전자결재"&&<><div className="heading"><div><p className="eyebrow">APPROVAL WORKFLOW</p><h1>전자결재</h1><p>결재선을 지정하고 순서에 따라 승인 또는 반려합니다.</p></div></div><div className="tabs memoTabs">{[["ALL","전체"],["DRAFT","임시저장"],["PENDING","결재 대기"],["IN_PROGRESS","진행 중"],["APPROVED","완료"],["REJECTED","반려"],["RECALLED","회수"]].map(([k,v])=><button key={k} className={approvalFilter===k?"chosen":""} onClick={()=>setApprovalFilter(k)}>{v}</button>)}</div><div className="twoCol"><section className="panel"><h3>결재 문서 작성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/approvals",{title:form.title,content:form.content,templateId:form.templateId||undefined,approverIds:(form.approverIds??"").split(",").map((x:string)=>x.trim()).filter(Boolean)});}}><label>문서 제목<input required value={form.title??""} onChange={e=>setField("title",e.target.value)}/></label><label>내용<textarea rows={5} required value={form.content??""} onChange={e=>setField("content",e.target.value)}/></label><label>결재 양식 ID (선택)<input placeholder="양식 ID" value={form.templateId??""} onChange={e=>setField("templateId",e.target.value)}/></label><label>결재자 ID (순서대로 쉼표 구분)<input required placeholder="예: 3, 7, 9" value={form.approverIds??""} onChange={e=>setField("approverIds",e.target.value)}/></label><button className="primary">임시 저장</button></form></section><section className="panel"><div className="panelHead"><h3>문서 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.filter(d=>approvalFilter==="ALL"||d.status===approvalFilter).map(d=><article className="approvalRow" key={d.id}><div><b>{d.title}</b><small>{d.author?.displayName} · {date(d.createdAt)}</small><span className="status">{d.status}</span><small>결재선: {d.lines?.map((l:Row)=>l.approver?.displayName+" "+(l.action??"대기")).join(" → ")}</small></div><div className="actions">{d.authorId===user.id&&d.status==="DRAFT"&&<button className="secondary" onClick={()=>action("/api/approvals/"+d.id+"/submit").then(load)}>상신</button>}{d.lines?.some((l:Row)=>l.approverId===user.id&&!l.action)&&["PENDING","IN_PROGRESS"].includes(d.status)&&<><button className="secondary" onClick={()=>action("/api/approvals/"+d.id+"/act","POST",{action:"APPROVE"}).then(load)}>승인</button><button className="danger" onClick={()=>action("/api/approvals/"+d.id+"/act","POST",{action:"REJECT"}).then(load)}>반려</button></>}{d.authorId===user.id&&["REJECTED","RECALLED"].includes(d.status)&&<button className="secondary" onClick={()=>action("/api/approvals/"+d.id+"/resubmit").then(load)}>재상신</button>}{d.authorId===user.id&&["PENDING","IN_PROGRESS"].includes(d.status)&&<button className="danger" onClick={()=>action("/api/approvals/"+d.id+"/recall").then(load)}>회수</button>}<button className="subtle" onClick={async()=>{try{setDetail({history:await api("/api/approvals/"+d.id+"/history"),title:d.title});}catch(x){flash(errText(x));}}}>이력</button></div></article>)}{!data.length&&<Empty/>}</section></div><section className="panel"><h3>사용자 정의 결재 양식</h3><form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/approval-templates","POST",{name:form.templateName,description:form.templateDescription}).then(load);}}><input placeholder="양식 이름" value={form.templateName??""} onChange={e=>setField("templateName",e.target.value)}/><input placeholder="설명" value={form.templateDescription??""} onChange={e=>setField("templateDescription",e.target.value)}/><button className="primary">양식 추가</button></form>{(result?.templates??[]).map((t:Row)=><div className="listRow" key={t.id}><span><b>{t.name} (ID {t.id})</b><small>{t.description}</small></span><button className="danger" onClick={()=>action("/api/approval-templates/"+t.id,"DELETE")}>비활성화</button></div>)}</section>{detail?.history&&<section className="panel"><div className="panelHead"><h3>{detail.title} · 결재 이력</h3><button className="subtle" onClick={()=>setDetail(null)}>닫기</button></div>{detail.history.map((h:Row)=><div className="listRow" key={h.id}><span><b>{h.action} · {h.actor?.displayName}</b><small>{h.comment} · {date(h.createdAt)}</small></span></div>)}</section>}</>}
        {section==="채팅"&&<><div className="heading"><div><p className="eyebrow">REALTIME MESSAGING</p><h1>팀 채팅</h1><p>실시간 메시지를 주고받습니다.</p></div></div><div className="chatLayout"><section className="panel roomList"><div className="panelHead"><h3>채팅방</h3><button className="subtle" onClick={load}>↻</button></div><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/chats",{name:form.roomName,userIds:(form.roomUsers??"").split(",").map((x:string)=>x.trim()).filter(Boolean)},load);}}><input placeholder="채팅방 이름" value={form.roomName??""} onChange={e=>setField("roomName",e.target.value)}/><input placeholder="초대할 사용자 ID" value={form.roomUsers??""} onChange={e=>setField("roomUsers",e.target.value)}/><button className="secondary">채팅방 생성</button></form>{data.map(r=><button key={r.id} className={"listRow "+(activeRoom===String(r.id)?"selected":"")} onClick={()=>openChat(String(r.id))}><b>{r.name??"그룹 채팅 "+r.id}</b><small>{r.members?.map((m:Row)=>m.user?.displayName).join(", ")}</small></button>)}</section><section className="panel chatWindow"><div className="panelHead"><h3>{data.find(r=>String(r.id)===activeRoom)?.name??"대화를 선택하세요"}</h3><span className="liveDot">● 실시간 연결 · 읽음: {roomReaders.filter(r=>r.lastReadAt).map(r=>r.user?.displayName).join(", ")||"아직 없음"}</span></div><div className="inlineForm"><input placeholder="초대할 사용자 ID" value={form.inviteChatUsers??""} onChange={e=>setField("inviteChatUsers",e.target.value)}/><button className="secondary" disabled={!activeRoom} onClick={()=>action("/api/chats/"+activeRoom+"/members","POST",{userIds:(form.inviteChatUsers??"").split(",").map((x:string)=>x.trim()).filter(Boolean)}).then(()=>openChat(activeRoom))}>참여자 초대</button></div><div className="chips">{roomReaders.map(r=><span key={r.userId}>{r.user?.displayName} · {r.lastReadAt?"읽음 "+date(r.lastReadAt):"미열람"} <button onClick={()=>action("/api/chats/"+activeRoom+"/members/"+r.userId,"DELETE").then(()=>openChat(activeRoom))}>×</button></span>)}</div><input type="file" disabled={!activeRoom} onChange={async e=>{const file=e.target.files?.[0];if(!file||!activeRoom)return;const fd=new FormData();fd.append("file",file);try{await api("/api/chats/"+activeRoom+"/files",{method:"POST",body:fd});setMessages(await api("/api/chats/"+activeRoom+"/messages"));flash("파일을 전송했습니다.");}catch(x){flash(errText(x));}}}/><div className="messages">{messages.map(m=><div className={"message "+(String(m.senderId)===String(user.id)?"mine":"")} key={m.id}><b>{m.sender?.displayName??"사용자"}</b><p>{m.content}</p><small>{date(m.createdAt)}</small></div>)}</div><form className="inlineForm" onSubmit={e=>{e.preventDefault();if(!activeRoom||!form.message)return;if(socket?.connected){socket.emit("message:send",{roomId:activeRoom,content:form.message},(r:any)=>{if(!r?.ok)flash(r?.message??"전송 실패");});}else{action("/api/chats/"+activeRoom+"/messages","POST",{content:form.message}).then(async()=>setMessages(await api("/api/chats/"+activeRoom+"/messages")));}setField("message","");}}><input disabled={!activeRoom} placeholder="메시지를 입력하세요" value={form.message??""} onChange={e=>setField("message",e.target.value)}/><button className="primary" disabled={!activeRoom}>전송</button></form></section></div></>}
        {section==="캘린더"&&<><div className="heading"><div><p className="eyebrow">SCHEDULE</p><h1>캘린더</h1><p>개인·팀·부서·기업 일정을 관리합니다.</p></div></div><section className="panel"><h3>일정 등록</h3><form className="inlineForm wrap" onSubmit={e=>{e.preventDefault();submitForm("/api/calendar",{title:form.title,description:form.description,scope:form.scope??"PERSONAL",startsAt:form.startsAt,endsAt:form.endsAt,location:form.location,participantIds:(form.participantIds??"").split(",").map((x:string)=>x.trim()).filter(Boolean)});}}><input required placeholder="일정 제목" value={form.title??""} onChange={e=>setField("title",e.target.value)}/><select value={form.scope??"PERSONAL"} onChange={e=>setField("scope",e.target.value)}><option value="PERSONAL">개인</option><option value="TEAM">팀</option><option value="DEPARTMENT">부서</option><option value="COMPANY">기업</option></select><input required type="datetime-local" value={form.startsAt??""} onChange={e=>setField("startsAt",e.target.value)}/><input required type="datetime-local" value={form.endsAt??""} onChange={e=>setField("endsAt",e.target.value)}/><input placeholder="장소" value={form.location??""} onChange={e=>setField("location",e.target.value)}/><input placeholder="참여자 ID (쉼표 구분)" value={form.participantIds??""} onChange={e=>setField("participantIds",e.target.value)}/><button className="primary">등록</button></form></section><section className="panel"><div className="calendarToolbar"><div className="tabs"><button className={calendarMode==="month"?"chosen":""} onClick={()=>setCalendarMode("month")}>월간</button><button className={calendarMode==="week"?"chosen":""} onClick={()=>setCalendarMode("week")}>주간</button></div><div className="actions"><button className="secondary" onClick={()=>{const d=new Date(calendarCursor+"T12:00:00");d.setMonth(d.getMonth()+(calendarMode==="month"?-1:0));d.setDate(d.getDate()+(calendarMode==="week"?-7:0));setCalendarCursor(d.toISOString().slice(0,10));}}>이전</button><b>{new Date(calendarCursor+"T12:00:00").toLocaleDateString("ko-KR",{year:"numeric",month:"long"})}</b><button className="secondary" onClick={()=>{const d=new Date(calendarCursor+"T12:00:00");d.setMonth(d.getMonth()+(calendarMode==="month"?1:0));d.setDate(d.getDate()+(calendarMode==="week"?7:0));setCalendarCursor(d.toISOString().slice(0,10));}}>다음</button></div></div><div className="calendarGrid">{calendarGrid.map(day=>{const key=day.toLocaleDateString("en-CA");const events=data.filter(ev=>new Date(ev.startsAt).toLocaleDateString("en-CA")===key);return <div className="calendarDay" key={key}><b>{day.getDate()}</b>{events.map(ev=><div className="calendarEvent" key={ev.id} title={ev.title}>{ev.title}</div>)}</div>;})}</div><h3>일정 상세 목록</h3>{data.map(ev=><div className="listRow" key={ev.id}><span><b>{ev.title}</b><small>{date(ev.startsAt)} – {date(ev.endsAt)} · {ev.scope} · {ev.location??"장소 미정"} · 참여자 {ev.participants?.length??0}명</small></span><div className="actions"><button className="secondary" onClick={()=>{const title=prompt("일정 제목",ev.title);if(title!==null)action("/api/calendar/"+ev.id,"PUT",{title});}}>수정</button><button className="danger" onClick={()=>action("/api/calendar/"+ev.id,"DELETE")}>삭제</button></div></div>)}{!data.length&&<Empty/>}</section></>}
        {section==="조직도"&&<><div className="heading"><div><p className="eyebrow">ORGANIZATION</p><h1>조직도</h1><p>부서, 팀, 구성원 정보를 확인합니다.</p></div></div>{data.map(d=><section className="panel" key={d.id}><h2>{d.name}</h2><p className="muted">{d.description}</p><div className="orgGrid">{d.users?.map((u:Row)=><span className="person" key={u.id}>{u.displayName} <small>{u.status}</small></span>)}</div>{d.teams?.map((t:Row)=><div className="teamBlock" key={t.id}><h3>{t.name}</h3><div className="orgGrid">{t.users?.map((u:Row)=><span className="person" key={u.id}>{u.displayName}</span>)}</div></div>)}</section>)}</>}
        {section==="파일"&&<><div className="heading"><div><p className="eyebrow">SHARED STORAGE</p><h1>파일 관리</h1><p>접근 권한이 있는 메모·의견·채팅 첨부파일을 확인합니다.</p></div></div><section className="panel"><div className="panelHead"><h3>공유 파일</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(file=><div className="listRow" key={file.id}><span><b>{file.originalName}</b><small>{file.memo?.title??file.opinion?.memo?.title??("채팅방 "+file.chatMessage?.roomId)} · {file.uploader?.displayName??"사용자"} · {Math.round(Number(file.size)/1024)} KB · {date(file.createdAt)}</small></span><a href={API+"/api/files/"+file.id} target="_blank" rel="noreferrer">다운로드</a></div>)}{!data.length&&<Empty/>}</section></>}
        {section==="통합 검색"&&<><div className="heading"><div><p className="eyebrow">GLOBAL SEARCH</p><h1>통합 검색</h1><p>접근 가능한 메모, 결재 문서, 구성원을 검색합니다.</p></div></div><form className="searchForm" onSubmit={async e=>{e.preventDefault();try{setResult(await api("/api/search?q="+encodeURIComponent(query)+"&from="+encodeURIComponent(form.from??"")+"&to="+encodeURIComponent(form.to??"")));}catch(x){flash(errText(x));}}}><input placeholder="검색어 입력" value={query} onChange={e=>setQuery(e.target.value)}/><input aria-label="시작일" type="date" value={form.from??""} onChange={e=>setField("from",e.target.value)}/><input aria-label="종료일" type="date" value={form.to??""} onChange={e=>setField("to",e.target.value)}/><button className="primary">검색</button></form>{result&&<div className="threeCol">{(["memos","approvals","users","departments"] as const).map(k=><section className="panel" key={k}><h3>{{memos:"메모",approvals:"전자결재",users:"구성원",departments:"부서"}[k]}</h3>{result[k]?.map((x:Row)=><div className="listRow" key={x.id}><b>{x.title??x.displayName??x.name}</b><small>{x.status??x.username??date(x.createdAt)}</small></div>)}</section>)}</div>}</>}
        {section==="알림"&&<><div className="heading"><div><p className="eyebrow">NOTIFICATIONS</p><h1>알림</h1><p>메모 수신, 결재 및 시스템 알림입니다.</p></div><button className="secondary" onClick={()=>action("/api/notifications/read-all","PUT")}>모두 읽음</button></div><section className="panel">{data.map(n=><div className={"listRow "+(!n.readAt?"unread":"")} key={n.id}><span><b>{n.title}</b><small>{n.body} · {date(n.createdAt)}</small></span>{!n.readAt&&<button className="secondary" onClick={()=>action("/api/notifications/"+n.id+"/read","PUT")}>읽음</button>}</div>)}{!data.length&&<Empty/>}</section></>}
        {section==="내 프로필"&&<><div className="heading"><div><p className="eyebrow">ACCOUNT</p><h1>내 프로필</h1><p>계정에 표시되는 사용자 정보와 보안 설정입니다.</p></div></div><section className="panel"><form className="stack" onSubmit={e=>{e.preventDefault();action("/api/users/me/profile","PUT",{displayName:form.displayName??user.displayName}).then(loadUser);}}><label>이름<input value={form.displayName??user.displayName??""} onChange={e=>setField("displayName",e.target.value)}/></label><label>가입 이메일<input type="email" value={user.email??""} disabled/></label><label>가입 휴대전화<input value={user.phone??""} disabled/></label><small className="muted">계정 복구에 사용되는 연락처는 별도 본인인증 절차 없이 변경할 수 없습니다. 업무 기록 작성 이후에는 작성자 표시 보존을 위해 이름도 변경할 수 없습니다.</small><button className="primary">프로필 저장</button></form></section><section className="panel"><h3>계정 탈퇴</h3><p className="muted">탈퇴 즉시 로그인이 차단되고 모든 세션이 종료됩니다. 가입 개인정보는 탈퇴 후 6개월간 보관한 뒤 계정 식별정보를 익명화합니다. 작성한 메모·결재·대화 등 업무 기록은 삭제하지 않으며 작성자 표시는 유지됩니다.</p><form className="stack" onSubmit={withdrawAccount}><label>현재 비밀번호<input required type="password" value={form.withdrawPassword??""} onChange={e=>setField("withdrawPassword",e.target.value)}/></label><button className="danger" disabled={busy}>계정 탈퇴</button></form></section></>}
        {section==="회원 관리"&&<><div className="heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>회원 관리</h1><p>가입 승인 및 계정 상태를 관리합니다.</p></div></div><section className="panel"><div className="panelHead"><h3>회원 목록</h3><button className="subtle" onClick={load}>새로고침</button></div>{data.map(u=><div className="listRow" key={u.id}><div className="memberInfo"><b>{u.displayName} ({u.username})</b><small>{u.email??"이메일 없음"} · {u.status} · ID {u.id}</small><div className="inlineForm wrap"><input placeholder="부서 ID" value={form["dept-"+u.id]??u.departmentId??""} onChange={e=>setField("dept-"+u.id,e.target.value)}/><input placeholder="팀 ID" value={form["team-"+u.id]??u.teamId??""} onChange={e=>setField("team-"+u.id,e.target.value)}/><button className="secondary" onClick={()=>action("/api/users/"+u.id+"/organization","PUT",{departmentId:form["dept-"+u.id]??u.departmentId,teamId:form["team-"+u.id]??u.teamId})}>조직 배정</button><input placeholder="역할 코드 쉼표 구분" value={form["roles-"+u.id]??u.roles?.map((r:Row)=>r.role?.code).join(",")??"MEMBER"} onChange={e=>setField("roles-"+u.id,e.target.value)}/><button className="secondary" onClick={()=>action("/api/users/"+u.id+"/roles","PUT",{roles:(form["roles-"+u.id]??u.roles?.map((r:Row)=>r.role?.code).join(",")??"MEMBER").split(",").map((x:string)=>x.trim()).filter(Boolean)})}>권한 저장</button></div></div><div className="actions">{u.status==="PENDING"&&<><button className="secondary" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"APPROVED"})}>승인</button><button className="danger" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"REJECTED"})}>반려</button></>}{u.status==="APPROVED"&&<button className="danger" onClick={()=>action("/api/users/"+u.id+"/status","PUT",{status:"SUSPENDED"})}>정지</button>}</div></div>)}</section></>}
        {section==="조직 관리"&&<><div className="heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>조직 관리</h1><p>부서 및 팀을 생성합니다.</p></div></div><div className="twoCol">{canAdmin&&<section className="panel"><h3>부서 생성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/departments",{name:form.name,description:form.description});}}><label>부서명<input value={form.name??""} onChange={e=>setField("name",e.target.value)}/></label><label>설명<textarea value={form.description??""} onChange={e=>setField("description",e.target.value)}/></label><button className="primary">부서 생성</button></form></section>}{(canAdmin||canDept)&&<section className="panel"><h3>팀 생성</h3><form className="stack" onSubmit={e=>{e.preventDefault();submitForm("/api/teams",{name:form.teamName,departmentId:form.departmentId??user.departmentId});}}><label>팀명<input value={form.teamName??""} onChange={e=>setField("teamName",e.target.value)}/></label><label>부서 ID<input value={form.departmentId??user.departmentId??""} onChange={e=>setField("departmentId",e.target.value)}/></label><button className="primary">팀 생성</button></form></section>}</div><section className="panel"><h3>조직 목록</h3>{data.map(dep=><div className="orgDepartment" key={dep.id}><div className="panelHead"><b>{dep.name} (부서 ID {dep.id})</b><div className="actions">{(canAdmin||canDept)&&<><button className="secondary" onClick={()=>action("/api/departments/"+dep.id,"PUT",{name:prompt("수정할 부서명",dep.name)??dep.name,description:dep.description})}>수정</button><button className="danger" onClick={()=>action("/api/departments/"+dep.id,"DELETE")}>삭제</button></>}</div></div>{dep.teams?.map((team:Row)=><div className="teamBlock" key={team.id}><div className="panelHead"><b>{team.name} (팀 ID {team.id})</b>{(canAdmin||canDept||String(user.teamId)===String(team.id))&&<div className="actions"><button className="secondary" onClick={()=>action("/api/teams/"+team.id,"PUT",{name:prompt("수정할 팀명",team.name)??team.name})}>수정</button><button className="danger" onClick={()=>action("/api/teams/"+team.id,"DELETE")}>삭제</button></div>}</div><div className="orgGrid">{team.users?.map((u:Row)=><span className="person" key={u.id}>{u.displayName} <small>#{u.id}</small>{(canAdmin||canDept||String(user.teamId)===String(team.id))&&<button onClick={()=>action("/api/teams/"+team.id+"/members/"+u.id,"DELETE")}>×</button>}</span>)}</div>{(canAdmin||canDept||String(user.teamId)===String(team.id))&&<form className="inlineForm" onSubmit={e=>{e.preventDefault();action("/api/teams/"+team.id+"/members","POST",{userIds:(form["teamMembers-"+team.id]??"").split(",").map((x:string)=>x.trim()).filter(Boolean)}).then(load);}}><input placeholder="추가할 사용자 ID" value={form["teamMembers-"+team.id]??""} onChange={e=>setField("teamMembers-"+team.id,e.target.value)}/><button className="secondary">팀원 추가</button></form>}</div>)}</div>)}</section></>}
        {section==="시스템 설정"&&canAdmin&&<><div className="heading"><div><p className="eyebrow">WORKSPACE CONFIGURATION</p><h1>시스템 설정</h1><p>서비스 설정 값을 JSON 형식으로 관리합니다.</p></div></div><section className="panel"><form className="inlineForm" onSubmit={e=>{e.preventDefault();let value:any;try{value=JSON.parse(form.settingValue??"null");}catch{flash("값은 올바른 JSON이어야 합니다.");return;}action("/api/admin/settings/"+encodeURIComponent(form.settingKey),"PUT",{value});}}><input placeholder="설정 키" value={form.settingKey??""} onChange={e=>setField("settingKey",e.target.value)}/><input placeholder='JSON 값 예: "회사명"' value={form.settingValue??""} onChange={e=>setField("settingValue",e.target.value)}/><button className="primary">설정 저장</button></form>{data.map(s=><div className="listRow" key={s.key}><span><b>{s.key}</b><small>{JSON.stringify(s.value)}</small></span></div>)}</section></>}
        {section==="서버 관리"&&canServer&&<><div className="heading"><div><p className="eyebrow">SERVER OPERATIONS</p><h1>서버 관리자</h1><p>서비스 계정과 분리된 운영 정보 및 전체 활동 로그입니다.</p></div></div><div className="statsGrid">{Object.entries(result??{}).filter(([k])=>!["backups","errors"].includes(k)).map(([k,v])=><article className="statCard" key={k}><small>{k}</small><b>{String(v)}</b></article>)}</div><section className="panel"><div className="panelHead"><h3>서버 JSON Outbox</h3><span className="muted">{result?.jsonOutbox?.enabled?"암호화 저장소 활성":"비활성"}</span></div><div className="statsGrid"><article className="statCard"><small>동기화 대기</small><b>{result?.jsonOutbox?.pending?.length??0}</b></article><article className="statCard"><small>충돌 보관</small><b>{result?.jsonOutbox?.conflicts?.length??0}</b></article></div><h4>대기 작업</h4>{(result?.jsonOutbox?.pending??[]).map((x:Row)=><div className="listRow" key={x.id}><span><b>{x.method??"POST"} {x.path}</b><small>사용자 #{x.userId} · {date(x.createdAt)} · 재시도 {x.attempts}회</small></span></div>)}<h4>충돌 작업</h4>{(result?.jsonOutbox?.conflicts??[]).map((x:Row)=><div className="listRow" key={x.id}><span><b>{x.path}</b><small>사용자 #{x.userId} · {x.lastError} · {date(x.createdAt)}</small></span></div>)}{!result?.jsonOutbox?.enabled&&<small className="muted">JSON_FALLBACK_ENCRYPTION_KEY 설정 후 활성화됩니다.</small>}</section><section className="panel"><div className="panelHead"><h3>DB 백업</h3><button className="primary" onClick={()=>action("/api/admin/backups","POST")}>지금 백업</button></div>{(result?.backups??[]).map((b:Row)=><div className="listRow" key={b.id}><span><b>{b.filename}</b><small>{b.status} · {Math.round(Number(b.size)/1024)} KB · {date(b.createdAt)}</small></span>{b.status==="COMPLETED"&&<div className="actions"><a href={API+"/api/admin/backups/"+b.id+"/download"}>다운로드</a><button className="danger" onClick={()=>{if(prompt("현재 데이터베이스가 백업 시점으로 덮어써집니다. RESTORE_DATABASE를 입력하세요.")==="RESTORE_DATABASE")action("/api/admin/backups/"+b.id+"/restore","POST",{confirm:"RESTORE_DATABASE"});}}>복구</button></div>}</div>)}</section><section className="panel"><h3>시스템 오류 (최근 500건)</h3>{(result?.errors??[]).map((e:Row)=><div className="listRow" key={e.id}><span><b>{e.statusCode} · {e.method} {e.path}</b><small>{e.message} · {date(e.createdAt)}</small></span></div>)}</section><section className="panel"><h3>활동 로그 (최근 500건)</h3>{data.map(l=><div className="listRow" key={l.id}><span><b>{l.action}</b><small>{l.actor?.displayName??"시스템"} · {l.targetType} #{l.targetId} · {date(l.createdAt)} · {l.ipAddress}</small></span></div>)}</section></>}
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
