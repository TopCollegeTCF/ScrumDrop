// Мини-игра «Шахта». Правила и расчёт — общий с сервером движок shared/games/mine-engine.mjs.
import {createRound,picks,ores,throwCost,blade,shaft} from '../../../shared/games/mine-engine.mjs';
import { SD as app } from '../../core/context.js';
import { events } from '../../core/events.js';
(() => {
  const el = id => document.getElementById(id);
  const canvas = el('shaft'), ctx = canvas.getContext('2d');
  let round=createRound(0,3.5), phase='idle', camera=0, payout=0, pending=null;
  const countInput=el('mine-count');
  function preview(){
    round=createRound(0,Number(el('mine-aim').value),Number(countInput.querySelector(':checked').value));
    camera=0;phase='idle';el('mine-status').textContent='';
    showRules();updatePrice();updateHud();render();
  }
  function updatePrice(){
    el('mine-start').textContent='Бросить · '+throwCost(Number(countInput.querySelector(':checked').value)).toLocaleString('ru-RU')+' монет';
  }
  function showRules(){
    const {percent,hardRows,obsidianFrom,noBenchFrom,chestRow}=round;
    el('mine-rules').textContent='На глубине '+(chestRow+1)+' м находятся сундуки. С '+obsidianFrom+' м обсидиан встречается вдвое чаще, с '+noBenchFrom+' м нет верстаков. '+
      (hardRows?'С '+(chestRow-hardRows+1)+' м удар по породе расходует 2 HP. ':'')+
      'За добычу начисляется '+percent+'% базовых очков с округлением общей суммы до умножения сундуком.';
  }
  showRules();
  countInput.onchange=preview;
  let width, height, unit, request, previous, accumulator=0, roll=0;
  let best=Number(localStorage.getItem('scrumdrop-shaft-best-v1')) || 0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const materials = [];
  const reelIcons=new Map();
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
      if(target===materials)reelIcons.clear();
      render();
    };
    atlas.src=url;
  }
  loadAtlas('assets/mine/materials.jpg',4,3,materials);
  const chestTiles=[];
  loadAtlas('assets/mine/chests.png',2,1,chestTiles);
  const specialTiles=[];
  loadAtlas('assets/mine/specials.png',3,1,specialTiles);
  const bladeMaterials = [5, 1, 7, 8, 9, 10];
  const healthMeter=el('pick-health');
  const hearts=Array.from({length:10},()=>{
    const heart=document.createElement('i');
    heart.setAttribute('aria-hidden','true');
    healthMeter.append(heart);
    return heart;
  });
  let lastHp=[], lastScore=-1;
  function updateHud() {
    const {tools,score,depth,chestRow}=round;
    lastHp=tools.map(tool=>tool.hp);lastScore=score;
    const hp=tools.reduce((sum,t)=>sum+t.hp,0);
    const maxHp=tools.reduce((sum,t)=>sum+t.pick[2],0);
    el('mine-tool').textContent=phase==='roll'?'Выбор кирки':tools.length===1?tools[0].pick[0]+' кирка':'Кирки: '+tools.filter(t=>t.hp).length+' / '+tools.length;
    el('mine-score').textContent=phase==='done'?payout:score;
    el('mine-depth').textContent=depth+' / '+(chestRow+1)+' м';
    el('mine-best').textContent=best;
    el('mine-hp').textContent=hp+' / '+maxHp+' HP';
    healthMeter.setAttribute('aria-valuemax',maxHp);
    healthMeter.setAttribute('aria-valuenow',hp);
    hearts.forEach((heart,i)=>{
      const fill=Math.max(0,Math.min(1,hp/maxHp*hearts.length-i));
      heart.style.setProperty('--fill',fill*100+'%');
    });
  }
  const autoThrow=el('mine-auto');
  let autoTimer;
  function scheduleAuto(){
    if(!autoThrow.checked || document.hidden || location.hash!=='#games' || canvas.closest('article').hidden || (phase!=='done' && phase!=='idle')){
      clearTimeout(autoTimer);autoTimer=undefined;return;
    }
    if(autoTimer===undefined)autoTimer=setTimeout(()=>{
      autoTimer=undefined;
      if(autoThrow.checked && !document.hidden && location.hash==='#games' && !canvas.closest('article').hidden)startThrow();
    },1000);
  }
  autoThrow.onchange=()=>{
    clearTimeout(autoTimer);autoTimer=undefined;
    if(autoThrow.checked && (phase==='idle'||phase==='done'))startThrow();
  };
  function finish(){
    phase='done';best=Math.max(best,payout);localStorage.setItem('scrumdrop-shaft-best-v1',best);
    el('mine-start').disabled=false;countInput.disabled=false;updatePrice();el('mine-aim').disabled=false;
    scheduleAuto();updateHud();
  }
  // Выдавливаем силуэты головы, рукояти и обмотки в объёмные детали.
  const sprite = document.createElement('canvas');
  const spriteUnit = 64; // Плотность пикселей такая же, как у одного блока.
  sprite.width = sprite.height = spriteUnit * 1.5;
  const spriteCtx = sprite.getContext('2d');
  spriteCtx.imageSmoothingEnabled = false;
  function drawPick(x,y,size,angle,twist,model) {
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
    const {tools,chestRow,opened,rowAt,chests,dust}=round;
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
    else if(phase==='idle'||phase==='fall'){
      for(const tool of tools)if(tool.hp)drawPick(tool.x*unit,(tool.y+top)*unit,unit*1.04,tool.angle,.42+.38*Math.sin(tool.angle),tool.pick);
      if(phase==='fall')for(const tool of tools)if(tool.hp)drawHearts(tool,top);

    }
  }
  // Контур и полосы цвета повторяют верхний индикатор #pick-health.
  const heart=new Path2D('M0 15H15V0H38V15H62V0H85V15H100V50H85V65H70V80H58V95H42V80H30V65H15V50H0Z');
  function drawHearts(tool,top){
    const size=Math.min(12,unit*.15);
    const gap=size/6, barWidth=5*size+4*gap;
    const x=Math.max(1,Math.min(width-barWidth-1,tool.x*unit-barWidth/2));
    const y=Math.max(22,(tool.y+top-.72)*unit-size);
    ctx.save();ctx.translate(Math.round(x),Math.round(y));ctx.scale(size/100,size/100);
    const fill=5*tool.hp/tool.pick[2];
    for(let i=0;i<5;i++){
      ctx.fillStyle='#392831';ctx.shadowColor='#110910';ctx.shadowOffsetY=1;ctx.shadowBlur=1;
      ctx.fill(heart);ctx.shadowColor='transparent';
      ctx.save();ctx.clip(heart);
      const filledWidth=100*Math.max(0,Math.min(1,fill-i));
      ctx.fillStyle='#ff939e';ctx.fillRect(0,0,filledWidth,24);
      ctx.fillStyle='#fb4a64';ctx.fillRect(0,24,filledWidth,34);
      ctx.fillStyle='#b51f46';ctx.fillRect(0,58,filledWidth,42);
      ctx.restore();ctx.translate(100*(1+gap/size),0);
    }
    ctx.restore();
  }
  function drawReel(){
    const t=reduced.matches?1:Math.min(1,roll/2.2);
    const n=round.tools.length, slot=Math.min(125,(width-12)/n), mid=height/2;
    ctx.save();ctx.fillStyle='#100b17df';ctx.fillRect(0,mid-78,width,156);
    ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.font='600 16px system-ui';ctx.fillStyle='#ebdffb';
    ctx.fillText(n===1?'Материал кирки':'Материалы кирок',width/2,mid-55);
    round.tools.forEach((tool,k)=>{
      const x=width/2+(k-(n-1)/2)*slot, w=slot-4;
      const end=2*picks.length+picks.indexOf(tool.pick);
      const pos=k+(end-k)*(1-(1-t)**3);
      ctx.fillStyle='#30213e';ctx.fillRect(x-w/2,mid-36,w,84);
      ctx.save();ctx.beginPath();ctx.rect(x-w/2,mid-36,w,84);ctx.clip();
      for(let i=Math.floor(pos);i<=Math.ceil(pos);i++){
        const model=picks[i%picks.length], y=mid+(i-pos)*84;
        if(!reelIcons.has(model)){
          const icon=document.createElement('canvas');
          icon.width=icon.height=sprite.width;
          const iconCtx=icon.getContext('2d');
          iconCtx.imageSmoothingEnabled=false;
          paintPick(iconCtx,icon.width/2,icon.height/2,spriteUnit,-.46,.35,model);
          reelIcons.set(model,icon);
        }
        const size=Math.min(55,w*.65)*1.5;
        ctx.drawImage(reelIcons.get(model),x-size/2,y-5-size/2,size,size);
        ctx.fillStyle='#eee6f6';ctx.font='600 12px system-ui';
        ctx.fillText(model[0],x,y+32,w-4);
      }
      ctx.restore();ctx.strokeStyle=t===1?tool.pick[1]:'#79549b';
      ctx.strokeRect(x-w/2,mid-36,w,84);
    });
    ctx.restore();
  }
  function launch(){
    phase='fall';updateHud();
  }
  function physics(dt){
    round.step();
    if(!round.done)camera+=(Math.max(0,...round.tools.filter(t=>t.hp).map(t=>t.y-.7))-camera)*(1-Math.exp(-7*dt));
    if(round.done){
      if(round.opened>=0 && unit>0)camera=round.chestRow+2-height/unit*.48;
      finish();
    }
  }
  function frame(t) {
    request=0;
    // Первый кадр после запуска или возврата во вкладку задаёт начало отсчёта.
    const dt=previous===undefined ? 0 : Math.max(0,Math.min(.05,(t-previous)/1000));
    previous=t;
    if(phase==='roll'){roll+=dt;if(roll >= (reduced.matches ? .85 : 3.05))launch()}
    else if(phase==='fall'){accumulator+=dt;while(accumulator>=1/120 && phase==='fall'){physics(1/120);accumulator-=1/120}}
    if(phase==='fall' && (round.tools.some((tool,i)=>tool.hp!==lastHp[i]) || round.score!==lastScore)){
      updateHud();
    }
    render();if(phase==='roll'||phase==='fall')request=requestAnimationFrame(frame);
  }
  function resume() {
    scheduleAuto();
    cancelAnimationFrame(request);previous=undefined;
    if(!document.hidden && location.hash==='#games' && !canvas.closest('article').hidden)request=requestAnimationFrame(frame);
  }
  async function startThrow(){
    if(phase!=='idle' && phase!=='done')return;
    clearTimeout(autoTimer);autoTimer=undefined;
    const before=phase;
    phase='paying';
    if(!app.user){phase=before;autoThrow.checked=false;app.openLogin('#games');return}
    const userId=app.user.id;
    if(!pending || pending.userId!==userId)pending={userId,count:Number(countInput.querySelector(':checked').value),aim:Number(el('mine-aim').value),requestId:app.uuid()};
    countInput.disabled=true;el('mine-start').disabled=true;el('mine-aim').disabled=true;
    try{
      const data=await app.api('/minedrop/throw',{method:'POST',body:{aim:pending.aim,count:pending.count,requestId:pending.requestId}});
      pending=null;
      if(app.user?.id!==userId)throw new Error('Аккаунт изменился.');
      app.setBalance(data.balance);
      round=createRound(data.seed,data.aim,data.count??1);payout=data.payout;
    }catch(error){
      if(error.status>0 && error.status<500)pending=null;
      phase=before;autoThrow.checked=false;el('mine-status').textContent=error.message;
      countInput.disabled=Boolean(pending);el('mine-start').disabled=false;el('mine-aim').disabled=Boolean(pending);return;
    }
    camera=roll=accumulator=0;phase='roll';
    el('mine-tool').textContent='Выбор кирки';
    countInput.disabled=true;el('mine-start').disabled=true;el('mine-aim').disabled=true;el('mine-status').textContent='';updateHud();resume();
  };
  el('mine-start').onclick=startThrow;
  canvas.onclick=event=>{
    if(phase!=='idle' && phase!=='done')return;
    const rect=canvas.getBoundingClientRect();
    el('mine-aim').value=(event.clientX-rect.left)*8/rect.width;
    alignHand();
    startThrow();
  };
  function alignHand(){
    const aim=el('mine-aim');
    aim.parentElement.style.setProperty('--fraction',(Number(aim.value)-.5)/7);
    if(phase==='done'){phase='idle';camera=0;}
    if(phase==='idle')preview();
  }
  el('mine-aim').oninput=alignHand;
  new ResizeObserver(()=>{width=canvas.clientWidth;height=canvas.clientHeight;if(!width)return;unit=width/8;
    const scale=Math.min(devicePixelRatio,2);canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx.setTransform(scale,0,0,scale,0,0);render();
  }).observe(canvas);
  events.on('games:switched',resume);
  document.addEventListener('visibilitychange',resume);window.addEventListener('hashchange',resume);
  el('mine-best').textContent=best;
})();
