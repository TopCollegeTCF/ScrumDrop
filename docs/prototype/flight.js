// Координаты в метрах: высота положительна вверх, скорость — м/с.
const canvas=document.querySelector('#flight-sky'), ctx=canvas.getContext('2d');
const start=document.querySelector('#flight-start'), status=document.querySelector('#flight-status');
const distance=document.querySelector('#flight-distance'), score=document.querySelector('#flight-score');
const step=1/120, clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const runwayHeight=6, deckHeight=4.5, deckLength=80;
const saved=document.querySelector('#flight-saved');
const launchCost=300;
let ships, nextColumn, result=null;
let launchSpeed, penalty=false;
const trail=[];
const viewHeight=49;
let plane, rings, active=false, frame=0, last, remainder=0;
let width=0,height=0,scale=1, ceiling=0, bonus=0, segment=0, flash=0, time=0;
function reset(launch=false){
  ships=[105+Math.random()*100];nextColumn=80;
  result=null;
  launchSpeed=launch?33+Math.floor(Math.random()*15):40;
  plane={x:0,y:7,vx:launchSpeed,vy:launchSpeed*.26,pitch:.35,turn:0};
  rings=[];trail.length=0;
  extendRoute();
  bonus=segment=flash=time=remainder=0;ceiling=viewHeight-7;penalty=false;
}
function extendRoute(){
  while(ships[0]+deckLength<plane.x-80)ships.shift();
  while(ships.at(-1)<plane.x+180)ships.push(ships.at(-1)+deckLength+50+Math.random()*145);
  while(rings.length && rings[0].x<plane.x-80)rings.shift();
  if(nextColumn>=plane.x+145)return;
  // На каждом участке выбираем одну случайную высоту.
  while(nextColumn<plane.x+145){
    const x=nextColumn;
    nextColumn+=10;
    const center=x<160 ? 36 : Math.max(19,plane.y*.65+13);
    const base=center-13+Math.random()*10;
    const lane=x===80 ? 1 : Math.floor(Math.random()*3);
    const heightRoll=base+lane*10;
    const floor=ships.some(start=>x>=start-4 && x<=start+deckLength) ? 16 : 6;
    if((lane===0 && Math.random()<.25) || heightRoll<floor)continue;
    // Расширяем диапазон высот, сохраняя просвет над водой и палубой.
    const low=Math.max(floor,center-13);
    const bottom=Math.max(floor,center-20);
    const y=bottom+(heightRoll-low)/(center+17-low)*(center+23-bottom);
    const fork=Math.random()<.30;
    if(!fork && Math.random()<.25){
      rings.push({x,y,extra:100+Math.floor(Math.random()*201)});
      continue;
    }
    const values=fork?[2,2,3]:[2,2,3,5];
    rings.push({x,y,fork,value:values[Math.floor(Math.random()*values.length)]});
  }
  rings.sort((a,b)=>a.x-b.x);
 }
