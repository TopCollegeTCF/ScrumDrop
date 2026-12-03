// Мини-игра «Полёт». Физика и подсчёт очков — общий с сервером движок shared/games/flight-engine.mjs.
import {createFlight,step,clamp,deckHeight,deckLength,viewHeight,launchCost} from '../../../shared/games/flight-engine.mjs';
import { SD as app } from '../../core/context.js';
import { events } from '../../core/events.js';
const canvas=document.querySelector('#flight-sky'), ctx=canvas.getContext('2d');
const start=document.querySelector('#flight-start'), status=document.querySelector('#flight-status');
const distance=document.querySelector('#flight-distance'), score=document.querySelector('#flight-score');
const saved=document.querySelector('#flight-saved');
const runwayHeight=6;
let flight=createFlight(0,false), active=false, frame=0, last, remainder=0;
let width=0,height=0,scale=1, pending=null, result=null;
function hud(){
  const {plane,ships,points}=flight;
  const {flash,time,message}=flight.effects;
  if(active && flash>0)status.textContent=message;
  const deckStart=ships.find(x=>x+deckLength>=plane.x);
  distance.textContent='Дистанция · '+Math.floor(plane.x)+' м';
  if(active && flash===0 && time>1.2){
    status.textContent=plane.x>=deckStart?'Под самолётом палуба':'До следующего корабля '+Math.ceil(deckStart-plane.x)+' м';
  }
  score.textContent=(result??points())+' очков';
}
async function finish(){
  active=false;
  result=flight.landed?flight.points():0;
  status.textContent='Подводим итог полёта…';
  try{
    if(app.user?.id!==pending.userId)throw new Error('Аккаунт изменился.');
    const data=await app.api('/flight/finish',{method:'POST',body:{requestId:pending.requestId}});
    if(app.user?.id!==pending.userId)throw new Error('Аккаунт изменился.');
    pending=null;
    app.setBalance(data.balance);
    result=data.payout;
    saved.textContent='Награда: '+(result?'+'+result:'0');
    status.textContent=result?'Посадка на корабль! Начислено монет: '+result+'.':'Падение в воду. Потеряно очков: '+flight.points()+'.';
    start.textContent='Ещё полёт · '+launchCost+' монет';
    hud();
  }catch(error){
    autoFlight.checked=false;
    status.textContent=error.message;
    start.textContent='Получить результат';
  }finally{
    start.disabled=false;
    if(autoFlight.checked && app.user.balance<launchCost){
      autoFlight.checked=false;
      status.textContent+=' Для следующего полёта нужно 300 монет.';
    }
    scheduleAuto();
  }
}
function poly(vertices,color){
  ctx.beginPath();vertices.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
  ctx.closePath();ctx.fillStyle=color;ctx.fill();
}
function draw(){
  const {plane,ships,rings,trail}=flight;
  const {ceiling,time,flash,penalty}=flight.effects;
  if(!width)return;
  const sky=ctx.createLinearGradient(0,0,0,height);
  sky.addColorStop(0,'#1c1539');sky.addColorStop(.64,'#73558d');sky.addColorStop(1,'#e3a58f');
  ctx.fillStyle=sky;ctx.fillRect(0,0,width,height);
  scale=Math.min(height/viewHeight,(height-76)/(viewHeight-7));
  const ground=ceiling*scale, sx=width*.29;
  ctx.fillStyle='#e5d6ff77';
  for(let i=0;i<40;i++){
    const x=((i*137-plane.x*scale*.18)%width+width)%width;
    ctx.fillRect(x,(i*71+ground*.17)%height,2,1.5);
  }
  ctx.fillStyle='#ffdbab';ctx.beginPath();ctx.arc(width*.73,height*.29,height*.094,0,Math.PI*2);ctx.fill();
  for(let layer=0;layer<3;layer++){
    const pts=[[0,height]];
    for(let x=0;x<=width+3;x+=3){
      const u=x/scale+plane.x*(.08+layer*.13);
      const ridge=7+5*Math.sin(u*.083+layer)+4*Math.abs(Math.sin(u*.154+layer)) + (2-layer)*5;
      pts.push([x,ground-(ridge+2)*scale]);
    }
    pts.push([width+3,height]);poly(pts,['#756287','#554669','#312941'][layer]);
  }
  const sea=ctx.createLinearGradient(0,ground,0,ground+7*scale);
  sea.addColorStop(0,'#5288a1');sea.addColorStop(1,'#162446');
  ctx.fillStyle=sea;ctx.fillRect(0,ground,width,height-ground);
  for(let i=0;ground<height && i<65;i++){
    const x=((i*137-plane.x*scale*.7-time*6)%width+width)%width;
    ctx.fillStyle=i%4?'#a4dfee70':'#ffddae95';
    ctx.fillRect(x,ground+3+(i*31)%(7*scale-2),6+i%15,1.5);
  }
  const runwayEnd=sx+(5-plane.x)*scale;
  if(runwayEnd>0){
    ctx.fillStyle='#29283e';ctx.fillRect(0,ground-runwayHeight*scale,runwayEnd,runwayHeight*scale);
    ctx.fillStyle='#c2ff86';ctx.fillRect(0,ground-runwayHeight*scale,runwayEnd,2);
  }
  for(const deckStart of ships){
    const shipX=sx+(deckStart-plane.x)*scale;
    if(shipX>=width || shipX+deckLength*scale<0)continue;
    ctx.save();ctx.translate(shipX,ground);ctx.scale(scale,scale);
    const length=deckLength;
    poly([[0,-deckHeight],[length,-deckHeight],[length-5,.5],[3,.5]],'#192336');
    ctx.fillStyle='#aa5c69';ctx.fillRect(4,-1,length-10,1);
    ctx.translate(0,-deckHeight);
    ctx.fillStyle='#464961';ctx.fillRect(length-12,-5,9,5);
    ctx.fillStyle='#23273f';ctx.fillRect(length-14,-7,10,3);
    ctx.fillStyle='#ffdc94';
    for(let j=0;j<4;j++)ctx.fillRect(length-13+j*2,-6.5,1.25,1.2);
    ctx.fillStyle='#e9deff';ctx.fillRect(length-8,-11,.35,4);
    poly([[length-8,-11],[length-4,-10],[length-8,-9]],'#ff7f88');
    ctx.fillStyle='#c2ff86';ctx.fillRect(0,0,length,.55);
    for(let j=2;j<length-2;j+=5)ctx.fillRect(j,1.3,2,.5);
    ctx.restore();
  }
  for(const r of rings){
    const x=sx+(r.x-plane.x)*scale,y=ground-r.y*scale;
    if(r.collected || x>width+24 || x< -24 || y< -24 || y>height+24)continue;
    ctx.save();ctx.translate(x,y);
    const radius=clamp(scale*1.75,10,15);
    if(r.extra){
      const w=Math.max(40,radius*3.1);
      ctx.fillStyle='#ffcf58';ctx.strokeStyle='#fff0aa';ctx.lineWidth=1.5;
      ctx.beginPath();ctx.roundRect(-w/2,-radius,w,2*radius,radius);ctx.fill();ctx.stroke();
      ctx.fillStyle='#43220a';ctx.font='bold '+Math.max(12,radius)+'px system-ui';
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('+'+r.extra,0,0,w-5);
      ctx.restore();continue;
    }
    const color=r.fork?'#ff798d':r.value===5?'#ffcf85':r.value===3?'#d9b3ff':'#bcfb80';
    ctx.lineWidth=1.7;ctx.strokeStyle=color;ctx.fillStyle=r.fork?'#481931':'#201a31';
    ctx.beginPath();ctx.arc(0,0,radius,0,Math.PI*2);ctx.fill();ctx.stroke();
    ctx.fillStyle=color;ctx.font='bold '+Math.max(11,radius*.96)+'px system-ui';
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText((r.fork?'÷':'×')+r.value,0,0);
    ctx.restore();
  }
  ctx.save();
  for(const dot of trail){
    ctx.globalAlpha=Math.max(0,.75-(time-dot.t)*1.5);
    ctx.fillStyle=dot.color;ctx.beginPath();
    ctx.arc(sx+(dot.x-plane.x)*scale,ground-dot.y*scale,scale*.25,0,Math.PI*2);ctx.fill();
  }
  ctx.restore();
  ctx.save();ctx.translate(sx,ground-plane.y*scale);ctx.rotate(-plane.pitch);ctx.scale(scale,scale);
  if(flash>0){ctx.strokeStyle=(penalty?'rgba(255,85,115,':'rgba(193,255,124,')+flash+')';ctx.lineWidth=.55;ctx.beginPath();ctx.moveTo(-4,0);ctx.lineTo(-11,1.3);ctx.stroke()}
  poly([[-4.8,-.4],[-5.7,-2.5],[-4.3,-2.6],[-2.8,-.65],[1,-.8],[3.6,-.35],[4,.3],[2.5,.7],[-2,.55],[-5,.1]],'#e6ded6');
  poly([[-.7,-.65],[.2,-1.7],[1.5,-1.65],[2.2,-.66]],'#8bd5de');
  poly([[-1,-.25],[1.5,.05],[-1.9,2.55],[-3.4,2.45]],'#a396dd');
  poly([[-4.6,-.4],[-2.8,-.3],[-3.5,.45],[-5.8,.85]],'#aaea6c');
  ctx.strokeStyle='#e5ffbd';ctx.lineWidth=.3;ctx.beginPath();const blade=1.6*Math.cos(time*42);
  ctx.moveTo(3.9,-blade);ctx.lineTo(3.9,blade);ctx.stroke();ctx.restore();
}
function tick(t){
  frame=0;if(!active||document.hidden||location.hash!=='#games' || canvas.closest('article').hidden)return;
  remainder+=last===undefined?0:clamp((t-last)/1000,0,.1);last=t;
  while(remainder>=step&&active){flight.advance();remainder-=step;if(flight.landed!==null)void finish()}
  hud();draw();if(active)frame=requestAnimationFrame(tick);
}
const autoFlight=document.querySelector('#flight-auto');
let autoTimer;
autoFlight.checked=false;
function canRepeat(){
  return autoFlight.checked && !start.disabled && !document.hidden && location.hash==='#games' && !canvas.closest('article').hidden;
}
function scheduleAuto(){
  clearTimeout(autoTimer);
  if(canRepeat())autoTimer=setTimeout(()=>{if(canRepeat())start.click()},1000);
}
autoFlight.onchange=()=>{
  clearTimeout(autoTimer);
  if(canRepeat())start.click();
};
function resume(){
  scheduleAuto();
  cancelAnimationFrame(frame);last=undefined;
  if(active&&!document.hidden&&location.hash==='#games' && !canvas.closest('article').hidden)frame=requestAnimationFrame(tick);
}
start.onclick=async()=>{
  if(start.disabled)return;
  clearTimeout(autoTimer);
  if(!app.user){autoFlight.checked=false;app.openLogin('#games');return}
  start.disabled=true;
  const userId=app.user.id;
  if(pending?.userId!==userId)pending={userId,requestId:app.uuid()};
  if(pending.started)return finish();
  try{
    const data=await app.api('/flight/start',{method:'POST',body:{requestId:pending.requestId}});
    if(app.user?.id!==userId)throw new Error('Аккаунт изменился.');
    app.setBalance(data.balance);
    pending.requestId=data.requestId;pending.started=true;
    flight=createFlight(data.seed);
    saved.textContent='Награда: 0';
    result=null;remainder=0;active=true;
    status.textContent='Скорость запуска · '+flight.launchSpeed+' м/с';
    hud();draw();resume();
  }catch(error){
    autoFlight.checked=false;
    if(error.status>0 && error.status<500)pending=null;
    status.textContent=error.message;start.disabled=false;
  }
};
events.on('games:switched',resume);
document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
hud();
new ResizeObserver(()=>{
  width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;
  const ratio=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);draw();
}).observe(canvas);
