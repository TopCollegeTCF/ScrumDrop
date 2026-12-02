(() => {
  const el = id => document.getElementById(id);
  const canvas = el('shaft'), ctx = canvas.getContext('2d');
  // Координаты физики измеряются в блоках. Визуальная проекция использует те же оси X и Y.
  const picks = [
    ['Деревянная', '#bc8457', 14, 1, 35], ['Каменная', '#a8a2ae', 20, 2, 28],
    ['Железная', '#c4dbdd', 28, 3, 18], ['Золотая', '#ffce55', 24, 4, 10],
    ['Алмазная', '#55e4d3', 40, 5, 7], ['Незеритовая', '#ab88bd', 58, 7, 2]
  ];
  const ores = [
    ['#674536','#997052',1,1], ['#414351','#767886',2,5],
    ['#45404c','#e8a541',4,18], ['#3d374f','#c77afb',6,42], ['#283e48','#69eedb',9,95]
  ];
  const rows = new Map(), dust = [];
  let phase='idle', pick=picks[0], hp=0, score=0, depth=0, camera=0, body;
  let width, height, unit, request, previous, accumulator=0, roll=0;
  let best=Number(localStorage.getItem('scrumdrop-shaft-best-v1')) || 0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const materials = [];
  const atlas = new Image();
  atlas.onload = () => {
    for (let i=0; i<12; i++) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 64;
      tile.getContext('2d').drawImage(atlas,(i%4)*128,Math.floor(i/4)*128,128,128,0,0,64,64);
      materials.push(tile);
    }
    render();
  };
  atlas.src = 'mine-materials.jpg';
  function rowAt(y) {
    if (!rows.has(y)) rows.set(y,Array.from({length:8},()=>{
      const r=Math.random(), richness=1-Math.exp(-y/18);
      const kind=y===0?0:r<.10*richness?4:r<.31*richness?3:r<.66*richness?2:r<.78?1:0;
      return {kind,hp:ores[kind][2]};
    }));
    return rows.get(y);
  }
  function updateHud() {
    el('mine-score').textContent=score;
    el('mine-depth').textContent=depth+' м';
    el('mine-best').textContent=best;
    el('mine-hp').textContent=hp+' / '+pick[2]+' HP';
    el('pick-health').max=pick[2]; el('pick-health').value=hp;
  }
  function readyBody() {
    body={x:Number(el('mine-aim').value)-.5,y:-1.45,vx:0,vy:0,angle:-.45,spin:0,cool:0};
  }
  function finish() {
    phase='done';best=Math.max(best,score);localStorage.setItem('scrumdrop-shaft-best-v1',best);
    el('mine-status').textContent='Кирка сломалась. Добыто очков: '+score+'.';
    el('mine-start').disabled=false;el('mine-start').textContent='Бросить ещё';el('mine-aim').disabled=false;
    updateHud();
  }
  function physics(dt) {
    const b=body;
    b.vy=Math.min(13,b.vy+17*dt); b.x+=b.vx*dt;b.y+=b.vy*dt;b.angle+=b.spin*dt;b.cool-=dt;
    if(b.x<.55 || b.x>7.45){b.x=Math.max(.55,Math.min(7.45,b.x));b.vx*=-.75;b.spin*=-.8}
    const sin=Math.sin(b.angle), cos=Math.cos(b.angle);
    for(const [lx,ly] of [[-.40,-.18],[.40,-.14],[0,.49],[0,0]]) {
      const px=b.x+lx*cos-ly*sin, py=b.y+lx*sin+ly*cos+.09;
      const col=Math.floor(px), y=Math.floor(py);
      if(y<0 || col<0 || col>7)continue;
      const block=rowAt(y)[col];
      if(!block.hp || b.cool>0 || b.vy<=0)continue;
      const impact=b.vy;
      b.y-=py-y+.015;b.vy=-Math.max(1.7,Math.min(4.5,impact*.40));
      b.vx=Math.max(-3.4,Math.min(3.4,b.vx*.57+(b.x-px)*3+(Math.random()-.5)*1.2));
      b.spin=(b.x-px)*9+b.vx;b.cool=.09;
      block.hp=Math.max(0,block.hp-pick[3]);hp--;depth=Math.max(depth,y+1);
      if(!block.hp)score+=ores[block.kind][3];
      for(let i=0;i<6;i++)dust.push({x:px,y:py,vx:(Math.random()-.5)*3,vy:-Math.random()*3,life:.36,color:ores[block.kind][1]});
      updateHud();if(!hp)finish();break;
    }
    camera+= (Math.max(0,b.y-1.6)-camera)*(1-Math.exp(-7*dt));
    for(const key of rows.keys())if(key<Math.floor(camera)-4)rows.delete(key);
    for(let i=dust.length-1;i>=0;i--){const d=dust[i];d.life-=dt;d.x+=d.vx*dt;d.y+=d.vy*dt;d.vy+=9*dt;if(d.life<=0)dust.splice(i,1)}
  }
  // Набор объёмных деталей кирки: вращаем вершины и рисуем видимые грани по глубине.
  function drawPick(x,y,size,angle,twist) {
    const parts=[[0,.15, .12,.78,.13,'#ad7546'],[0,-.24,.29,.2,.24,pick[1]]];
    for(const side of [-1,1]) for(let i=1;i<=3;i++)parts.push([side*i*.13,-.29+i*i*.018,.16,.14,.18,pick[1]]);
    const faces=[];
    for(const [cx,cy,w,h,d,color] of parts){
      const pts=[];
      for(let k=0;k<8;k++){
        const a=cx+((k&1)?w:-w)/2, b=cy+((k&2)?h:-h)/2, z=((k&4)?d:-d)/2;
        const u=a*Math.cos(twist)+z*Math.sin(twist), v=b*.97-z*.20;
        pts.push([x+(u*Math.cos(angle)-v*Math.sin(angle))*size,y+(u*Math.sin(angle)+v*Math.cos(angle))*size,z*Math.cos(twist)-a*Math.sin(twist)+b*.2]);
      }
      for(const [indices,shade] of [[[0,1,3,2],.42],[[4,5,7,6],0],[[0,4,6,2],.28],[[1,5,7,3],.22],[[0,1,5,4],.08],[[2,3,7,6],.36]]){
        const points=indices.map(i=>pts[i]);faces.push({points,z:points.reduce((s,p)=>s+p[2],0)/4,color,shade});
      }
    }
    for(const f of faces.sort((a,b)=>a.z-b.z)){ctx.beginPath();f.points.forEach(([a,b],i)=>i?ctx.lineTo(a,b):ctx.moveTo(a,b));ctx.closePath();ctx.fillStyle=f.color;ctx.fill();
      const material=materials[f.color==='#ad7546' ? 5 : 5+picks.indexOf(pick)];
      if(material){
        const [a,b,,d]=f.points;
        ctx.save();ctx.clip();
        ctx.transform((b[0]-a[0])/64,(b[1]-a[1])/64,(d[0]-a[0])/64,(d[1]-a[1])/64,a[0],a[1]);
        ctx.drawImage(material,0,0);ctx.restore();
      }
      ctx.fillStyle='rgba(0,0,0,'+f.shade+')';ctx.fill()}
  }
  function render() {
    if(!unit)return;
    const top=2-camera, count=Math.ceil(height/unit-top);
    ctx.fillStyle='#100c19';ctx.fillRect(0,0,width,height);
    ctx.imageSmoothingEnabled=false;
    if(materials[11]){
      ctx.save();ctx.globalAlpha=.18;ctx.fillStyle=ctx.createPattern(materials[11],'repeat');
      ctx.fillRect(0,0,width,height);ctx.restore();
    }
    for(let y=Math.max(0,Math.floor(camera)-2);y<count;y++)rowAt(y).forEach((b,x)=>{
      if(!b.hp)return;
      const [base,ore,max]=ores[b.kind], sx=x*unit,sy=(y+top)*unit;
      ctx.fillStyle=base;ctx.fillRect(sx+1,sy+1,unit-2,unit-2);
      if(materials[b.kind]) {
        ctx.drawImage(materials[b.kind],sx+1,sy+1,unit-2,unit-2);
      }
      ctx.fillStyle='#ffffff20';ctx.fillRect(sx+1,sy+1,unit-2,unit*.05);
      if(b.hp<max){ctx.strokeStyle='#15101a';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(sx+.3*unit,sy);ctx.lineTo(sx+.56*unit,sy+.35*unit);ctx.lineTo(sx+.42*unit,sy+.54*unit);ctx.stroke()}
    });
    for(const d of dust){ctx.fillStyle=d.color;ctx.fillRect(d.x*unit,(d.y+top)*unit,unit*.07,unit*.07)}
    if(phase!=='done')drawPick(body.x*unit,(body.y+top)*unit,unit*1.04,body.angle,.42+.38*Math.sin(body.angle));
  }
  function launch() {
    let n=Math.random()*100;
    pick=picks.find(p=>(n-=p[4])<0)||picks.at(-1);hp=pick[2];phase='fall';
    body.vx=(Math.random()-.5)*2;body.spin=(Math.random()>.5?1:-1)*3.2;
    el('mine-tool').textContent=pick[0]+' кирка';el('mine-status').textContent='Бросок!';updateHud();
  }
  function frame(t) {
    request=0;
    const dt=Math.min(.05,(t-previous)/1000||0);previous=t;
    if(phase==='roll'){roll+=dt;pick=picks[Math.floor(roll*12)%picks.length];el('mine-tool').textContent=pick[0];if(roll>=(reduced.matches?.24:1.05))launch()}
    else if(phase==='fall'){accumulator+=dt;while(accumulator>=1/120 && phase==='fall'){physics(1/120);accumulator-=1/120}}
    render();if(phase==='roll'||phase==='fall')request=requestAnimationFrame(frame);
  }
  function resume() {
    cancelAnimationFrame(request);previous=performance.now();
    if(!document.hidden && location.hash==='#games')request=requestAnimationFrame(frame);
  }
  function startThrow(){
    if(phase==='roll' || phase==='fall')return;
    rows.clear();dust.length=0;camera=depth=hp=score=roll=accumulator=0;phase='roll';readyBody();
    el('mine-start').disabled=true;el('mine-aim').disabled=true;el('mine-status').textContent='Определяем материал кирки…';updateHud();resume();
  };
  el('mine-start').onclick=startThrow;
  canvas.onclick=event=>{
    if(phase==='roll' || phase==='fall')return;
    const rect=canvas.getBoundingClientRect();
    const lane=Math.max(1,Math.min(8,1+Math.floor((event.clientX-rect.left)*8/rect.width)));
    el('mine-aim').value=lane;
    el('aim-value').textContent=lane+' / 8';
    startThrow();
  };
  el('mine-aim').oninput=()=>{el('aim-value').textContent=el('mine-aim').value+' / 8';if(phase==='idle'){readyBody();render()}};
  new ResizeObserver(()=>{width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;unit=width/8;
    const scale=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx.setTransform(scale,0,0,scale,0,0);render();
  }).observe(canvas);
  document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
  readyBody();el('mine-best').textContent=best;
})();
