import {firebaseConfig} from './firebase-config.js';
import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, setPersistence, browserSessionPersistence} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {getFirestore, collection, doc, onSnapshot, getDocsFromServer, runTransaction, serverTimestamp} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
const root=$('cloudWorkspace'), status=$('cloudStatus'), login=$('cloudLogin'), logout=$('cloudLogout'), retry=$('cloudRetry');
let auth,db,records,stop=null,raw=new Map(),base=new Map(),ready=false,busy=false,session=0,resourceDirty=false,resourceStale=false,meetingStale=false,ideaStale=false,online=true;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b), clone=v=>JSON.parse(JSON.stringify(v));
function flatten(s){const map=new Map();s.tasks.forEach((a,w)=>a.forEach(t=>map.set(`task_${w}_${t.id}`,t)));s.meetings.forEach((a,w)=>a.forEach(m=>map.set(`meeting_${w}_${m.id}`,m)));s.ideas.forEach(m=>map.set(`idea_${m.id}`,m));s.members.forEach((m,i)=>map.set(`member_${i}`,m));Object.entries(s.links).forEach(([k,v])=>map.set(`link_${k}`,v));return map;}
function inflate(map){const s=fresh();const all=flatten(s);for(const [id,payload] of map){const v=JSON.parse(payload);if(v===null)all.delete(id);else all.set(id,v);}s.tasks=W.map(()=>[]);s.meetings=W.map(()=>[]);s.ideas=[];for(const [id,v] of all){const [type,idx]=id.split('_');if(type==='task'&&s.tasks[Number(idx)])s.tasks[Number(idx)].push(v);else if(type==='meeting'&&s.meetings[Number(idx)])s.meetings[Number(idx)].push(v);else if(type==='idea')s.ideas.push(v);else if(type==='member'&&['0','1','2'].includes(idx))s.members[Number(idx)]=v;else if(type==='link'&&Object.hasOwn(s.links,idx))s.links[idx]=v;}s.ideas.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));s.meetings.forEach(a=>a.sort((x,y)=>x.date.localeCompare(y.date)||x.id.localeCompare(y.id)));return normalize(s);}
const readRaw=snap=>new Map(snap.docs.map(d=>[d.id,d.data().payload]));
function setStatus(t){status.textContent=t; $('saveStatus').textContent=t;}
function lock(){root.inert=true;}function unlock(){root.inert=!ready||busy||!online;}
function clearWorkspace(){root.hidden=true;lock();state=fresh();resourceDirty=resourceStale=meetingStale=ideaStale=false;dirty=ideaDirty=false;resources();resetIdea();selectWeek(current(),null,true);update();raw=new Map();base=flatten(clone(state));}
function apply(nextRaw,force=false){const next=inflate(nextRaw);let prior=state;
 const oldM=editId&&prior.meetings[selected].find(m=>m.id===editId),newM=editId&&next.meetings[selected].find(m=>m.id===editId);
 const oldI=ideaId&&prior.ideas.find(x=>x.id===ideaId),newI=ideaId&&next.ideas.find(x=>x.id===ideaId);
 const resourceChanged=!same(prior.members,next.members)||!same(prior.links,next.links);
 if(dirty&&!same(oldM,newM)){meetingStale=true;$('meetingStatus').textContent='隊友已更新這筆會議。請先複製草稿，再重新開啟紀錄。';}
 if(ideaDirty&&!same(oldI,newI)){ideaStale=true;$('ideaStatus').textContent='隊友已更新此 Idea。請先複製草稿，再重新開啟紀錄。';}
 if(resourceDirty&&resourceChanged){resourceStale=true;$('resourceStatus').textContent='隊友已更新資源；請先複製未儲存的文字，再重新載入。';}
 state=next;raw=nextRaw;base=flatten(clone(state));
 if(force||!resourceDirty){resources();resourceDirty=false;resourceStale=false;}
 if(!dirty){if(editId)resetMeeting(newM);meetingStale=false;}
 if(!ideaDirty){if(ideaId)resetIdea(newI);ideaStale=false;}
 update();$('importBtn').disabled=raw.size>0;root.hidden=false;ready=true;unlock();
}
// Keep unsubmitted forms intact and reject overwriting a record changed by a teammate.
for(const id of ['memberFields','linkFields'])$(id).addEventListener('input',()=>{resourceDirty=true;});
for(const [id,flag] of [['meetingForm',()=>meetingStale],['ideaForm',()=>ideaStale]]){const form=$(id),old=form.onsubmit;form.onsubmit=e=>{if(flag()){e.preventDefault();alert('這筆紀錄已被隊友修改。請先複製草稿，再重新開啟最新紀錄。');return;}old.call(form,e);};}
for(const id of ['saveMembers','saveLinks']){const btn=$(id),old=btn.onclick;btn.onclick=e=>{if(resourceStale){alert('資源已被隊友修改。請先備份輸入內容並重新載入。');return;}resourceDirty=false;old.call(btn,e);};}
// Reset stale flags when the user opens a different record or starts a fresh one.
const oldResetMeeting=resetMeeting, oldResetIdea=resetIdea;
resetMeeting=function(m){meetingStale=false;oldResetMeeting(m);};resetIdea=function(m){ideaStale=false;oldResetIdea(m);};
window.cloudCanImport=()=>ready&&!busy&&raw.size===0;
window.cloudSave=async()=>{
 if(!ready||busy||!online||!auth.currentUser){setStatus('無法寫入：請先登入並確認連線。');return;}
 const token=session, user=auth.currentUser, attempted=clone(state), desired=flatten(attempted), expectedRaw=new Map(raw), prev=new Map(base);
 const changes=[...new Set([...prev.keys(),...desired.keys()])].filter(id=>!same(prev.get(id),desired.get(id)));
 if(!changes.length){setStatus('沒有需要同步的變更。');return;}
 if(changes.length>400){state=inflate(raw);update();setStatus('單次變更多於 400 筆，未寫入。請分批新增。');return;}
 busy=true;lock();setStatus('正在同步雲端…');
 try{
   await runTransaction(db,async tx=>{
     const refs=changes.map(id=>doc(records,id));const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
     for(let i=0;i<changes.length;i++){const id=changes[i],actual=snaps[i].exists()?snaps[i].data().payload:undefined;if(actual!==expectedRaw.get(id))throw Error('CONFLICT');}
     for(let i=0;i<changes.length;i++){const id=changes[i];tx.set(refs[i],{payload:JSON.stringify(desired.has(id)?desired.get(id):null),updatedBy:user.uid,updatedAt:serverTimestamp()});}
   });
   if(token!==session)return;
   const snapshot=await getDocsFromServer(records);if(token!==session)return;
   busy=false;apply(readRaw(snapshot));setStatus('已同步雲端 · '+new Date().toLocaleTimeString('zh-TW'));$('meetingStatus').textContent=editId?'已同步會議紀錄':$('meetingStatus').textContent;$('ideaStatus').textContent='雲端資料已更新';$('resourceStatus').textContent='雲端資料已更新';
 }catch(e){if(token!==session)return;busy=false;const msg=e.message==='CONFLICT'?'隊友剛剛修改了同一筆資料，本次未覆蓋。':'同步失敗或確認中斷：'+(e.code||e.message);setStatus(msg);retry.hidden=false;
   if(confirm(msg+'\n是否下載這次編輯的私人 JSON 備份？'))download('Brandstorm_unsynced_backup.json',JSON.stringify(attempted,null,2),'application/json');
   try{const snap=await getDocsFromServer(records);if(token!==session)return;apply(readRaw(snap));setStatus(msg+' 已重新載入雲端資料。');}catch{ready=false;lock();setStatus(msg+' 請重新載入後確認。');}
 }finally{if(token===session){busy=false;unlock();}}
};
function fail(e){ready=false;lock();if(e.code==='permission-denied')clearWorkspace();retry.hidden=false;setStatus('無法讀取團隊資料：'+(e.code||e.message)+'。請確認 Google 帳號已列入 Firestore Rules。');}
async function boot(){if(!firebaseConfig.projectId||Object.values(firebaseConfig).some(x=>x==='REPLACE_ME')){setStatus('尚未接上 Firebase：請先設定 firebase-config.js 與 Firestore Rules。');return;}
 try{const app=initializeApp(firebaseConfig);auth=getAuth(app);db=getFirestore(app);records=collection(db,'brandstorm2027_records');await setPersistence(auth,browserSessionPersistence);login.disabled=false;
 login.onclick=async()=>{try{await signInWithPopup(auth,new GoogleAuthProvider());}catch(e){setStatus('登入失敗：'+(e.code||e.message)+'。請使用 Chrome 或 Safari 開啟網站。');}};
 logout.onclick=async()=>{if(busy){alert('正在同步，請先確認完成。');return;}if((dirty||ideaDirty||resourceDirty)&&!confirm('有未儲存的內容，確定登出？'))return;await signOut(auth);};
 retry.onclick=()=>location.reload();onAuthStateChanged(auth,user=>{session++;if(stop)stop();stop=null;ready=false;busy=false;clearWorkspace();retry.hidden=true;login.hidden=!!user;logout.hidden=!user;$('cloudUser').textContent=user?(user.displayName||'團隊成員'):'團隊雲端共編';if(!user){setStatus('請使用已授權的 Google 帳號登入。');return;}setStatus('正在驗證團隊權限…');const t=session;stop=onSnapshot(records,{includeMetadataChanges:true},snap=>{if(t!==session||busy||snap.metadata.hasPendingWrites)return;if(snap.metadata.fromCache){online=false;unlock();setStatus('離線或等待伺服器確認，暫停編輯。');return;}online=true;try{apply(readRaw(snap));setStatus('已連線 · 團隊資料即時同步');}catch(e){fail(e);}},fail);});
 }catch(e){fail(e);}}
window.addEventListener('offline',()=>{online=false;unlock();setStatus('網路已中斷，暫停編輯。');});window.addEventListener('online',()=>{setStatus('網路恢復，等待雲端資料確認…');if(auth?.currentUser&&!busy){const t=session;getDocsFromServer(records).then(s=>{if(t!==session)return;online=true;apply(readRaw(s));setStatus('已重新連線');}).catch(e=>{if(t===session)fail(e)});}});
boot();
