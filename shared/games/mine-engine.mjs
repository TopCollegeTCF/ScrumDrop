  // Координаты физики измеряются в блоках. Визуальная проекция использует те же оси X и Y.
export const picks = [
    ['Деревянная', '#bc8457', 28, 1, 35], ['Каменная', '#a8a2ae', 40, 2, 28],
    ['Железная', '#c4dbdd', 56, 3, 18], ['Золотая', '#ffce55', 48, 4, 10],
    ['Алмазная', '#55e4d3', 80, 5, 7], ['Незеритовая', '#ab88bd', 116, 7, 2]
  ];
export const ores = [
    ['#674536','#997052',1,1], ['#414351','#767886',2,5],
    ['#45404c','#e8a541',4,18], ['#3d374f','#c77afb',6,42], ['#283e48','#69eedb',9,95], ['#20182c','#9468b2',14,180]
  ];
export const throwCost=count=>500*(2**count-1);
export const mineDepth=count=>25*count;
// По числу кирок: процент базовых очков и число усиленных рядов перед сундуками.
const balance=[
  {percent:32,hardRows:6},
  {percent:36,hardRows:9},
  {percent:50,hardRows:7},
  {percent:70,hardRows:4},
  {percent:100,hardRows:0}
];
const multipliers=[2,3,4,5,6,7,8,10];
export const blade = [[-.62,-.06],[-.52,-.23],[-.32,-.35],[-.12,-.40],[.12,-.40],[.32,-.35],[.52,-.23],[.62,-.06],[.40,-.18],[.18,-.23],[-.18,-.23],[-.40,-.18]];
export const shaft = [[-.065,-.31],[.065,-.31],[.065,.54],[.045,.58],[-.045,.58],[-.065,.54]];
const contacts = [...blade,...shaft];

