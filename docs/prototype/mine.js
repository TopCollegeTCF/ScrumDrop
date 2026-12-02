(() => {
  const el = id => document.getElementById(id);
  const canvas = el('shaft'), ctx = canvas.getContext('2d');
  // Координаты физики измеряются в блоках. Визуальная проекция использует те же оси X и Y.
  const picks = [
    ['Деревянная', '#bc8457', 28, 1, 35], ['Каменная', '#a8a2ae', 40, 2, 28],
    ['Железная', '#c4dbdd', 56, 3, 18], ['Золотая', '#ffce55', 48, 4, 10],
    ['Алмазная', '#55e4d3', 80, 5, 7], ['Незеритовая', '#ab88bd', 116, 7, 2]
  ];
  const ores = [
    ['#674536','#997052',1,1], ['#414351','#767886',2,5],
    ['#45404c','#e8a541',4,18], ['#3d374f','#c77afb',6,42], ['#283e48','#69eedb',9,95], ['#20182c','#9468b2',14,180]
  ];
  const chestRow=24; // Последний из 25 рядов занимает сокровищница.
  const multipliers=[2,3,4,5,6,7,8,10];
  let chests=[], opened=-1;
  const rows = new Map(), dust = [];
  let phase='idle', pick=picks[0], hp=0, score=0, depth=0, camera=0, body;
  let width, height, unit, request, previous, accumulator=0, roll=0;
  let best=Number(localStorage.getItem('scrumdrop-shaft-best-v1')) || 0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const materials = [];
  function loadAtlas(url, columns, rows, target) {
    const atlas = new Image();
    atlas.onload = () => {
      const w = atlas.width / columns, h = atlas.height / rows;
      for (let i=0; i<columns*rows; i++) {
        const tile=document.createElement('canvas');
        tile.width=tile.height=64;
        tile.getContext('2d').imageSmoothingEnabled=false;
        tile.getContext('2d').drawImage(atlas,(i%columns)*w,Math.floor(i/columns)*h,w,h,0,0,64,64);
        target.push(tile);
      }
      render();
    };
    atlas.src=url;
  }
  loadAtlas('mine-materials.jpg',4,3,materials);
  const chestTiles=[];
  loadAtlas('mine-chests.png',2,1,chestTiles);
  const specialTiles=[];
  loadAtlas('mine-specials.png',3,1,specialTiles);
  const bladeMaterials = [5, 1, 7, 8, 9, 10];
  function rowAt(y) {
    if (!rows.has(y)) rows.set(y,Array.from({length:8},()=>{
      const r=Math.random(), richness=y/chestRow;
      const kind=y===0?0:y>=8 && r<.035*richness?5:r<.10*richness?4:r<.31*richness?3:r<.85*richness?2:r<.78+.22*richness?1:0;
      const bonus=y>0 ? Math.random() : 1;
      const special=bonus<.025 ? 'tnt' : bonus<.04 ? 'bench' : null;
      return {kind,special,hp:special ? 1 : ores[kind][2]};
    }));
    return rows.get(y);
  }
  const healthMeter=el('pick-health');
  const hearts=Array.from({length:10},()=>{
    const heart=document.createElement('i');
    heart.setAttribute('aria-hidden','true');
    healthMeter.append(heart);
    return heart;
  });
  function updateHud() {
    el('mine-score').textContent=score;
    el('mine-depth').textContent=depth+' / '+(chestRow+1)+' м';
    el('mine-best').textContent=best;
    el('mine-hp').textContent=hp+' / '+pick[2]+' HP';
    healthMeter.setAttribute('aria-valuemax',pick[2]);
    healthMeter.setAttribute('aria-valuenow',hp);
    hearts.forEach((heart,i)=>{
      const fill=Math.max(0,Math.min(1,hp/pick[2]*hearts.length-i));
      heart.style.setProperty('--fill',fill*100+'%');
    });
  }
  function readyBody() {
    body={x:Number(el('mine-aim').value),y:-1.45,vx:0,vy:0,angle:-.45,spin:0,cool:0};
  }
  const autoThrow=el('mine-auto');
  let autoTimer;
  function scheduleAuto(){
    clearTimeout(autoTimer);
    if(autoThrow.checked && !document.hidden && location.hash==='#games' && (phase==='idle'||phase==='done')){
      autoTimer=setTimeout(startThrow,1000);
    }
  }
  autoThrow.onchange=()=>{
    clearTimeout(autoTimer);
    if(autoThrow.checked && (phase==='idle'||phase==='done'))startThrow();
  };
  async function finish(message) {
    if(phase!=='fall')return;
    phase='settling';
    await changeMineCoins(score);
    phase='done';best=Math.max(best,score);localStorage.setItem('scrumdrop-shaft-best-v1',best);
    el('mine-status').textContent=(message || 'Кирка сломалась.')+' Начислено монет: '+score+'.';
    el('mine-start').disabled=false;el('mine-start').textContent='Бросить ещё · 500 монет';el('mine-aim').disabled=false;
    updateHud();render();scheduleAuto();
  }
  const blade = [[-.62,-.06],[-.52,-.23],[-.32,-.35],[-.12,-.40],[.12,-.40],[.32,-.35],[.52,-.23],[.62,-.06],[.40,-.18],[.18,-.23],[-.18,-.23],[-.40,-.18]];
  const shaft = [[-.065,-.31],[.065,-.31],[.065,.54],[.045,.58],[-.045,.58],[-.065,.54]];
  const contacts = [...blade,...shaft];
  function contactOffset(lx,ly,angle) {
    const twist=.42+.38*Math.sin(angle);
    const u=lx*Math.cos(twist), v=ly*.974+lx*Math.sin(twist)*.225;
    return [1.04*(u*Math.cos(angle)-v*Math.sin(angle)),1.04*(u*Math.sin(angle)+v*Math.cos(angle))];
  }
  function solid(x,y) {
    return y>=0 && y<chestRow && x>=0 && x<8 && rowAt(y)[x].hp>0;
  }
  function entryFace(ax,ay,px,py,col,row) {
    const dx=px-ax, dy=py-ay;
    let face=null, latest=-1;
    function enter(time,nx,ny,overlap) {
      const along=nx ? ay+time*dy-row : ax+time*dx-col;
      if(along>=-1e-8 && along<=1+1e-8 && time>=0 && time<=1 && time>latest && !solid(col+nx,row+ny)){
        latest=time;face=[overlap,nx,ny];
      }
    }
    if(dx>0 && ax<=col)enter((col-ax)/dx,-1,0,px-col);
    if(dx<0 && ax>=col+1)enter((col+1-ax)/dx,1,0,col+1-px);
    if(dy>0 && ay<=row)enter((row-ay)/dy,0,-1,py-row);
    if(dy<0 && ay>=row+1)enter((row+1-ay)/dy,0,1,row+1-py);
    return face;
  }
  function rebound(b, rx, ry, nx, ny, restitution) {
    // Скорость точки контакта с учётом вращения вокруг центра масс.
    const vx=b.vx-b.spin*ry, vy=b.vy+b.spin*rx;
    const speed=vx*nx+vy*ny;
    if(speed>=0)return;
    const lever=rx*ny-ry*nx, inertia=.17;
    const impulse=-(1+restitution)*speed/(1+lever*lever/inertia);
    const tangent=rx*nx+ry*ny;
    const slip=(-vx*ny+vy*nx)/(1+tangent*tangent/inertia);
    let friction=Math.max(-impulse*.36,Math.min(impulse*.36,-slip));
    if(ny===0) {
      // Продольное трение о стенку может погасить падение, но не обратить его вверх.
      const vertical=friction*nx;
      friction=(b.vy>=0 ? Math.max(-b.vy,Math.min(0,vertical)) : Math.min(-b.vy,Math.max(0,vertical)))*nx;
    }
    b.vx+=impulse*nx-friction*ny;
    b.vy+=impulse*ny+friction*nx;
    b.spin+=(lever*impulse+tangent*friction)/inertia;
  }
  function explode(col,row) {
    // У области чётной ширины центр лежит на пересечении четырёх клеток.
    const cx=col+(col<4 ? 1 : 0), cy=row+1;
    for(let y=Math.max(0,cy-2);y<Math.min(cy+2,chestRow);y++) {
      for(let x=Math.max(0,cx-2);x<Math.min(8,cx+2);x++) {
        if(Math.hypot(x+.5-cx,y+.5-cy)>2)continue;
        const block=rowAt(y)[x];
        if(!block.hp)continue;
        block.hp=0;
        if(!block.special)score+=ores[block.kind][3];
        for(let i=0;i<5;i++)dust.push({x:x+Math.random(),y:y+Math.random(),vx:(x+.5-cx)*3,vy:(y+.5-cy)*3,life:.45,color:i%2?'#ffba52':'#ec6140'});
      }
    }
    el('mine-status').textContent='Динамит взорвался!';
  }
  function physics(dt) {
    const b=body;
    const oldX=b.x, oldY=b.y, oldAngle=b.angle;
    b.vy=Math.min(13,b.vy+17*dt); b.spin*=Math.exp(-.32*dt);
    b.x+=b.vx*dt;b.y+=b.vy*dt;b.angle+=b.spin*dt;b.cool-=dt;
    for(const [lx,ly] of contacts) {
      const [rx,ry]=contactOffset(lx,ly,b.angle);
      const [oldRx,oldRy]=contactOffset(lx,ly,oldAngle);
      let px=b.x+rx;
      if(px<.02 || px>7.98){
        const normal=px<.02?1:-1;
        b.x+=(normal===1?.02:7.98)-px;
        rebound(b,rx,ry,normal,0,.32);
        px=b.x+rx;
      }
      const py=b.y+ry, col=Math.floor(px), y=Math.floor(py);
      if(y<0 || col<0 || col>7)continue;
      if(y>=chestRow){
        opened=col;depth=chestRow+1;
        const mined=score;
        score*=chests[col];
        camera=chestRow+2-height/unit*.48;
        finish('Сундук! '+mined+' × '+chests[col]+' = '+score+' очков.');
        return;
      }
      const block=rowAt(y)[col];
      if(!block.hp)continue;
      const face=entryFace(oldX+oldRx,oldY+oldRy,px,py,col,y);
      if(!face)continue;
      const [overlap,nx,ny]=face;
      const strikes=b.cool<=0;
      const breaks=strikes && block.hp<=pick[3];
      if(breaks){
        b.vx*=.86;b.vy*=.74;b.spin*=.87;
      }else{
        b.x+=nx*(overlap+.002);b.y+=ny*(overlap+.002);
        rebound(b,rx,ry,nx,ny,.22);
      }
      if(!strikes)continue;
      if(ny===-1){
        const direction=b.x<.8 ? 1 : b.x>7.2 ? -1 : Math.random()<.5 ? -1 : 1;
        b.vx=direction*(1.9+Math.random()*1.8);
        b.vy=-Math.max(2.4, Math.min(4.4, Math.abs(b.vy)*.45+1.8));
        b.spin+=direction*(1+Math.random()*1.5);
      }
      b.cool=.16;
      hp--;depth=Math.max(depth,y+1);
      if(block.special==='tnt')explode(col,y);
      else if(block.special==='bench'){
        block.hp=0;
        pick=picks[Math.min(picks.indexOf(pick)+1,picks.length-1)];
        hp=pick[2];
        el('mine-tool').textContent=pick[0]+' кирка';
        el('mine-status').textContent='Верстак! '+pick[0]+' кирка · прочность восстановлена.';
      }else{
        block.hp=Math.max(0,block.hp-pick[3]);
        if(!block.hp)score+=ores[block.kind][3];
      }
      for(let i=0;i<6;i++)dust.push({x:px,y:py,vx:(Math.random()-.5)*3,vy:-Math.random()*3,life:.36,color:ores[block.kind][1]});
      updateHud();if(!hp)finish();break;
    }
    camera+= (Math.max(0,b.y-1.6)-camera)*(1-Math.exp(-7*dt));
    for(let i=dust.length-1;i>=0;i--){const d=dust[i];d.life-=dt;d.x+=d.vx*dt;d.y+=d.vy*dt;d.vy+=9*dt;if(d.life<=0)dust.splice(i,1)}
  }
  // Выдавливаем силуэты головы, рукояти и обмотки в объёмные детали.
  const sprite = document.createElement('canvas');
  const spriteUnit = 64; // Плотность пикселей такая же, как у одного блока.
  sprite.width = sprite.height = spriteUnit * 1.5;
  const spriteCtx = sprite.getContext('2d');
  spriteCtx.imageSmoothingEnabled = false;
  function drawPick(x,y,size,angle,twist,model=pick) {
    spriteCtx.clearRect(0,0,sprite.width,sprite.height);
    paintPick(spriteCtx,sprite.width/2,sprite.height/2,spriteUnit,angle,twist,model);
    ctx.drawImage(sprite,x-size*.75,y-size*.75,size*1.5,size*1.5);
  }
  function paintPick(ctx,x,y,size,angle,twist,model) {
    const faces=[];
    let layer=0;
    const rect=(l,t,r,b)=>[[l,t],[r,t],[r,b],[l,b]];
    function prism(shape,thickness,color,texture,offset=0){
      const layers=[-thickness/2,thickness/2].map(z=>shape.map(([a,b])=>{
        const depth=z+offset, u=a*Math.cos(twist)+depth*Math.sin(twist);
        const w=depth*Math.cos(twist)-a*Math.sin(twist), v=b*.974-w*.225;
        return [x+size*(u*Math.cos(angle)-v*Math.sin(angle)),y+size*(u*Math.sin(angle)+v*Math.cos(angle)),w*.974+b*.225];
      }));
      function face(points,shade,tex){
        faces.push({points,shade,tex,color,layer,z:points.reduce((sum,p)=>sum+p[2],0)/points.length});
      }
      face(layers[0],.42);face(layers[1],0,texture);
      shape.forEach((v,i)=>{
        const j=(i+1)%shape.length;
        face([layers[0][i],layers[0][j],layers[1][j],layers[1][i]],shape[j][0]>v[0]?.1:.38);
      });
    }
    prism(shaft,.145,'#966238',5);
    for(let i=0;i<4;i++){
      const t=.20+i*.085;
      prism(rect(-.075,t,.075,t+.05),.16,'#493031');
    }
    layer=1;
    prism(blade,.23,model[1],bladeMaterials[picks.indexOf(model)]);
    layer=2;
    prism(rect(-.085,-.33,.085,-.19),.04,model[1],bladeMaterials[picks.indexOf(model)],.108);
    layer=3;
    prism(rect(-.026,-.289,.026,-.245),.018,'#d3c4a4',null,.14);
    for(const f of faces.sort((a,b)=>a.layer-b.layer || a.z-b.z)){
      ctx.beginPath();f.points.forEach(([a,b],i)=>i?ctx.lineTo(a,b):ctx.moveTo(a,b));ctx.closePath();
      ctx.fillStyle=f.color;ctx.fill();
      const texture=materials[f.tex];
      if(texture){
        ctx.save();ctx.clip();ctx.translate(x,y);ctx.rotate(angle);
        ctx.transform(Math.cos(twist),Math.sin(twist)*.225,0,.974,0,0);
        ctx.scale(size/64,size/64);ctx.fillStyle=ctx.createPattern(texture,'repeat');
        ctx.fillRect(-64,-64,128,128);ctx.restore();
      }
      ctx.fillStyle='rgba(0,0,0,'+f.shade+')';ctx.fill();
    }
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
    for(let y=Math.max(0,Math.floor(camera)-2);y<Math.min(count,chestRow);y++)rowAt(y).forEach((b,x)=>{
      if(!b.hp)return;
      const [base,ore,max]=ores[b.kind], sx=x*unit,sy=(y+top)*unit;
      ctx.fillStyle=b.special==='tnt'?'#ca4737':b.special==='bench'?'#a77144':base;ctx.fillRect(sx+1,sy+1,unit-2,unit-2);
      const texture=b.special==='tnt'?specialTiles[0]:b.special==='bench'?specialTiles[1]:b.kind===5?specialTiles[2]:materials[b.kind];
      if(texture) {
        ctx.drawImage(texture,sx+1,sy+1,unit-2,unit-2);
      }
      ctx.fillStyle='#ffffff20';ctx.fillRect(sx+1,sy+1,unit-2,unit*.05);
      if(!b.special && b.hp<max){ctx.strokeStyle='#15101a';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(sx+.3*unit,sy);ctx.lineTo(sx+.56*unit,sy+.35*unit);ctx.lineTo(sx+.42*unit,sy+.54*unit);ctx.stroke()}
    });
    const chestY=(chestRow+top)*unit;
    if(chestY<height && chestY+unit>0){
      for(let x=0;x<8;x++){
        ctx.save();ctx.translate(x*unit,chestY);ctx.scale(unit/32,unit/32);
        const tile=chestTiles[x===opened?1:0];
        if(tile)ctx.drawImage(tile,0,0,32,32);
        if(x===opened){
          ctx.fillStyle='#ffedab';ctx.font='bold 8px system-ui';ctx.textAlign='center';
          ctx.fillText('×'+chests[x],16,17);
        }
        ctx.restore();
      }
    }
    for(const d of dust){ctx.fillStyle=d.color;ctx.fillRect(d.x*unit,(d.y+top)*unit,unit*.07,unit*.07)}
    if(phase==='roll')drawReel();
    else if(phase!=='done')drawPick(body.x*unit,(body.y+top)*unit,unit*1.04,body.angle,.42+.38*Math.sin(body.angle));
  }
  let targetSlot=0;
  function drawReel() {
    const duration=reduced.matches ? 0 : 2.2;
    const t=duration ? Math.min(1,roll/duration) : 1;
    const position=targetSlot*(1-Math.pow(1-t,3));
    const slot=Math.min(116,(width-24)/3), mid=height/2;
    const nearest=Math.round(position);
    ctx.save();
    ctx.fillStyle='#090610b8';ctx.fillRect(0,0,width,height);
    ctx.fillStyle='#191222';ctx.fillRect(0,mid-91,width,182);
    ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillStyle='#ebdffb';ctx.font='600 16px system-ui';
    ctx.fillText(t===1?'Выпала кирка':'Выбор кирки',width/2,mid-68);
    for(let i=nearest-3;i<=nearest+3;i++){
      const model=picks[(i%picks.length+picks.length)%picks.length];
      const x=width/2+(i-position)*slot;
      ctx.fillStyle=i===nearest?'#3a2450':'#22192c';
      ctx.fillRect(x-slot/2+2,mid-42,slot-4,90);
      drawPick(x,mid-4,Math.min(54,slot*.57),-.46,.35,model);
      ctx.fillStyle=i===nearest?'#ffffff':'#bfaecc';
      ctx.font='600 '+Math.min(13,slot*.145)+'px system-ui';
      ctx.fillText(model[0],x,mid+35);
    }
    ctx.strokeStyle='#ae75ed';ctx.lineWidth=2;
    ctx.strokeRect(width/2-slot/2+2,mid-42,slot-4,90);
    ctx.fillStyle='#adf165';ctx.beginPath();
    ctx.moveTo(width/2-6,mid-53);ctx.lineTo(width/2+6,mid-53);
    ctx.lineTo(width/2,mid-44);ctx.fill();
    ctx.fillStyle='#adf165';ctx.font='600 14px system-ui';
    if(t===1)ctx.fillText(pick[2]+' HP',width/2,mid+70);
    ctx.restore();
  }
  function launch() {
    hp=pick[2];phase='fall';
    body.vx=(Math.random()-.5)*2;body.spin=(Math.random()>.5?1:-1)*3.2;
    el('mine-tool').textContent=pick[0]+' кирка';el('mine-status').textContent='Бросок!';updateHud();
  }
  function frame(t) {
    request=0;
    const dt=Math.min(.05,(t-previous)/1000||0);previous=t;
    if(phase==='roll'){roll+=dt;if(roll >= (reduced.matches ? .85 : 3.05))launch()}
    else if(phase==='fall'){accumulator+=dt;while(accumulator>=1/120 && phase==='fall'){physics(1/120);accumulator-=1/120}}
    render();if(phase==='roll'||phase==='fall')request=requestAnimationFrame(frame);
  }
  function resume() {
    scheduleAuto();
    cancelAnimationFrame(request);previous=performance.now();
    if(!document.hidden && location.hash==='#games')request=requestAnimationFrame(frame);
  }
  async function startThrow(){
    if(phase!=='idle' && phase!=='done')return;
    clearTimeout(autoTimer);
    const before=phase;
    phase='paying';
    if(!await changeMineCoins(-500)){
      phase=before;
      autoThrow.checked=false;
      const notice='Недостаточно монет. Для броска нужно 500.';
      el('mine-status').textContent=before==='done' && !el('mine-status').textContent.includes(notice) ? el('mine-status').textContent+' '+notice : notice;
      return;
    }
    chests=multipliers.slice();opened=-1;
    for(let i=chests.length-1;i>0;i--){
      const j=Math.floor(Math.random()*(i+1));
      [chests[i],chests[j]]=[chests[j],chests[i]];
    }
    rows.clear();dust.length=0;camera=depth=hp=score=roll=accumulator=0;phase='roll';readyBody();
    let weight=Math.random()*100;
    pick=picks.find(model=>(weight-=model[4])<0)||picks.at(-1);
    targetSlot=2*picks.length+picks.indexOf(pick);
    el('mine-tool').textContent='Выбор кирки';
    el('mine-start').disabled=true;el('mine-aim').disabled=true;el('mine-status').textContent='Определяем материал кирки…';updateHud();resume();
  };
  el('mine-start').onclick=startThrow;
  canvas.onclick=event=>{
    if(phase==='roll' || phase==='fall')return;
    const rect=canvas.getBoundingClientRect();
    el('mine-aim').value=(event.clientX-rect.left)*8/rect.width;
    alignHand();
    startThrow();
  };
  function alignHand(){
    const aim=el('mine-aim');
    aim.parentElement.style.setProperty('--fraction',(Number(aim.value)-.5)/7);
    if(phase==='done'){phase='idle';camera=0;}
    if(phase==='idle'){readyBody();render();}
  }
  el('mine-aim').oninput=alignHand;
  new ResizeObserver(()=>{width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;unit=width/8;
    const scale=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx.setTransform(scale,0,0,scale,0,0);render();
  }).observe(canvas);
  document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
  readyBody();el('mine-best').textContent=best;
})();
