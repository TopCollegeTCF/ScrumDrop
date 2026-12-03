// Координаты в метрах: высота положительна вверх, скорость — м/с.
const canvas=document.querySelector('#flight-sky'), ctx=canvas.getContext('2d');
const start=document.querySelector('#flight-start'), status=document.querySelector('#flight-status');
const distance=document.querySelector('#flight-distance'), score=document.querySelector('#flight-score');
const step=1/120, clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const deckHeight=6, deckLength=80;
const saved=document.querySelector('#flight-saved');
const savedKey='scrumdrop-flight-saved-v1';
let deckStart, deckEnd, result=null;
function showSaved(){
  saved.textContent='Сохранено: '+Number(localStorage.getItem(savedKey)||0).toLocaleString('ru-RU');
}
showSaved();
window.addEventListener('storage',event=>{if(event.key===savedKey)showSaved()});
let launchSpeed, penalty=false;
let plane, rings, active=false, frame=0, last, remainder=0;
let width=0,height=0,scale=1, ceiling=0, bonus=0, segment=0, flash=0, time=0;
function reset(launch=false){
  deckStart=launch?260+Math.floor(Math.random()*151):Infinity;
  deckEnd=deckStart+deckLength;
  result=null;
  launchSpeed=launch?20+Math.floor(Math.random()*13):25;
  plane={x:0,y:7,vx:launchSpeed,vy:launchSpeed*.26,pitch:.35,turn:0};
  rings=[{x:36,y:19+(Math.random()-.5)*14,value:2}];
  for(let x=72;x<=252;x+=36){
    const fork=x%72===0;
    const y=(x===72 ? 35 : x===252 ? 36 : 41)+(Math.random()-.5)*18;
    const values=fork?[2,3]:[2,3,5];
    rings.push({x,y,fork,value:values[Math.floor(Math.random()*values.length)]});
  }
  bonus=segment=flash=time=remainder=0;ceiling=68;penalty=false;
}
function points(){return Math.floor(plane.x)+bonus}
function hud(){
  if(!active)distance.textContent='Дистанция · '+Math.floor(plane.x)+' м';
  else if(plane.x<deckStart)distance.textContent='До палубы '+Math.ceil(deckStart-plane.x)+' м';
  else if(plane.x<=deckEnd)distance.textContent='Палуба · '+Math.ceil(deckEnd-plane.x)+' м';
  else distance.textContent='За палубой';
  if(active && plane.x>=deckStart-75 && flash===0)status.textContent=plane.x>deckEnd?'Самолёт перелетел корабль':'Заход на посадку';
  score.textContent=(result??points())+' очков';
}
function finish(landed){
  active=false;start.disabled=false;start.textContent='Ещё полёт';
  result=landed?points():0;
  if(landed){
    const total=Number(localStorage.getItem(savedKey)||0)+result;
    localStorage.setItem(savedKey,String(total));
    showSaved();
    status.textContent='Посадка на корабль! Сохранено очков за полёт: '+result+'.';
  }else{
    status.textContent='Самолёт упал в воду. Потеряно очков за полёт: '+points()+'.';
  }
}
function advance(dt){
  const p=plane, speed=Math.hypot(p.vx,p.vy), path=Math.atan2(p.vy,p.vx);
  // После старта самолёт набирает высоту, выравнивается и планирует к палубе.
  const target=p.x<75 ? .39 : p.x<210 ? .015 : -.30;
  p.turn+=((target-p.pitch)*8-p.turn*4)*dt;
  p.pitch+=p.turn*dt;
  const alpha=clamp(p.pitch-path,-.8,.8);
  // При большом угле атаки поток срывается: подъёмная сила падает, сопротивление растёт.
  const stall=clamp((Math.abs(alpha)-.29)/.42,0,1);
  const lift=.034*speed*speed*(.37+3.1*alpha)*(1-.74*stall);
  const drag=speed*speed*(.0065+.022*alpha*alpha+.032*stall);
  p.vx+=(5.6*Math.cos(p.pitch)-drag*p.vx/speed-lift*p.vy/speed)*dt;
  p.vy+=(5.6*Math.sin(p.pitch)-drag*p.vy/speed+lift*p.vx/speed-9.81)*dt;
  p.vx=Math.max(3,p.vx);
  const oldX=p.x,oldY=p.y;
  p.x+=p.vx*dt;p.y+=p.vy*dt;time+=dt;flash=Math.max(0,flash-dt);
  const ring=rings[0];
  if(ring && oldX<ring.x && p.x>=ring.x){
    const crossing=oldY+(p.y-oldY)*(ring.x-oldX)/(p.x-oldX);
    if(Math.abs(crossing-ring.y)<=5){
      penalty=Boolean(ring.fork);
      if(penalty){
        bonus=Math.floor(points()/ring.value)-Math.floor(p.x);
        p.vy=Math.min(-4,p.vy-5-2*ring.value);
        status.textContent='Вилы ÷'+ring.value+' · потеря высоты!';
      }else{
        bonus+=Math.floor((ring.x-segment)*(ring.value-1));
        p.vy+=4+1.6*ring.value;
        status.textContent='Кольцо ×'+ring.value+' · подъём!';
      }
      segment=ring.x;flash=.65;
    }
    rings.shift();
  }
  ceiling=Math.max(68,p.y+18);
  const contact=deckHeight+1;
  if(oldY>=contact && p.y<contact){
    const x=oldX+(p.x-oldX)*(oldY-contact)/(oldY-p.y);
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
  scale=height/(ceiling+10);
  const ground=ceiling*scale, sx=width*.24;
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
  const sea=ctx.createLinearGradient(0,ground,0,height);
  sea.addColorStop(0,'#5288a1');sea.addColorStop(1,'#162446');
  ctx.fillStyle=sea;ctx.fillRect(0,ground,width,height-ground);
  for(let i=0;i<65;i++){
    const x=((i*137-plane.x*scale*.7-time*6)%width+width)%width;
    ctx.fillStyle=i%4?'#a4dfee70':'#ffddae95';
    ctx.fillRect(x,ground+3+(i*31)%(height-ground-2),6+i%15,1.5);
  }
  const runwayEnd=sx+(5-plane.x)*scale;
  if(runwayEnd>0){
    ctx.fillStyle='#29283e';ctx.fillRect(0,ground-deckHeight*scale,runwayEnd,deckHeight*scale);
    ctx.fillStyle='#c2ff86';ctx.fillRect(0,ground-deckHeight*scale,runwayEnd,2);
  }
  const shipX=sx+(deckStart-plane.x)*scale;
  if(shipX<width){
    ctx.save();ctx.translate(shipX,ground);ctx.scale(scale,scale);
    const length=deckEnd-deckStart;
    poly([[0,-6],[length,-6],[length-5,.5],[3,.5]],'#192336');
    ctx.fillStyle='#aa5c69';ctx.fillRect(4,-1,length-10,1);
    ctx.fillStyle='#464961';ctx.fillRect(length-12,-11,9,5);
    ctx.fillStyle='#23273f';ctx.fillRect(length-14,-13,10,3);
    ctx.fillStyle='#ffdc94';
    for(let j=0;j<4;j++)ctx.fillRect(length-13+j*2,-12.5,1.25,1.2);
    ctx.fillStyle='#e9deff';ctx.fillRect(length-8,-17,.35,4);
    poly([[length-8,-17],[length-4,-16],[length-8,-15]],'#ff7f88');
    ctx.fillStyle='#c2ff86';ctx.fillRect(0,-deckHeight,length,.55);
    for(let j=2;j<length-2;j+=5)ctx.fillRect(j,-4.7,2,.5);
    ctx.restore();
  }
  for(const r of rings){
    const x=sx+(r.x-plane.x)*scale,y=ground-r.y*scale;
    if(x>width+30||x< -30)continue;
    ctx.save();ctx.translate(x,y);ctx.strokeStyle=r.value===5?'#ffcf85':r.value===3?'#d9b3ff':'#bcfb80';
    ctx.lineWidth=Math.max(2,.55*scale);ctx.shadowColor=ctx.strokeStyle;ctx.shadowBlur=6;
    if(r.fork){
      ctx.strokeStyle='#ff707e';ctx.shadowColor='#e6436a';ctx.lineCap='round';
      ctx.beginPath();ctx.moveTo(0,4);ctx.lineTo(0,5*scale);
      for(const side of [-1,0,1]){
        const forkX=side*2.6*scale;
        ctx.moveTo(0,4);ctx.lineTo(forkX,-scale);ctx.lineTo(forkX,-5*scale);
      }
      ctx.stroke();ctx.shadowBlur=0;
      ctx.fillStyle='#4e172d';ctx.fillRect(-3.4*scale,0,6.8*scale,4.2*scale);
      ctx.fillStyle='#ffb1b9';ctx.font='bold '+Math.max(11,3*scale)+'px system-ui';
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('÷'+r.value,0,2*scale);
      ctx.restore();continue;
    }
    ctx.beginPath();ctx.ellipse(0,0,3.8*scale,5.5*scale,0,0,Math.PI*2);ctx.stroke();
    ctx.shadowBlur=0;ctx.fillStyle='#201a31';ctx.fill();ctx.fillStyle=ctx.strokeStyle;
    ctx.font='bold '+Math.max(10,2.7*scale)+'px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('×'+r.value,0,0);ctx.restore();
  }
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
  frame=0;if(!active||document.hidden||location.hash!=='#games')return;
  remainder+=last===undefined?0:clamp((t-last)/1000,0,.1);last=t;
  while(remainder>=step&&active){advance(step);remainder-=step}
  hud();draw();if(active)frame=requestAnimationFrame(tick);
}
function resume(){
  cancelAnimationFrame(frame);last=undefined;
  if(active&&!document.hidden&&location.hash==='#games')frame=requestAnimationFrame(tick);
}
start.onclick=()=>{
  reset(true);active=true;start.disabled=true;status.textContent='Скорость запуска · '+launchSpeed+' м/с';hud();draw();
  resume();
};
document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
reset();hud();
new ResizeObserver(()=>{
  width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;
  const ratio=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);scale=height/78;draw();
}).observe(canvas);
