// A player without a screen: the game's own client code on a plain WebSocket.
import '../src/vehicles/tankFactory.js';
import { PrivateRoomClientSession } from '../src/net/privateRoomSession.js';
import { beginPrivateClientMatch } from '../src/net/privateMatchHandoff.js';
export async function peer(code,name,{base='wss://devslistened-matches.tadhglewis.workers.dev',lobby={mapId:'verdant',teamSize:1},specId='m1a2'}={}){
 const id=(name+'xxxxxxxxxxxx').slice(0,12); const L=new Map(); const people=new Map(); let me; const st={bytes:0,msgs:0,out:0};
 const emit=(e,...v)=>{for(const r of [...L.get(e)||[]])r(...v)};
 const ws=new WebSocket(`${base}/v1/claude-of-tanks/${code}`,{headers:{origin:'https://claude-of-tanks.tadhglewis.com'}}); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('no connection'))});
 const pings=[];
 const hello=new Promise(r=>{ws.onmessage=({data})=>{st.bytes+=data.length;st.msgs++;const m=JSON.parse(data);
  if(m.t==='hello'){for(const p of m.people)people.set(p.id,p);me=people.get(m.you);r(m)}
  else if(m.t==='say')emit(m.n,m.d,people.get(m.id)||{id:m.id}); else if(m.t==='pong')pings.push(performance.now()-m.at);
  else if(m.t==='join')people.set(m.who.id,m.who); else if(m.t==='left'){const p=people.get(m.id);people.delete(m.id);if(p)emit('leave',p)}}});
 ws.send(JSON.stringify({t:'join',id,key:'k'.repeat(24)+id,create:true,name,max:4})); await hello;
 const room={code,get me(){return me},host:undefined,isHost:false,find:(i)=>people.get(i),on(e,r){if(!L.has(e))L.set(e,new Set());L.get(e).add(r);return()=>L.get(e).delete(r)},send(n,d){const t=JSON.stringify({t:'say',n,d});st.out+=t.length;ws.send(t)},leave(){ws.send('{"t":"bye"}')}};
 const s=new PrivateRoomClientSession({room,selection:{specId,equipment:[],camo:'factory'},lobby}); await s.ready;
 return {id,s,st,pings,ws,room,ping(){ws.send(JSON.stringify({t:'ping',at:performance.now()}))},state:()=>s.runtime.roomState,begin:()=>beginPrivateClientMatch({session:s,playerId:id,lobbyState:s.runtime.roomState})};
}