function points(){return Math.floor(plane.x)+bonus}
function hud(){
  const deckStart=ships.find(x=>x+deckLength>=plane.x);
  distance.textContent='Дистанция · '+Math.floor(plane.x)+' м';
  if(active && flash===0 && time>1.2){
    status.textContent=plane.x>=deckStart?'Под самолётом палуба':'До следующего корабля '+Math.ceil(deckStart-plane.x)+' м';
  }
  score.textContent=(result??points())+' очков';
}
async function finish(landed){
  active=false;
  result=landed?points():0;
  try{
    if(landed){
      if(!await changeMineCoins(result))throw new Error('Не удалось начислить монеты.');
      saved.textContent='Награда: +'+result;
      status.textContent='Посадка на корабль! Начислено монет: '+result+'.';
    }else{
      status.textContent='Падение в воду. Потеряно очков: '+points()+'.';
    }
  }catch(error){
    autoFlight.checked=false;
    status.textContent=error.message;
  }finally{
    start.disabled=false;start.textContent='Ещё полёт · '+launchCost+' монет';
    if(autoFlight.checked && balance()<launchCost){
      autoFlight.checked=false;
      status.textContent+=' Для следующего полёта нужно 300 монет.';
    }
    scheduleAuto();
  }
}
function advance(dt){
  const p=plane, speed=Math.hypot(p.vx,p.vy), path=Math.atan2(p.vy,p.vx);
  // Высоту после взлёта определяют скорость и импульсы от предметов.
  const target=p.x<71 ? .34 : -.14;
  p.turn+=((target-p.pitch)*8-p.turn*4)*dt;
  p.pitch+=p.turn*dt;
  const alpha=clamp(p.pitch-path,-.8,.8);
  // При большом угле атаки поток срывается: подъёмная сила падает, сопротивление растёт.
  const stall=clamp((Math.abs(alpha)-.29)/.42,0,1);
  const lift=.016*speed*speed*(.37+3.1*alpha)*(1-.74*stall);
  const drag=speed*speed*(.005+.022*alpha*alpha+.032*stall);
  p.vx+=(9*Math.cos(p.pitch)-drag*p.vx/speed-lift*p.vy/speed)*dt;
  p.vy+=(9*Math.sin(p.pitch)-drag*p.vy/speed+lift*p.vx/speed-9.81)*dt;
  p.vx=Math.max(3,p.vx);
  const oldX=p.x,oldY=p.y;
  p.x+=p.vx*dt;p.y+=p.vy*dt;time+=dt;flash=Math.max(0,flash-dt);
  extendRoute();
  for(const ring of rings){
    if(ring.x>p.x)break;
    if(ring.x<=oldX)continue;
    const crossing=oldY+(p.y-oldY)*(ring.x-oldX)/(p.x-oldX);
    if(Math.abs(crossing-ring.y)<=2.6){
      penalty=Boolean(ring.fork);
      if(penalty){
        bonus=Math.floor(points()/ring.value)-Math.floor(p.x);
        const slowdown=ring.value===3?30:20;
        p.vx*=1-slowdown/100;
        p.vy=clamp(p.vy*.28-19-4*ring.value,-39,-20);
        status.textContent='Штраф ÷'+ring.value+' · скорость −'+slowdown+'%';
      }else if(ring.extra){
        bonus+=ring.extra;
        p.vy=clamp(p.vy*.28+22,18,38);
        status.textContent='Золотой бонус · +'+ring.extra;
      }else{
        bonus+=Math.floor((ring.x-segment)*(ring.value-1));
        p.vy=clamp(p.vy*.28+16+3*ring.value,18,38);
        status.textContent='Кольцо ×'+ring.value+' · подъём!';
      }
      p.pitch=Math.atan2(p.vy,p.vx)*.48;
      p.turn=0;
      segment=ring.x;flash=.42;ring.collected=true;
    }
  }
  if(!trail.length || time-trail.at(-1).t>=.025){
    trail.push({x:p.x,y:p.y,t:time,color:flash>0?(penalty?'#ff727f':'#b8ff83'):'#e9ddff'});
    if(trail.length>22)trail.shift();
  }
  const follow=Math.max(viewHeight-7,p.y+viewHeight*.52+p.vy*.09);
  ceiling+=(follow-ceiling)*(1-Math.exp(-8*dt));
  const deckStart=ships.find(x=>x+deckLength>=oldX);
  const deckEnd=deckStart+deckLength;
  const contact=deckHeight+1;
  // Колёса могут зацепить край палубы при небольшом недолёте по высоте.
  const atEdge=oldX<deckStart && p.x>=deckStart && p.vy<=0 && p.y>=contact-1.5 && p.y<=contact;
  if(atEdge || (oldY>=contact && p.y<contact)){
    const x=atEdge ? deckStart : oldX+(p.x-oldX)*(oldY-contact)/(oldY-p.y);
    if(x>=deckStart && x<=deckEnd){
      p.x=x;p.y=contact;p.vx=p.vy=p.pitch=p.turn=0;
      finish(true);return;
    }
  }
  // При ударе о борт самолёт остаётся у кормы и падает в воду.
  if(p.x>=deckStart && p.x<=deckEnd && p.y<contact){
    p.x=deckStart-4;
    p.vx=3;p.vy=Math.min(-6,p.vy);
  }
  if(p.y<=1){p.y=1;finish(false)}
}
function poly(vertices,color){
  ctx.beginPath();vertices.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
  ctx.closePath();ctx.fillStyle=color;ctx.fill();
}
function draw(){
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
  while(remainder>=step&&active){advance(step);remainder-=step}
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
  start.disabled=true;
  try{
    if(!await changeMineCoins(-launchCost))throw new Error('Недостаточно монет. Для полёта нужно 300.');
  }catch(error){
    autoFlight.checked=false;
    status.textContent=error.message;start.disabled=false;return;
  }
  saved.textContent='Награда: 0';
  reset(true);active=true;status.textContent='Скорость запуска · '+launchSpeed+' м/с';hud();draw();
  resume();
};
document.addEventListener('gamechange',resume);
document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
reset();hud();
new ResizeObserver(()=>{
  width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;
  const ratio=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);draw();
}).observe(canvas);