export function createRound(seed, aim, count=1) {
  const chestRow=mineDepth(count)-1;
  const {percent,hardRows}=balance[count-1];
  const obsidianFrom=18*count, noBenchFrom=20*count;
  let minedPoints=0;
  function collect(block){
    minedPoints+=ores[block.kind][3];
    score=Math.round(minedPoints*percent/100);
  }
  function random() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  }
  const rows=new Map(), dust=[];
  let opened=-1, score=0, depth=0, done=false, status='Бросок!', steps=0;
  const chests=multipliers.slice();
  for(let i=0;i<4;i++){
    const pair=multipliers.slice(i*2,i*2+2);
    if(random()<.5)pair.reverse();
    chests[3-i]=pair[0];chests[4+i]=pair[1];
  }
  const pool=picks.slice();
  const start=Math.min(7.5-(count-1),Math.max(.5,aim-(count-1)/2));
  const tools=Array.from({length:count},(_,i)=>{
    let ticket=random()*pool.reduce((sum,model)=>sum+model[4],0);
    const index=pool.findIndex(model=>(ticket-=model[4])<0);
    const [pick]=pool.splice(index,1);
    return {x:start+i,y:-1.45,vx:(random()-.5)*2,vy:0,angle:-.45,
      spin:(random()>.5?1:-1)*3.2,cool:0,pick,hp:pick[2]};
  });
  for(let y=0;y<chestRow;y++)rowAt(y);
  function finish(message){done=true;status=message}
  function rowAt(y) {
    if (!rows.has(y)) rows.set(y,Array.from({length:8},()=>{
      const r=random(), richness=y/chestRow;
      // Дополнительный обсидиан заменяет землю и камень. На 72% глубины суммарный шанс удваивается.
      const obsidianChance=.035*richness;
      const extraChance=obsidianChance*(y+1>=obsidianFrom?3:1);
      const obsidian=y>=8 && (r<obsidianChance || r>=1-extraChance);
      const kind=y===0?0:obsidian?5:r<.10*richness?4:r<.31*richness?3:r<.85*richness?2:r<.78+.22*richness?1:0;
      const bonus=y>0 ? random() : 1;
      const special=bonus<.025 ? 'tnt' : y+1<noBenchFrom && bonus<.04 ? 'bench' : null;
      return {kind,special,hp:special ? 1 : ores[kind][2]};
    }));
    return rows.get(y);
  }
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
        if(!block.special)collect(block);
        for(let i=0;i<5;i++)dust.push({x:x+random(),y:y+random(),vx:(x+.5-cx)*3,vy:(y+.5-cy)*3,life:.45,color:i%2?'#ffba52':'#ec6140'});
      }
    }
    // Ближайшие кирки разлетаются сильнее. Урон уже учтён при ударе.
    for(const tool of tools){
      if(!tool.hp)continue;
      const dx=tool.x-cx, dy=tool.y-cy;
      const distance=Math.hypot(dx,dy);
      if(distance>=3.5)continue;
      const force=1-distance/3.5;
      const side=dx/Math.max(.5,distance);
      tool.vx=Math.max(-8,Math.min(8,tool.vx*(1-force)+side*10*force));
      tool.vy=Math.max(-10,tool.vy*(1-force)-13*force);
      tool.spin+=side*6*force;
    }
    status='Динамит взорвался!';
  }
  function physics(b,dt) {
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
        finish('Сундук! '+mined+' × '+chests[col]+' = '+score+' очков.');
        return;
      }
      const block=rowAt(y)[col];
      if(!block.hp)continue;
      const face=entryFace(oldX+oldRx,oldY+oldRy,px,py,col,y);
      if(!face)continue;
      const [overlap,nx,ny]=face;
      const strikes=b.cool<=0;
      const breaks=strikes && block.hp<=b.pick[3];
      if(breaks){
        b.vx*=.86;b.vy*=.74;b.spin*=.87;
      }else{
        b.x+=nx*(overlap+.002);b.y+=ny*(overlap+.002);
        rebound(b,rx,ry,nx,ny,.22);
      }
      if(!strikes)continue;
      if(ny===-1){
        const direction=b.x<.8 ? 1 : b.x>7.2 ? -1 : random()<.5 ? -1 : 1;
        b.vx=direction*(1.9+random()*1.8);
        b.vy=-Math.max(2.4, Math.min(4.4, Math.abs(b.vy)*.45+1.8));
        b.spin+=direction*(1+random()*1.5);
      }
      b.cool=.16;
      const wear=y>=chestRow-hardRows?2:1;
      b.hp=Math.max(0,b.hp-(block.special==='tnt'?10:wear));
      depth=Math.max(depth,y+1);
      if(block.special==='tnt')explode(col,y);
      else if(block.special==='bench'){
        block.hp=0;
        b.pick=picks[Math.min(picks.indexOf(b.pick)+1,picks.length-1)];
        b.hp=b.pick[2];
        status='Верстак! '+b.pick[0]+' кирка · прочность восстановлена.';
      }else{
        block.hp=Math.max(0,block.hp-b.pick[3]);
        if(!block.hp)collect(block);
      }
      for(let i=0;i<6;i++)dust.push({x:px,y:py,vx:(random()-.5)*3,vy:-random()*3,life:.36,color:ores[block.kind][1]});
      break;
    }

  }
  function updateDust(dt){
    for(let i=dust.length-1;i>=0;i--){const d=dust[i];d.life-=dt;d.x+=d.vx*dt;d.y+=d.vy*dt;d.vy+=9*dt;if(d.life<=0)dust.splice(i,1)}
  }

  return {
    tools, chestRow, dust, chests, rowAt, percent, hardRows, obsidianFrom, noBenchFrom,
    get opened(){return opened},
    get score(){return score}, get depth(){return depth}, get done(){return done}, get status(){return status},
    step(){
      if(done)return;
      for(const tool of tools){
        if(tool.hp)physics(tool,1/120);
        if(done)break;
      }
      updateDust(1/120);
      if(!done && tools.every(tool=>!tool.hp))finish(count===1?'Кирка сломалась.':'Все кирки сломались.');
      if(++steps>=21600 && !done)finish('Бросок завершён.');
    }
  };
}
export function simulateMine(seed,aim,count=1){
  const round=createRound(seed,aim,count);
  while(!round.done)round.step();
  return round.score;
}
