// Координаты в метрах: высота положительна вверх, скорость — м/с.
const canvas=document.querySelector('#flight-sky'), ctx=canvas.getContext('2d');
const start=document.querySelector('#flight-start'), status=document.querySelector('#flight-status');
const distance=document.querySelector('#flight-distance'), score=document.querySelector('#flight-score');
const step=1/120, clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
let plane, rings, active=false, heldKey=false, heldPointer=false, frame=0, last, remainder=0;
let width=0,height=0,scale=1, ceiling=0, bonus=0, segment=0, flash=0, time=0;
function reset(){
  plane={x:0,y:34,vx:25,vy:0,pitch:.055,turn:0};
  rings=[{x:36,y:33,value:2}];bonus=segment=flash=time=remainder=0;ceiling=78;
}
function points(){return Math.floor(plane.x)+bonus}
function hud(){
  distance.textContent=Math.floor(plane.x)+' м';
  score.textContent=points()+' очков';
}
function finish(){
  active=false;heldKey=heldPointer=false;start.disabled=false;start.textContent='Ещё полёт';
  status.textContent='Полёт завершён. Дистанция '+Math.floor(plane.x)+' м · '+points()+' очков.';
}
function advance(dt){
  const p=plane, speed=Math.hypot(p.vx,p.vy), path=Math.atan2(p.vy,p.vx);
  const target=heldKey||heldPointer ? .34 : -.115;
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
  if(oldX<ring.x && p.x>=ring.x){
    const crossing=oldY+(p.y-oldY)*(ring.x-oldX)/(p.x-oldX);
    if(Math.abs(crossing-ring.y)<=5){
      bonus+=Math.floor((ring.x-segment)*(ring.value-1));segment=ring.x;
      p.vy+=4+1.6*ring.value;flash=.65;
      status.textContent='Кольцо ×'+ring.value+' · подъём!';
    }
    rings.shift();
  }
  while(!rings.length || rings.at(-1).x<p.x+210){
    const prev=rings.at(-1)??ring;
    rings.push({x:prev.x+29+Math.random()*12,y:clamp(prev.y+(Math.random()-.45)*14,12,65),
      value:[2,2,2,3,3,5][Math.floor(Math.random()*6)]});
  }
  ceiling+=(Math.max(78,p.y+23)-ceiling)*(1-Math.exp(-3*dt));
  if(p.y<=1){p.y=1;finish()}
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
  ctx.fillStyle='#1b1729';ctx.fillRect(0,ground-1.3*scale,width,height);
  for(const r of rings){
    const x=sx+(r.x-plane.x)*scale,y=ground-r.y*scale;
    if(x>width+30||x< -30)continue;
    ctx.save();ctx.translate(x,y);ctx.strokeStyle=r.value===5?'#ffcf85':r.value===3?'#d9b3ff':'#bcfb80';
    ctx.lineWidth=Math.max(2,.55*scale);ctx.shadowColor=ctx.strokeStyle;ctx.shadowBlur=6;
    ctx.beginPath();ctx.ellipse(0,0,3.8*scale,5.5*scale,0,0,Math.PI*2);ctx.stroke();
    ctx.shadowBlur=0;ctx.fillStyle='#201a31';ctx.fill();ctx.fillStyle=ctx.strokeStyle;
    ctx.font='bold '+Math.max(10,2.7*scale)+'px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('×'+r.value,0,0);ctx.restore();
  }
  ctx.save();ctx.translate(sx,ground-plane.y*scale);ctx.rotate(-plane.pitch);ctx.scale(scale,scale);
  if(flash>0){ctx.strokeStyle='rgba(193,255,124,'+flash+')';ctx.lineWidth=.55;ctx.beginPath();ctx.moveTo(-4,0);ctx.lineTo(-11,1.3);ctx.stroke()}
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
  cancelAnimationFrame(frame);last=undefined;heldPointer=heldKey=false;
  if(active&&!document.hidden&&location.hash==='#games')frame=requestAnimationFrame(tick);
}
start.onclick=()=>{
  reset();active=true;start.disabled=true;status.textContent='В полёте';hud();draw();
  canvas.focus({preventScroll:true});resume();
};
canvas.onkeydown=e=>{if(['Space','ArrowUp'].includes(e.code)){e.preventDefault();heldKey=true}};
canvas.onkeyup=e=>{if(['Space','ArrowUp'].includes(e.code)){e.preventDefault();heldKey=false}};
canvas.onblur=()=>{heldKey=heldPointer=false};
canvas.onpointerdown=e=>{if(active&&e.isPrimary){canvas.focus({preventScroll:true});canvas.setPointerCapture(e.pointerId);heldPointer=true}};
canvas.onpointerup=canvas.onlostpointercapture=canvas.onpointercancel=()=>{heldPointer=false};
document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
reset();
new ResizeObserver(()=>{
  width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;
  const ratio=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);scale=height/78;draw();
}).observe(canvas);
